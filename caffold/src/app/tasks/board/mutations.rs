//! Validate the entire batch under the same store transaction as its writes.
use super::{box_summaries, owned, path, regular_task};
use crate::agent::task_management_tools::board::{BoardCall, Edge, Placement};
use crate::task_store::{
    BotBox, BotIssue, BotIssueEdge, BotIssueLabel, BotLabel, TaskStoreError, TaskStoreTables,
};
use chrono::Utc;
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
                if let Some(id) = &item.box_id {
                    owned_box(&boxes, i, id)?;
                }
                check_task(t, i, &item.task_id)?;
                links.extend(label_links(&labels, i, &id, item.label_ids)?);
                rows.push(BotIssue {
                    issue_id: id,
                    bot_id: bot.into(),
                    title: item.title,
                    description: item.description,
                    row_index: item.row.into(),
                    column_index: item.column.into(),
                    task_id: item.task_id,
                    box_id: item.box_id,
                    closed_at: None,
                });
            }
            check_cells(t, bot, &rows)?;
            t.insert_issues(&rows)?;
            t.insert_issue_labels(&links)?;
            Ok(changed(&rows))
        }
        BoardCall::Edit(batch) => {
            let labels = t.bot_labels(bot)?;
            let boxes = t.bot_boxes(bot)?;
            let mut rows = Vec::new();
            let mut replace = Vec::new();
            let mut moving = false;
            let mut links = Vec::new();
            for (i, item) in batch.into_iter().enumerate() {
                let mut row = owned(t, bot, &item.issue_id, i)?;
                if let Some(id) = item.box_id {
                    if let Some(id) = &id {
                        owned_box(&boxes, i, id)?;
                    }
                    row.box_id = id;
                }
                if let (Some(r), Some(c)) = (item.row, item.column) {
                    if row.closed_at.is_some() {
                        return Err(invalid(i, "Reopen this issue to move it."));
                    }
                    row.row_index = r.into();
                    row.column_index = c.into();
                    moving = true;
                }
                if let Some(title) = item.title {
                    row.title = title;
                }
                if let Some(body) = item.description {
                    row.description = body;
                }
                if let Some(task) = item.task_id {
                    check_task(t, i, &task)?;
                    row.task_id = task;
                }
                if let Some(ids) = item.label_ids {
                    links.extend(label_links(&labels, i, &item.issue_id, ids)?);
                    replace.push(item.issue_id);
                }
                rows.push(row);
            }
            if moving {
                check_cells(t, bot, &rows)?;
            }
            t.remove_issue_labels(&replace)?;
            t.insert_issue_labels(&links)?;
            save(t, &rows)
        }
        BoardCall::Close(ids) => {
            let now = Utc::now().timestamp_millis();
            let mut rows = Vec::new();
            for (i, id) in ids.iter().enumerate() {
                let mut row = owned(t, bot, id, i)?;
                if row.closed_at.is_some() {
                    return Err(invalid(i, "Already closed."));
                }
                row.closed_at = Some(now);
                rows.push(row);
            }
            save(t, &rows)
        }
        BoardCall::Reopen(batch) => reopen(t, bot, batch),
        BoardCall::SetEdges(edges) => connect(t, bot, edges, true),
        BoardCall::RemoveEdges(edges) => connect(t, bot, edges, false),
        BoardCall::CreateLabels(batch) => {
            let mut last = t.bot_labels(bot)?.last().map_or(-1, |r| r.position);
            let mut rows = Vec::new();
            for (i, item) in batch.into_iter().enumerate() {
                let position = match item.position {
                    Some(p) => p,
                    None => last
                        .checked_add(1)
                        .ok_or_else(|| invalid(i, "Supply an explicit position."))?,
                };
                last = last.max(position);
                rows.push(BotLabel {
                    label_id: new_id(),
                    bot_id: bot.into(),
                    name: item.name,
                    color: item.color,
                    position,
                });
            }
            t.insert_labels(&rows)?;
            Ok(json!({"labels":rows}))
        }
        BoardCall::EditLabels(batch) => {
            let labels = t.bot_labels(bot)?;
            let mut rows = Vec::new();
            for (i, item) in batch.into_iter().enumerate() {
                let mut row = label(&labels, i, &item.label_id)?.clone();
                if let Some(name) = item.name {
                    row.name = name
                }
                if let Some(color) = item.color {
                    row.color = color
                }
                if let Some(pos) = item.position {
                    row.position = pos
                }
                rows.push(row);
            }
            for row in &rows {
                t.update_label(row)?;
            }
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
        BoardCall::EditBoxes(batch) => {
            let boxes = t.bot_boxes(bot)?;
            let mut rows = Vec::new();
            for (i, item) in batch.into_iter().enumerate() {
                let mut row = owned_box(&boxes, i, &item.box_id)?.clone();
                if let Some(name) = item.name {
                    row.name = name;
                }
                if let Some(color) = item.color {
                    row.color = color;
                }
                if let Some(position) = item.position {
                    row.position = position;
                }
                rows.push(row);
            }
            for row in &rows {
                t.update_box(row)?;
            }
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

fn reopen(t: &mut TaskStoreTables<'_>, bot: &str, batch: Vec<Placement>) -> Result<Value> {
    let mut rows = Vec::new();
    for (i, item) in batch.into_iter().enumerate() {
        let mut row = owned(t, bot, &item.issue_id, i)?;
        if row.closed_at.is_none() {
            return Err(invalid(i, "Already open."));
        }
        if let (Some(r), Some(c)) = (item.row, item.column) {
            row.row_index = r.into();
            row.column_index = c.into();
        }
        row.closed_at = None;
        rows.push(row);
    }
    check_cells(t, bot, &rows)?;
    save(t, &rows)
}

fn check_cells(t: &mut TaskStoreTables<'_>, bot: &str, rows: &[BotIssue]) -> Result<()> {
    let moving = rows.iter().map(|r| &r.issue_id).collect::<HashSet<_>>();
    let mut cells = HashMap::new();
    for row in t.open_issues(bot)? {
        if !moving.contains(&row.issue_id) {
            cells.insert((row.row_index, row.column_index), row.issue_id);
        }
    }
    for (i, row) in rows.iter().enumerate() {
        // Keep the original batch index when edits mix open and closed issues.
        if row.closed_at.is_some() {
            continue;
        }
        let cell = (row.row_index, row.column_index);
        if let Some(other) = cells.insert(cell, row.issue_id.clone()) {
            return Err(invalid(
                i,
                &format!(
                    "Cell {cell:?} conflicts with {other}. Choose a free cell or move both issues together."
                ),
            ));
        }
    }
    Ok(())
}

fn connect(t: &mut TaskStoreTables<'_>, bot: &str, edges: Vec<Edge>, set: bool) -> Result<Value> {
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
    for row in &rows {
        t.delete_issue_edge(&row.source_issue_id, &row.target_issue_id)?;
    }
    if set {
        t.insert_issue_edges(&rows)?;
    }
    Ok(json!({"updated":rows.len()}))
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
