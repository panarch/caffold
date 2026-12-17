//! Validate the entire batch under the same store transaction as its writes.

mod placement;

use super::{box_summaries, list_summaries, ordered_labels, owned, path, regular_task};
use crate::agent::task_management_tools::board::{
    BoardCall, BoardUpdate, Edge, EditLabel, EditLabelSection, IssueTarget, PlacementEdit,
    ReopenIssue,
};
use crate::task_store::{
    BotBox, BotIssue, BotIssueEdge, BotIssueLabel, BotLabel, BotLabelSection, BotList,
    IssuePlacement, ListBounds, TaskStoreError, TaskStoreTables,
};
use chrono::Utc;
use placement::{Destination, PendingIssue, Resolved, map_placement};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

type Result<T> = std::result::Result<T, TaskStoreError>;

pub(super) fn apply(t: &mut TaskStoreTables<'_>, bot: &str, call: BoardCall) -> Result<Value> {
    match call {
        BoardCall::Create(batch) => {
            let mut rows = Vec::new();
            let mut links = Vec::new();
            let labels = t.bot_labels(bot)?;
            let boxes = t.bot_boxes(bot)?;

            for (i, item) in batch.into_iter().enumerate() {
                let id = new_id();
                let placement = destination(i, item.target, None, &boxes)?;
                check_task(t, i, &item.task_id)?;
                links.extend(label_links(&labels, i, &id, item.label_ids)?);

                rows.push(BotIssue {
                    issue_id: id,
                    bot_id: bot.into(),
                    title: item.title,
                    description: item.description,
                    task_id: item.task_id,
                    placement,
                });
            }

            let rows = arrange(t, bot, rows, &[])?;
            t.insert_issues(&rows)?;
            t.insert_issue_labels(&links)?;
            Ok(changed(&rows))
        }
        BoardCall::Update(batch) => update(t, bot, batch),
        BoardCall::CreateLists(batch) => {
            let mut last = t.bot_lists(bot)?.last().map(|l| l.position);
            let mut rows = Vec::new();

            for (i, item) in batch.into_iter().enumerate() {
                let position = match item.position {
                    Some(n) => n,
                    None => last
                        .unwrap_or(-1)
                        .checked_add(1)
                        .ok_or_else(|| invalid(i, "Supply an explicit position."))?,
                };
                last = Some(last.map_or(position, |n| n.max(position)));
                rows.push(BotList {
                    list_id: new_id(),
                    bot_id: bot.into(),
                    name: item.name,
                    color: item.color,
                    bounds: list_bounds(i, item.row, item.column, item.row_span)?,
                    join_left: item.join_left,
                    position,
                });
            }

            arrange(t, bot, Vec::new(), &rows)?;
            t.insert_lists(&rows)?;
            Ok(json!({"lists":list_summaries(&rows)}))
        }
        BoardCall::DeleteLists(ids) => {
            let lists = t.bot_lists(bot)?;
            let open = t.open_issues(bot)?;

            for (i, id) in ids.iter().enumerate() {
                if !lists.iter().any(|l| l.list_id == *id) {
                    return Err(invalid(i, "Unknown list."));
                }
                if open.iter().any(
                    |r| matches!(&r.placement, IssuePlacement::List {list_id, ..} if list_id == id),
                ) {
                    return Err(invalid(
                        i,
                        "Move the remaining issues before deleting a list.",
                    ));
                }
            }

            for id in &ids {
                t.delete_list(id)?;
            }
            Ok(json!({"deleted":ids}))
        }
        BoardCall::Close(ids) => {
            let now = Utc::now().timestamp_millis();
            let mut rows = Vec::new();

            for (i, id) in ids.iter().enumerate() {
                let row = owned(t, bot, id, i)?;
                if row.placement.closed_at().is_some() {
                    return Err(invalid(i, "Already closed."));
                }

                rows.push(map_placement(row, |_| Ok(Destination::Closed { at: now }))?);
            }

            let rows = arrange(t, bot, rows, &[])?;
            save(t, &rows)
        }
        BoardCall::Reopen(batch) => reopen(t, bot, batch),
        BoardCall::CreateLabels(batch) => {
            let (sections, labels) = ordered_labels(t, bot)?;
            let mut last = last_positions(&labels);
            let mut rows = Vec::new();

            for (i, item) in batch.into_iter().enumerate() {
                if let Some(id) = &item.section_id {
                    owned_section(&sections, i, id)?;
                }

                let end = last.entry(item.section_id.clone()).or_default();
                let position = label_position(end, item.position)
                    .ok_or_else(|| invalid(i, "Supply an explicit position."))?;
                rows.push(BotLabel {
                    label_id: new_id(),
                    bot_id: bot.into(),
                    name: item.name,
                    color: item.color,
                    position,
                    section_id: item.section_id,
                });
            }

            t.insert_labels(&rows)?;
            Ok(json!({"labels":rows}))
        }
        BoardCall::DeleteLabels(ids) => {
            let labels = t.bot_labels(bot)?;
            for (i, id) in ids.iter().enumerate() {
                label(&labels, i, id)?;
            }
            for id in &ids {
                t.remove_label_links(id)?;
                t.clear_edge_label(id)?;
                t.delete_label(id)?;
            }
            Ok(json!({"deleted":ids}))
        }
        BoardCall::CreateLabelSections(batch) => {
            let sections = t.bot_label_sections(bot)?;
            let mut names = sections
                .iter()
                .map(|s| s.name.clone())
                .collect::<HashSet<_>>();
            let mut last = sections.last().map(|section| section.position);
            let mut rows = Vec::new();

            for (i, item) in batch.into_iter().enumerate() {
                if !names.insert(item.name.clone()) {
                    return Err(invalid(i, DUPLICATE_SECTION));
                }

                let position = label_position(&mut last, item.position)
                    .ok_or_else(|| invalid(i, "Supply an explicit position."))?;
                rows.push(BotLabelSection {
                    section_id: new_id(),
                    bot_id: bot.into(),
                    name: item.name,
                    position,
                });
            }

            t.insert_label_sections(&rows)?;
            Ok(json!({"labelSections":rows}))
        }
        BoardCall::DeleteLabelSections(ids) => {
            let (sections, labels) = ordered_labels(t, bot)?;
            let mut deleted = HashMap::new();
            for (i, id) in ids.iter().enumerate() {
                owned_section(&sections, i, id)?;
                deleted.insert(id, i);
            }

            // Move labels in display order, regardless of the order of section IDs.
            let mut last = labels
                .iter()
                .filter(|label| label.section_id.is_none())
                .map(|label| label.position)
                .max();
            let mut moved = Vec::new();
            for mut row in labels {
                let Some(&i) = row.section_id.as_ref().and_then(|id| deleted.get(id)) else {
                    continue;
                };

                row.section_id = None;
                row.position = label_position(&mut last, None).ok_or_else(|| {
                    invalid(i, "No position left after the uncategorized labels.")
                })?;
                moved.push(row);
            }

            for row in &moved {
                t.update_label(row)?;
            }
            for id in &ids {
                t.delete_label_section(id)?;
            }
            Ok(json!({"deleted":ids}))
        }
        BoardCall::CreateBoxes(batch) => {
            let mut last = t.bot_boxes(bot)?.last().map(|b| b.position);
            let mut rows = Vec::new();
            for (i, item) in batch.into_iter().enumerate() {
                let position = match item.position {
                    Some(p) => p,
                    None => last
                        .unwrap_or(-1)
                        .checked_add(1)
                        .ok_or_else(|| invalid(i, "Supply an explicit position."))?,
                };
                last = Some(last.map_or(position, |p| p.max(position)));
                rows.push(BotBox {
                    box_id: new_id(),
                    bot_id: bot.into(),
                    name: item.name,
                    color: item.color,
                    position,
                });
            }
            t.insert_boxes(&rows)?;
            Ok(json!({"boxes":box_summaries(&rows)}))
        }
        BoardCall::DeleteBoxes(ids) => {
            let boxes = t.bot_boxes(bot)?;
            for (i, id) in ids.iter().enumerate() {
                owned_box(&boxes, i, id)?;
            }
            for id in &ids {
                t.clear_issue_box(bot, id)?;
                t.delete_box(id)?;
            }
            Ok(json!({"deleted":ids}))
        }
        BoardCall::Link(links) => {
            for (i, link) in links.iter().enumerate() {
                if t.schedule(&link.schedule_id)?
                    .is_none_or(|s| s.bot_id != bot || s.next_run_at.is_none())
                {
                    return Err(invalid(i, "No remaining schedule with that ID."));
                }
                if let Some(id) = &link.issue_id {
                    owned(t, bot, id, i)?;
                }
            }
            for link in &links {
                t.link_schedule(&link.schedule_id, link.issue_id.as_deref())?;
            }
            Ok(json!({"updated":links.len()}))
        }
        _ => Err(TaskStoreError::InvalidRow("board mutation")),
    }
}

fn update(t: &mut TaskStoreTables<'_>, bot: &str, batch: BoardUpdate) -> Result<Value> {
    let (sections, labels) = ordered_labels(t, bot)?;
    let boxes = t.bot_boxes(bot)?;
    let lists = t.bot_lists(bot)?;

    let edited_labels =
        edit_labels(&labels, &sections, batch.labels).map_err(in_batch("labels"))?;
    let edited_sections =
        edit_label_sections(&sections, batch.label_sections).map_err(in_batch("labelSections"))?;

    let mut edited_boxes = Vec::new();
    for (i, item) in batch.boxes.into_iter().enumerate() {
        let mut row = owned_box(&boxes, i, &item.box_id)
            .map_err(in_batch("boxes"))?
            .clone();
        if let Some(v) = item.name {
            row.name = v;
        }
        if let Some(v) = item.color {
            row.color = v;
        }
        if let Some(v) = item.position {
            row.position = v;
        }
        edited_boxes.push(row);
    }

    let mut edited_lists = Vec::new();
    for (i, item) in batch.lists.into_iter().enumerate() {
        let mut row = lists
            .iter()
            .find(|l| l.list_id == item.list_id)
            .ok_or_else(|| in_batch("lists")(invalid(i, "Unknown list.")))?
            .clone();
        if let Some(v) = item.name {
            row.name = v;
        }
        if let Some(v) = item.color {
            row.color = v;
        }
        if let Some(v) = item.position {
            row.position = v;
        }

        if let Some(join_left) = item.join_left {
            row.join_left = join_left;
        }

        row.bounds = list_bounds(
            i,
            item.row.unwrap_or(row.bounds.row()),
            item.column.unwrap_or(row.bounds.column()),
            item.row_span.unwrap_or(row.bounds.row_span()),
        )?;
        edited_lists.push(row);
    }

    let mut rows = Vec::new();
    let mut replace = Vec::new();
    let mut links = Vec::new();
    for (i, item) in batch.issues.into_iter().enumerate() {
        let row = owned(t, bot, &item.issue_id, i).map_err(in_batch("issues"))?;
        let mut row = map_placement(row, |current| {
            edit_placement(i, current, item.placement, &boxes)
        })?;

        if let Some(v) = item.title {
            row.title = v;
        }
        if let Some(v) = item.description {
            row.description = v;
        }
        if let Some(v) = item.task_id {
            check_task(t, i, &v).map_err(in_batch("issues"))?;
            row.task_id = v;
        }
        if let Some(ids) = item.label_ids {
            links.extend(label_links(&labels, i, &item.issue_id, ids).map_err(in_batch("issues"))?);
            replace.push(item.issue_id);
        }
        rows.push(row);
    }

    for (i, e) in batch.remove_edges.iter().enumerate() {
        if batch.set_edges.iter().any(|v| {
            v.source_issue_id == e.source_issue_id && v.target_issue_id == e.target_issue_id
        }) {
            return Err(invalid(i, "removeEdges conflicts with setEdges."));
        }
    }

    let set = connections(t, bot, batch.set_edges, true).map_err(in_batch("setEdges"))?;
    let remove = connections(t, bot, batch.remove_edges, false).map_err(in_batch("removeEdges"))?;
    let resolved = placement::resolve(&t.open_issues(bot)?, rows, &lists, &edited_lists)?;

    // All categories have passed validation. The enclosing transaction owns rollback.
    for row in &edited_labels {
        t.update_label(row)?;
    }
    for row in &edited_sections {
        t.update_label_section(row)?;
    }
    for row in &edited_boxes {
        t.update_box(row)?;
    }
    for row in &edited_lists {
        t.update_list(row)?;
    }

    let rows = apply_shifts(t, resolved)?;
    t.remove_issue_labels(&replace)?;
    t.insert_issue_labels(&links)?;
    let mut response = if rows.is_empty() {
        json!({})
    } else {
        save(t, &rows)?
    };

    for row in set.iter().chain(&remove) {
        t.delete_issue_edge(&row.source_issue_id, &row.target_issue_id)?;
    }
    t.insert_issue_edges(&set)?;

    if !set.is_empty() {
        response["setEdges"] = json!(set.len());
    }
    if !remove.is_empty() {
        response["removeEdges"] = json!(remove.len());
    }
    if !edited_labels.is_empty() {
        response["labels"] = json!(edited_labels);
    }
    if !edited_sections.is_empty() {
        response["labelSections"] = json!(edited_sections);
    }
    if !edited_boxes.is_empty() {
        response["boxes"] = json!(box_summaries(&edited_boxes));
    }
    if !edited_lists.is_empty() {
        response["lists"] = json!(list_summaries(&edited_lists));
    }
    Ok(response)
}

fn edit_labels(
    labels: &[BotLabel],
    sections: &[BotLabelSection],
    edits: Vec<EditLabel>,
) -> Result<Vec<BotLabel>> {
    if edits.is_empty() {
        return Ok(Vec::new());
    }

    let mut last = last_positions(labels);
    let mut rows = Vec::new();

    for (i, item) in edits.into_iter().enumerate() {
        let mut row = label(labels, i, &item.label_id)?.clone();
        if let Some(name) = item.name {
            row.name = name;
        }
        if let Some(color) = item.color {
            row.color = color;
        }

        let target = item.section_id.unwrap_or_else(|| row.section_id.clone());
        let moving = target != row.section_id;
        if moving && let Some(id) = &target {
            owned_section(sections, i, id)?;
        }

        if moving || item.position.is_some() {
            row.section_id = target;
            let end = last.entry(row.section_id.clone()).or_default();
            row.position = label_position(end, item.position)
                .ok_or_else(|| invalid(i, "Supply an explicit position."))?;
        }

        rows.push(row);
    }
    Ok(rows)
}

fn edit_label_sections(
    sections: &[BotLabelSection],
    edits: Vec<EditLabelSection>,
) -> Result<Vec<BotLabelSection>> {
    if edits.is_empty() {
        return Ok(Vec::new());
    }

    // Check the final names so two sections can swap names in one call.
    let edited = edits
        .iter()
        .map(|item| &item.section_id)
        .collect::<HashSet<_>>();
    let mut names = sections
        .iter()
        .filter(|section| !edited.contains(&section.section_id))
        .map(|section| section.name.clone())
        .collect::<HashSet<_>>();
    let mut rows = Vec::new();

    for (i, item) in edits.into_iter().enumerate() {
        let mut row = owned_section(sections, i, &item.section_id)?.clone();
        if let Some(name) = item.name {
            row.name = name;
        }
        if let Some(position) = item.position {
            row.position = position;
        }

        if !names.insert(row.name.clone()) {
            return Err(invalid(i, DUPLICATE_SECTION));
        }
        rows.push(row);
    }
    Ok(rows)
}

fn in_batch(name: &'static str) -> impl FnOnce(TaskStoreError) -> TaskStoreError {
    move |e| match e {
        TaskStoreError::BoardInput(reason) => {
            TaskStoreError::BoardInput(format!("{name} {reason}"))
        }
        other => other,
    }
}

fn reopen(t: &mut TaskStoreTables<'_>, bot: &str, batch: Vec<ReopenIssue>) -> Result<Value> {
    let mut rows = Vec::new();
    let boxes = t.bot_boxes(bot)?;

    for (i, item) in batch.into_iter().enumerate() {
        let row = owned(t, bot, &item.issue_id, i)?;
        if row.placement.closed_at().is_none() {
            return Err(invalid(i, "Already open."));
        }

        rows.push(map_placement(row, |_| {
            destination(i, item.target, None, &boxes)
        })?);
    }

    let rows = arrange(t, bot, rows, &[])?;
    save(t, &rows)
}

fn destination(
    i: usize,
    target: IssueTarget,
    previous_box: Option<String>,
    boxes: &[BotBox],
) -> Result<Destination> {
    match target {
        IssueTarget::Card {
            row,
            column,
            box_id,
        } => Ok(Destination::Card {
            row,
            column,
            box_id: edited_box(i, boxes, previous_box, box_id)?,
        }),
        IssueTarget::List {
            list_id,
            list_position,
        } => Ok(Destination::List {
            list_id,
            position: list_position,
        }),
    }
}

fn edit_placement(
    i: usize,
    current: IssuePlacement,
    edit: PlacementEdit,
    boxes: &[BotBox],
) -> Result<Destination> {
    match (current, edit) {
        (IssuePlacement::Closed { at }, PlacementEdit::Current { box_id: None }) => {
            Ok(Destination::Closed { at })
        }
        (IssuePlacement::Closed { .. }, _) => Err(invalid(
            i,
            "Reopen this issue in issues with a new cell or list.",
        )),
        (previous, PlacementEdit::Move(target)) => {
            destination(i, target, previous.box_id().map(str::to_owned), boxes)
                .map_err(in_batch("issues"))
        }
        (
            IssuePlacement::Card {
                row,
                column,
                box_id: previous,
            },
            PlacementEdit::Current { box_id },
        ) => Ok(Destination::Card {
            row,
            column,
            box_id: edited_box(i, boxes, previous, box_id).map_err(in_batch("issues"))?,
        }),
        (IssuePlacement::Card { .. }, PlacementEdit::Reorder { .. }) => {
            Err(invalid(i, "issues.listPosition requires a list."))
        }
        (IssuePlacement::List { list_id, .. }, PlacementEdit::Reorder { list_position }) => {
            Ok(Destination::List {
                list_id,
                position: Some(list_position),
            })
        }
        (IssuePlacement::List { list_id, .. }, PlacementEdit::Current { box_id: None }) => {
            Ok(Destination::List {
                list_id,
                position: None,
            })
        }
        (IssuePlacement::List { .. }, PlacementEdit::Current { box_id: Some(_) }) => Err(invalid(
            i,
            "Move this issue to a cell before assigning a box.",
        )),
    }
}

fn edited_box(
    i: usize,
    boxes: &[BotBox],
    previous: Option<String>,
    edit: Option<Option<String>>,
) -> Result<Option<String>> {
    if let Some(Some(id)) = &edit {
        owned_box(boxes, i, id)?;
    }
    Ok(edit.unwrap_or(previous))
}

fn list_bounds(i: usize, row: i32, column: i32, span: i64) -> Result<ListBounds> {
    ListBounds::new(row, column, span).ok_or_else(|| TaskStoreError::BoardInput(format!(
        "lists Item {}: rowSpan must be at least 2 and all cells must fit signed 32-bit coordinates.",
        i + 1
    )))
}

fn arrange(
    t: &mut TaskStoreTables<'_>,
    bot: &str,
    rows: Vec<PendingIssue>,
    lists: &[BotList],
) -> Result<Vec<BotIssue>> {
    let resolved = placement::resolve(&t.open_issues(bot)?, rows, &t.bot_lists(bot)?, lists)?;
    apply_shifts(t, resolved)
}

fn apply_shifts(t: &mut TaskStoreTables<'_>, resolved: Resolved) -> Result<Vec<BotIssue>> {
    for shift in resolved.shifted {
        t.set_issue_position(&shift.issue_id, &shift.list_id, shift.position)?;
    }
    Ok(resolved.issues)
}

fn connections(
    t: &mut TaskStoreTables<'_>,
    bot: &str,
    edges: Vec<Edge>,
    set: bool,
) -> Result<Vec<BotIssueEdge>> {
    if edges.is_empty() {
        return Ok(Vec::new());
    }
    let labels = t.bot_labels(bot)?;
    let ids = edges
        .iter()
        .map(|e| e.source_issue_id.clone())
        .collect::<Vec<_>>();
    let existing = t
        .issue_edges(&ids)?
        .into_iter()
        .map(|e| (e.source_issue_id, e.target_issue_id))
        .collect::<HashSet<_>>();
    let mut rows = Vec::new();
    for (i, edge) in edges.into_iter().enumerate() {
        let source = edge.source_issue_id;
        let target = edge.target_issue_id;
        if source == target {
            return Err(invalid(i, "Choose two different issues."));
        }
        owned(t, bot, &source, i)?;
        owned(t, bot, &target, i)?;
        let exists = existing.contains(&(source.clone(), target.clone()));
        if set && exists && edge.label_id.is_none() {
            return Err(invalid(
                i,
                "Connection exists. Specify labelId to change it.",
            ));
        }
        if !set && !exists {
            return Err(invalid(i, "Unknown directed connection."));
        }
        let label_id = edge.label_id.flatten();
        if let Some(id) = &label_id {
            label(&labels, i, id)?;
        }
        rows.push(BotIssueEdge {
            source_issue_id: source,
            target_issue_id: target,
            label_id,
        });
    }
    Ok(rows)
}

fn check_task(t: &mut TaskStoreTables<'_>, i: usize, task: &Option<String>) -> Result<()> {
    if let Some(id) = task
        && regular_task(t, id)?.is_none()
    {
        return Err(invalid(i, "Expected an existing regular Task."));
    }
    Ok(())
}

fn label_links(
    labels: &[BotLabel],
    i: usize,
    issue: &str,
    ids: Vec<String>,
) -> Result<Vec<BotIssueLabel>> {
    ids.into_iter()
        .map(|id| {
            label(labels, i, &id)?;
            Ok(BotIssueLabel {
                issue_id: issue.into(),
                label_id: id,
            })
        })
        .collect()
}

fn owned_box<'a>(boxes: &'a [BotBox], i: usize, id: &str) -> Result<&'a BotBox> {
    boxes
        .iter()
        .find(|b| b.box_id == id)
        .ok_or_else(|| invalid(i, "Unknown box."))
}

fn owned_section<'a>(
    sections: &'a [BotLabelSection],
    i: usize,
    id: &str,
) -> Result<&'a BotLabelSection> {
    sections
        .iter()
        .find(|s| s.section_id == id)
        .ok_or_else(|| invalid(i, "Unknown section."))
}

const DUPLICATE_SECTION: &str = "Another label section already has this name.";

/// The highest position in each label list, keyed by section with `None` for
/// uncategorized labels.
fn last_positions(labels: &[BotLabel]) -> HashMap<Option<String>, Option<i64>> {
    // ordered_labels supplies each group in ascending position order.
    let mut last = HashMap::new();
    for label in labels {
        last.insert(label.section_id.clone(), Some(label.position));
    }
    last
}

/// An omitted position goes after `last`, which also counts earlier items in
/// the same call so several appends keep their request order. `None` means
/// the next position would overflow.
fn label_position(last: &mut Option<i64>, position: Option<i64>) -> Option<i64> {
    const STEP: i64 = 1024;

    let position = match position {
        Some(p) => p,
        None => last.unwrap_or(-STEP).checked_add(STEP)?,
    };
    *last = Some(last.map_or(position, |p| p.max(position)));
    Some(position)
}

fn label<'a>(labels: &'a [BotLabel], i: usize, id: &str) -> Result<&'a BotLabel> {
    labels
        .iter()
        .find(|l| l.label_id == id)
        .ok_or_else(|| invalid(i, "Unknown label."))
}

fn save(t: &mut TaskStoreTables<'_>, rows: &[BotIssue]) -> Result<Value> {
    for row in rows {
        t.update_issue(row)?;
    }
    Ok(changed(rows))
}

fn changed(rows: &[BotIssue]) -> Value {
    json!({"issues":rows.iter().map(|r|json!({"issueId":r.issue_id,"path":path(r)})).collect::<Vec<_>>()})
}

fn new_id() -> String {
    Uuid::now_v7().to_string()
}

pub(super) fn invalid(i: usize, reason: &str) -> TaskStoreError {
    TaskStoreError::BoardInput(format!("Item {}: {reason}", i + 1))
}
