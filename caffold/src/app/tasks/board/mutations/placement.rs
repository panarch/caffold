//! Resolve all requested destinations before inspecting occupancy or writing any rows.

use super::{Result, invalid};
use crate::task_store::{BotIssue, BotList, IssuePlacement, TaskStoreError};
use std::collections::{HashMap, HashSet};

// Only requests may omit a position. Storage accepts BotIssue with a concrete rank.
pub(super) type PendingIssue = BotIssue<Option<usize>>;
pub(super) type Destination = IssuePlacement<Option<usize>>;

pub(super) struct Resolved {
    pub issues: Vec<BotIssue>,
    pub shifted: Vec<Shift>,
}

pub(super) struct Shift {
    pub issue_id: String,
    pub list_id: String,
    pub position: usize,
}

pub(super) fn resolve(
    original: &[BotIssue],
    changes: Vec<PendingIssue>,
    lists: &[BotList],
    changed_lists: &[BotList],
) -> Result<Resolved> {
    let mut final_lists = HashMap::new();
    for list in lists {
        final_lists.insert(list.list_id.as_str(), (list, None));
    }
    for (i, list) in changed_lists.iter().enumerate() {
        final_lists.insert(list.list_id.as_str(), (list, Some(i)));
    }

    let mut spans = Vec::new();
    for (list, index) in final_lists.values() {
        let span = Area::list(list, *index);
        for other in &spans {
            span.check(other)?;
        }
        spans.push(span);
    }

    let edits: HashMap<_, _> = changes
        .iter()
        .enumerate()
        .map(|(i, issue)| (&issue.issue_id, i))
        .collect();
    let mut cells = HashMap::new();
    let mut orders: HashMap<&str, Order> = HashMap::new();

    for issue in original {
        let edit = edits.get(&issue.issue_id).copied();
        match &issue.placement {
            IssuePlacement::Card { row, column, .. } => {
                if edit.is_none() {
                    card(&issue.issue_id, *row, *column, None, &spans, &mut cells)?;
                }
            }
            IssuePlacement::List { list_id, position } => {
                if !final_lists.contains_key(list_id.as_str()) {
                    return Err(broken());
                }
                let order = orders.entry(list_id).or_default();
                order.previous.push((*position, &issue.issue_id, edit));
            }
            IssuePlacement::Closed { .. } => return Err(broken()),
        }
    }

    for (i, issue) in changes.iter().enumerate() {
        match &issue.placement {
            Destination::Card { row, column, .. } => {
                card(&issue.issue_id, *row, *column, Some(i), &spans, &mut cells)?;
            }
            Destination::List { list_id, position } => {
                if !final_lists.contains_key(list_id.as_str()) {
                    return Err(invalid(i, "Unknown list in issues."));
                }
                let order = orders.entry(list_id).or_default();
                order.requests.push((i, *position));
            }
            Destination::Closed { .. } => {}
        }
    }

    let mut shifted = Vec::new();
    let mut assigned = vec![None; changes.len()];
    for (id, order) in orders {
        order.assign(id, &changes, &mut assigned, &mut shifted)?;
    }

    let mut issues = Vec::with_capacity(changes.len());
    for (issue, rank) in changes.into_iter().zip(assigned) {
        issues.push(map_placement(issue, |target| finalize(target, rank))?);
    }

    Ok(Resolved { issues, shifted })
}

fn finalize(target: Destination, rank: Option<usize>) -> Result<IssuePlacement> {
    match target {
        Destination::Card {
            row,
            column,
            box_id,
        } => Ok(IssuePlacement::Card {
            row,
            column,
            box_id,
        }),
        Destination::List { list_id, position } => Ok(IssuePlacement::List {
            list_id,
            position: position.or(rank).ok_or_else(broken)?,
        }),
        Destination::Closed { at } => Ok(IssuePlacement::Closed { at }),
    }
}

pub(super) fn map_placement<P, Q>(
    issue: BotIssue<P>,
    f: impl FnOnce(IssuePlacement<P>) -> Result<IssuePlacement<Q>>,
) -> Result<BotIssue<Q>> {
    Ok(BotIssue {
        issue_id: issue.issue_id,
        bot_id: issue.bot_id,
        title: issue.title,
        description: issue.description,
        task_id: issue.task_id,
        placement: f(issue.placement)?,
    })
}

#[derive(Default)]
struct Order<'a> {
    previous: Vec<(usize, &'a str, Option<usize>)>,
    requests: Vec<(usize, Option<usize>)>,
}

enum Member<'a> {
    Unchanged { id: &'a str, old: usize },
    Edited(usize),
}

impl Order<'_> {
    fn assign(
        mut self,
        id: &str,
        changes: &[PendingIssue],
        assigned: &mut [Option<usize>],
        shifted: &mut Vec<Shift>,
    ) -> Result<()> {
        self.previous.sort_unstable_by_key(|r| r.0);
        let mut remaining = Vec::new();
        let mut staying = HashSet::new();

        for (rank, (old, key, edit)) in self.previous.into_iter().enumerate() {
            if old != rank {
                return Err(broken());
            }

            match edit {
                None => remaining.push(Member::Unchanged { id: key, old }),
                Some(i) => {
                    if matches!(&changes[i].placement, Destination::List { list_id, position: None } if list_id == id)
                    {
                        staying.insert(i);
                        remaining.push(Member::Edited(i));
                    }
                }
            }
        }

        // Reserve explicit slots first. The rest keep relative order, then arrivals append.
        let count = remaining.len() + self.requests.len() - staying.len();
        let mut taken = HashSet::new();

        for (i, position) in self.requests {
            if let Some(p) = position {
                if p >= count || !taken.insert(p) {
                    return Err(invalid(
                        i,
                        &format!(
                            "Duplicate or out-of-range issues.listPosition {p}. Choose a distinct slot from 0 through {}.",
                            count - 1
                        ),
                    ));
                }
            } else if !staying.contains(&i) {
                remaining.push(Member::Edited(i));
            }
        }

        for (rank, member) in (0..count).filter(|n| !taken.contains(n)).zip(remaining) {
            match member {
                Member::Edited(i) => assigned[i] = Some(rank),
                Member::Unchanged { id: key, old } if old != rank => shifted.push(Shift {
                    issue_id: key.to_owned(),
                    list_id: id.to_owned(),
                    position: rank,
                }),
                Member::Unchanged { .. } => {}
            }
        }

        Ok(())
    }
}

#[derive(Clone, Copy)]
struct Area<'a> {
    id: &'a str,
    key: &'static str,
    item: Option<usize>,
    top: i64,
    column: i64,
    bottom: i64,
}

impl<'a> Area<'a> {
    fn list(list: &'a BotList, item: Option<usize>) -> Self {
        let top = i64::from(list.bounds.row());
        Self {
            id: &list.list_id,
            key: "lists",
            item,
            top,
            column: i64::from(list.bounds.column()),
            bottom: top + list.bounds.row_span(),
        }
    }

    fn check(&self, other: &Self) -> Result<()> {
        let row = self.top.max(other.top);
        let column = self.column;
        if row >= self.bottom.min(other.bottom) || column != other.column {
            return Ok(());
        }
        let (target, occupied) = if self.item >= other.item {
            (self, other)
        } else {
            (other, self)
        };
        let Some(i) = target.item else {
            return Err(broken());
        };
        Err(TaskStoreError::BoardInput(format!(
            "{} Item {}: Cell ({row}, {column}) conflicts with {}. Choose a free cell or move both together.",
            target.key,
            i + 1,
            occupied.id
        )))
    }
}

fn card<'a>(
    id: &'a str,
    row: i32,
    column: i32,
    item: Option<usize>,
    lists: &[Area<'_>],
    cells: &mut HashMap<(i64, i64), Area<'a>>,
) -> Result<()> {
    let top = i64::from(row);
    let column = i64::from(column);
    let area = Area {
        id,
        key: "issues",
        item,
        top,
        column,
        bottom: top + 1,
    };

    for list in lists {
        area.check(list)?;
    }
    if let Some(other) = cells.insert((top, column), area) {
        area.check(&other)?;
    }
    Ok(())
}

fn broken() -> TaskStoreError {
    TaskStoreError::InvalidRow("bot_issues placement")
}
