//! Resolve all requested destinations before inspecting occupancy or writing any rows.

use super::{Result, invalid};
use crate::task_store::{BoardIssue, BoardList, IssuePlacement, TaskStoreError};
use std::collections::{HashMap, HashSet};

// Requests use final zero-based slots. Stored positions are signed and may have gaps.
pub(super) type PendingIssue = BoardIssue<Option<usize>>;
pub(super) type Destination = IssuePlacement<Option<usize>>;

pub(super) struct Resolved {
    pub issues: Vec<BoardIssue>,
    pub shifted: Vec<Shift>,
}

pub(super) struct Shift {
    pub issue_id: String,
    pub list_id: String,
    pub position: i64,
}

pub(super) fn resolve(
    original: &[BoardIssue],
    changes: Vec<PendingIssue>,
    lists: &[BoardList],
    changed_lists: &[BoardList],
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

    check_joined_parents(final_lists.values().map(|(list, _)| *list))?;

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
    for (issue, position) in changes.into_iter().zip(assigned) {
        issues.push(map_placement(issue, |target| finalize(target, position))?);
    }

    Ok(Resolved { issues, shifted })
}

fn check_joined_parents<'a>(lists: impl Iterator<Item = &'a BoardList>) -> Result<()> {
    let cells = lists
        .map(|list| {
            let b = list.bounds;
            ((b.row(), b.column(), b.row_span()), list)
        })
        .collect::<HashMap<_, _>>();

    for (&(row, column, span), right) in &cells {
        if right.join_left
            && let Some(left_column) = column.checked_sub(1)
            && let Some(left) = cells.get(&(row, left_column, span))
            && left.parent_box_id != right.parent_box_id
        {
            return Err(TaskStoreError::BoardInput(format!(
                "Joined lists {} and {} must share a parentBoxId. Move them together or disable joinLeft on {}.",
                left.list_id, right.list_id, right.list_id
            )));
        }
    }
    Ok(())
}

fn finalize(target: Destination, position: Option<i64>) -> Result<IssuePlacement> {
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
        Destination::List { list_id, .. } => Ok(IssuePlacement::List {
            list_id,
            position: position.ok_or_else(broken)?,
        }),
        Destination::Closed { at } => Ok(IssuePlacement::Closed { at }),
    }
}

pub(super) fn map_placement<P, Q>(
    issue: BoardIssue<P>,
    f: impl FnOnce(IssuePlacement<P>) -> Result<IssuePlacement<Q>>,
) -> Result<BoardIssue<Q>> {
    Ok(BoardIssue {
        issue_id: issue.issue_id,
        workspace_id: issue.workspace_id,
        title: issue.title,
        description: issue.description,
        task_id: issue.task_id,
        bot_id: issue.bot_id,
        placement: f(issue.placement)?,
    })
}

#[derive(Default)]
struct Order<'a> {
    previous: Vec<(i64, &'a str, Option<usize>)>,
    requests: Vec<(usize, Option<usize>)>,
}

enum Member<'a> {
    Retained {
        id: &'a str,
        old: i64,
        edit: Option<usize>,
    },
    Placed(usize),
}

impl<'a> Order<'a> {
    fn assign(
        mut self,
        id: &str,
        changes: &[PendingIssue],
        assigned: &mut [Option<i64>],
        shifted: &mut Vec<Shift>,
    ) -> Result<()> {
        self.previous.sort_unstable_by_key(|r| r.0);
        if self.previous.windows(2).any(|pair| pair[0].0 == pair[1].0) {
            return Err(broken());
        }

        // Departures leave gaps. Only lists receiving a request need new positions.
        if self.requests.is_empty() {
            return Ok(());
        }

        let members = self.final_order(id, changes)?;
        let old = members
            .iter()
            .map(|member| match member {
                Member::Retained { old, .. } => Some(*old),
                Member::Placed(_) => None,
            })
            .collect::<Vec<_>>();

        let positions = storage_positions(&old);

        for (member, position) in members.into_iter().zip(positions) {
            match member {
                Member::Placed(i) | Member::Retained { edit: Some(i), .. } => {
                    assigned[i] = Some(position);
                }
                Member::Retained { id: key, old, .. } if old != position => shifted.push(Shift {
                    issue_id: key.to_owned(),
                    list_id: id.to_owned(),
                    position,
                }),
                Member::Retained { .. } => {}
            }
        }

        Ok(())
    }

    fn final_order(self, id: &str, changes: &[PendingIssue]) -> Result<Vec<Member<'a>>> {
        let mut remaining = Vec::new();
        let mut staying = HashSet::new();
        for (old, key, edit) in self.previous {
            if let Some(i) = edit {
                if !matches!(&changes[i].placement, Destination::List { list_id, position: None } if list_id == id)
                {
                    continue;
                }
                staying.insert(i);
            }
            remaining.push(Member::Retained { id: key, old, edit });
        }

        // Reserve explicit slots first. The rest keep relative order, then arrivals append.
        let count = remaining.len() + self.requests.len() - staying.len();
        let mut reserved = HashMap::new();
        for (i, position) in self.requests {
            if let Some(p) = position {
                if p >= count || reserved.insert(p, Member::Placed(i)).is_some() {
                    return Err(invalid(
                        i,
                        &format!(
                            "Duplicate or out-of-range issues.listPosition {p}. Choose a distinct slot from 0 through {}.",
                            count - 1
                        ),
                    ));
                }
            } else if !staying.contains(&i) {
                remaining.push(Member::Placed(i));
            }
        }

        let mut remaining = remaining.into_iter();
        (0..count)
            .map(|slot| {
                reserved
                    .remove(&slot)
                    .or_else(|| remaining.next())
                    .ok_or_else(broken)
            })
            .collect()
    }
}

// Two stored positions can both stay if their distance covers the final slot
// distance. Subtract the slot from each position: the longest nondecreasing
// subsequence of these offsets keeps the most rows, even for a batch of moves.
fn storage_positions(old: &[Option<i64>]) -> Vec<i64> {
    if old.is_empty() {
        return Vec::new();
    }

    // An offset must leave room on both ends for every other slot in the slice.
    let max_offset = i64::MAX - (old.len() - 1) as i64;
    let mut tails: Vec<(i64, usize)> = Vec::new();
    let mut predecessor = vec![None; old.len()];
    for (slot, &position) in old.iter().enumerate() {
        let Some(offset) = position.and_then(|p| p.checked_sub(slot as i64)) else {
            continue;
        };
        if offset > max_offset {
            continue;
        }

        // Keep the smallest ending offset for each length and remember its chain.
        let length = tails.partition_point(|&(end, _)| end <= offset);
        if length > 0 {
            predecessor[slot] = Some(tails[length - 1]);
        }
        if length == tails.len() {
            tails.push((offset, slot));
        } else {
            tails[length] = (offset, slot);
        }
    }

    // Pack each run from its retained left neighbor. Before the first one,
    // count back from it. With no retained value, start at zero.
    let mut positions = vec![0; old.len()];
    let mut end = old.len();
    let mut anchor = tails.last().copied();
    let mut offset = 0;
    while let Some((start, slot)) = anchor {
        offset = start;
        positions[slot..end].fill(offset);
        end = slot;
        anchor = predecessor[slot];
    }
    positions[..end].fill(offset);

    for (slot, position) in positions.iter_mut().enumerate() {
        *position += slot as i64;
    }
    positions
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
    fn list(list: &'a BoardList, item: Option<usize>) -> Self {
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
    TaskStoreError::InvalidRow("board_issues placement")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_empty_order_needs_no_positions() {
        assert!(storage_positions(&[]).is_empty());
    }

    #[test]
    fn placements_without_retained_members_start_at_zero() {
        let positions = storage_positions(&[None, None, None]);

        assert_eq!(positions, [0, 1, 2]);
    }

    #[test]
    fn prepending_at_the_minimum_moves_only_the_blocked_run() {
        let positions = storage_positions(&[None, Some(i64::MIN), Some(i64::MIN + 2)]);

        assert_eq!(positions, [i64::MIN, i64::MIN + 1, i64::MIN + 2]);
    }

    #[test]
    fn appending_at_the_maximum_moves_only_the_blocked_run() {
        let positions = storage_positions(&[Some(i64::MAX - 2), Some(i64::MAX), None]);

        assert_eq!(positions, [i64::MAX - 2, i64::MAX - 1, i64::MAX]);
    }

    #[test]
    fn a_gap_spanning_the_signed_range_remains_usable() {
        let positions = storage_positions(&[Some(i64::MIN), None, Some(i64::MAX)]);

        assert_eq!(positions, [i64::MIN, i64::MIN + 1, i64::MAX]);
    }

    #[test]
    fn several_insertions_share_a_shift_without_crossing_an_available_gap() {
        let positions = storage_positions(&[Some(-5), Some(-4), None, Some(-3), None, Some(0)]);

        assert_eq!(positions, [-5, -4, -3, -2, -1, 0]);
    }
}
