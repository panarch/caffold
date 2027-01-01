//! Each workspace owns its graph. Assigned bots, linked Tasks and schedules keep their original owners.
//! Any conversation may read a named board, but only the owner changes it.

mod mutations;

use super::{
    active_list::{ActiveTask, observe_tasks, tasks_in_managed_worktrees},
    bot_path,
    live::TaskListEvents,
    runtime::TaskRuntime,
    schedules,
    sessions::TaskSessions,
};
use crate::{
    agent::task_management_tools::board::BoardCall,
    task_store::{
        BoardBox, BoardIssue, BoardLabel, BoardLabelSection, BoardList, BoardNode, IssuePlacement,
        ManagedTask, ManagedWorktree, TaskStore, TaskStoreError, TaskStoreTables,
    },
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

type Result<T> = std::result::Result<T, TaskStoreError>;

pub(super) async fn execute(
    runtime: &TaskRuntime,
    sessions: &TaskSessions,
    store: TaskStore,
    events: TaskListEvents,
    caller: String,
    call: BoardCall,
) -> std::result::Result<Value, String> {
    let result = tokio::task::spawn_blocking(move || match call {
        BoardCall::Board { workspace_id } => store.read(|t| {
            let workspace = board_to_read(t, &caller, workspace_id)?;
            read(t, &workspace, None, true)
        }),
        BoardCall::Issues {
            workspace_id,
            issue_ids,
        } => store.read(|t| {
            let workspace = board_to_read(t, &caller, workspace_id)?;
            read(t, &workspace, Some(&issue_ids), true)
        }),
        BoardCall::Closed(cursor) => store.read(|t| {
            let workspace = board_to_read(t, &caller, None)?;
            closed(t, &workspace, cursor.as_deref()).map(View::plain)
        }),
        command => {
            let links = matches!(command, BoardCall::Link(_));
            let (workspace, answer) = store.transaction(|t| {
                let actor = schedules::owner(t, &caller)?;
                let workspace = board_to_read(t, &caller, None)?;
                let answer = mutations::apply(t, &workspace, &actor, command)?;
                Ok((workspace, answer))
            })?;
            if links {
                events.refresh_bot_schedules()
            } else {
                events.refresh_board(workspace);
            }
            Ok(View::plain(answer))
        }
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    Ok(result.project(runtime, sessions).await)
}

pub(super) fn insert_issues(t: &mut TaskStoreTables<'_>, rows: &[BoardIssue]) -> Result<()> {
    let nodes = rows
        .iter()
        .map(|row| BoardNode {
            node_id: &row.issue_id,
            box_id: row.placement.box_id(),
            workspace_id: &row.workspace_id,
        })
        .collect::<Vec<_>>();
    t.insert_nodes(&nodes)?;
    t.insert_issues(rows)
}

pub(super) fn insert_lists(t: &mut TaskStoreTables<'_>, rows: &[BoardList]) -> Result<()> {
    let nodes = rows
        .iter()
        .map(|row| BoardNode {
            node_id: &row.list_id,
            box_id: row.parent_box_id.as_deref(),
            workspace_id: &row.workspace_id,
        })
        .collect::<Vec<_>>();
    t.insert_nodes(&nodes)?;
    t.insert_lists(rows)
}

pub(super) fn insert_boxes(t: &mut TaskStoreTables<'_>, rows: &[BoardBox]) -> Result<()> {
    let nodes = rows
        .iter()
        .map(|row| BoardNode {
            node_id: &row.box_id,
            box_id: row.parent_box_id.as_deref(),
            workspace_id: &row.workspace_id,
        })
        .collect::<Vec<_>>();
    t.insert_nodes(&nodes)?;
    t.insert_boxes(rows)
}

pub(super) fn delete(
    store: &TaskStore,
    events: &TaskListEvents,
    workspace: &str,
    issue: &str,
) -> Result<()> {
    store.transaction(|t| {
        let row = owned(t, workspace, issue, 0)?;
        if row.placement.closed_at().is_none() {
            return Err(TaskStoreError::IssueOpen);
        }
        let ids = [row.issue_id];
        t.remove_node_edges(&ids)?;
        t.remove_issue_labels(&ids)?;
        t.clear_schedule_issue(issue)?;
        t.delete_issue(issue)?;
        t.remove_nodes(&ids)
    })?;
    events.refresh_board(workspace.into());
    events.refresh_bot_schedules();
    Ok(())
}

pub(super) struct View {
    payload: Value,
    active: Vec<ManagedTask>,
    sections: HashSet<String>,
    worktrees: Vec<ManagedWorktree>,
}

impl View {
    fn plain(payload: Value) -> Self {
        Self {
            payload,
            active: vec![],
            sections: HashSet::new(),
            worktrees: vec![],
        }
    }

    pub(super) async fn project(mut self, runtime: &TaskRuntime, sessions: &TaskSessions) -> Value {
        if !self.active.is_empty() {
            let codex = runtime.usable_codex_connection().await;
            let projection = observe_tasks(
                &self.active,
                &self.worktrees,
                sessions,
                codex.as_ref(),
                runtime.claude(),
                runtime.grok(),
            )
            .await;
            let mut live = runtime
                .task_list_snapshot(projection.snapshot)
                .await
                .tasks
                .into_iter()
                .map(|task| (task.task_id.clone(), task))
                .collect::<HashMap<_, _>>();
            let isolated = tasks_in_managed_worktrees(&self.worktrees);
            if let Some(tasks) = self.payload["tasks"].as_array_mut() {
                for task in self.active {
                    let current = live.remove(&task.task_id).unwrap_or_else(|| {
                        ActiveTask::stored(&task, isolated.contains(task.task_id.as_str()))
                    });
                    let recovery = task
                        .section_id()
                        .is_none_or(|id| !self.sections.contains(id));
                    tasks.push(task_row(&current, recovery));
                }
            }
        }
        self.payload
    }
}

// Recency and message timestamps do not change what the board displays.
pub(super) fn task_row(task: &ActiveTask, recovery: bool) -> Value {
    json!({
        "taskId": task.task_id, "title": task.title, "archived": false, "recovery": recovery,
        "threadStatus": task.thread_status, "backgroundWork": task.background_work,
        "unseen": task.unseen, "worktree": task.worktree,
    })
}

// Web clients already follow the bot list and current schedules separately.
// MCP must also work when nobody has a board open. Neither path includes
// prompt bodies.
pub(super) fn read(
    t: &mut TaskStoreTables<'_>,
    workspace: &str,
    requested: Option<&[String]>,
    mcp: bool,
) -> Result<View> {
    require_workspace(t, workspace)?;
    let lists = t.board_lists(workspace)?;
    let rows = match requested {
        Some(ids) => owned_issues(t, workspace, ids)?,
        None => {
            let mut rows = t.open_issues(workspace)?;
            let rank: HashMap<_, _> = lists
                .iter()
                .enumerate()
                .map(|(i, l)| (l.list_id.as_str(), i))
                .collect();
            rows.sort_by_key(|issue| match &issue.placement {
                IssuePlacement::Card { row, column, .. } => (None, 0, Some((*row, *column))),
                IssuePlacement::List { list_id, position } => {
                    (rank.get(list_id.as_str()), *position, None)
                }
                IssuePlacement::Closed { .. } => (None, 0, None),
            });

            rows
        }
    };

    let ids = rows.iter().map(|r| r.issue_id.clone()).collect::<Vec<_>>();
    let (sections, labels) = ordered_labels(t, workspace)?;
    let boxes = t.board_boxes(workspace)?;
    let links = t.issue_labels(&ids)?;

    // Only issues in the main result contribute schedules. Neighbors stay separate.
    let mut nodes = HashMap::new();
    for issue in &rows {
        nodes.insert(issue.issue_id.as_str(), NodeKind::Issue);
    }
    for list in &lists {
        nodes.insert(
            list.list_id.as_str(),
            NodeKind::List {
                positions: Vec::new(),
            },
        );
    }
    for item in &boxes {
        nodes.insert(item.box_id.as_str(), NodeKind::Box);
    }

    // Details follow only the selected issues. The canvas also includes edges
    // between layers, even when there are no open issues.
    let mut endpoints = ids;
    if requested.is_none() {
        endpoints.extend(lists.iter().map(|l| l.list_id.clone()));
        endpoints.extend(boxes.iter().map(|b| b.box_id.clone()));
    }
    let mut edges = t.node_edges(&endpoints)?;
    let mut neighbors = BTreeMap::new();
    if requested.is_some() {
        let others = edges
            .iter()
            .flat_map(|e| [&e.source_node_id, &e.target_node_id])
            .filter(|id| !nodes.contains_key(id.as_str()))
            .cloned()
            .collect::<HashSet<_>>();
        for row in t.issues_by_ids(workspace, &others.into_iter().collect::<Vec<_>>())? {
            neighbors.insert(row.issue_id.clone(), row);
        }

        // Details and neighbors need their slots in the full lists they belong to.
        let mut selected = HashSet::new();
        for issue in rows.iter().chain(neighbors.values()) {
            if let IssuePlacement::List { list_id, .. } = &issue.placement {
                selected.insert(list_id.as_str());
            }
        }

        for (list, position) in t.issue_list_positions(workspace, &selected)? {
            record_position(&mut nodes, &list, position)?;
        }
    } else {
        // The full board is already sorted by list and stored position.
        for issue in &rows {
            if let IssuePlacement::List { list_id, position } = &issue.placement {
                record_position(&mut nodes, list_id, *position)?;
            }
        }
    }

    let known = |id: &str| nodes.contains_key(id) || neighbors.contains_key(id);
    edges.retain(|e| known(&e.source_node_id) && known(&e.target_node_id));
    edges.sort_by(|a, b| {
        (&a.source_node_id, &a.target_node_id).cmp(&(&b.source_node_id, &b.target_node_id))
    });

    let mut assignments: HashMap<&str, HashSet<&str>> = HashMap::new();
    for link in &links {
        assignments
            .entry(&link.issue_id)
            .or_default()
            .insert(&link.label_id);
    }
    let mut issues = Vec::new();
    let mut seen = HashSet::new();
    let mut active = Vec::new();
    let mut tasks = Vec::new();
    for row in &rows {
        let mut issue = summary(row, &nodes)?;
        let cell = match row.placement {
            IssuePlacement::Card { row, column, .. } => Some((row, column)),
            _ => None,
        };
        issue["row"] = json!(cell.map(|(row, _)| row));
        issue["column"] = json!(cell.map(|(_, column)| column));
        issue["taskId"] = json!(row.task_id);
        issue["botId"] = json!(row.bot_id);
        issue["labelIds"] = json!(
            labels
                .iter()
                .filter(|l| assignments
                    .get(row.issue_id.as_str())
                    .is_some_and(|set| set.contains(l.label_id.as_str())))
                .map(|l| &l.label_id)
                .collect::<Vec<_>>()
        );
        if requested.is_some() {
            issue["description"] = json!(row.description);
        }
        issues.push(issue);
        if let Some(id) = &row.task_id
            && seen.insert(id)
            && let Some(task) = regular_task(t, id)?
        {
            if task.archived_at_ms.is_some() {
                tasks.push(json!({"taskId":id,"title":task.display_name,"archived":true}));
            } else {
                active.push(task);
            }
        }
    }

    let mut payload = json!({
        "workspaceId": workspace,
        "lists": list_summaries(&lists),
        "issues": issues,
        "edges": edges,
        "labels": labels,
        "labelSections": sections,
        "boxes": box_summaries(&boxes),
        "tasks": tasks
    });
    if requested.is_some() {
        let summaries = neighbors
            .values()
            .map(|row| summary(row, &nodes))
            .collect::<Result<Vec<_>>>()?;
        payload["neighbors"] = Value::Array(summaries);
    }

    if mcp {
        payload["bots"] = json!(assigned_bots(t, &rows)?);

        let linked = schedules::workspace_rows(t, workspace)?
            .into_iter()
            .filter(|(s, _)| {
                matches!(
                    s.issue_id.as_deref().and_then(|id| nodes.get(id)),
                    Some(NodeKind::Issue)
                )
            })
            .map(|(s, name)| {
                json!({
                    "botName": name,
                    "botId": s.bot_id,
                    "scheduleId": s.schedule_id,
                    "issueId": s.issue_id,
                    "name": s.name,
                    "nextRunAt": s.next_run_at.map(schedules::instant)
                })
            })
            .collect::<Vec<_>>();

        payload["schedules"] = json!(linked);
    }

    let worktrees = if active.is_empty() {
        vec![]
    } else {
        t.managed_worktrees()?
    };
    Ok(View {
        payload,
        sections: if active.is_empty() {
            HashSet::new()
        } else {
            t.managed_sections()?
                .into_iter()
                .map(|r| r.section_id)
                .collect()
        },
        active,
        worktrees,
    })
}

fn assigned_bots(t: &mut TaskStoreTables<'_>, issues: &[BoardIssue]) -> Result<Vec<Value>> {
    let assigned = issues
        .iter()
        .filter_map(|row| row.bot_id.as_deref())
        .collect::<HashSet<_>>();

    let mut bots = Vec::with_capacity(assigned.len());
    for bot in t.managed_bots()? {
        if !assigned.contains(bot.bot_id.as_str()) {
            continue;
        }

        let name = t
            .managed_task(&bot.task_id)?
            .ok_or(TaskStoreError::InvalidRow("managed_bots.task_id"))?
            .display_name;
        bots.push(json!({"name": name, "botId": bot.bot_id, "botPath": bot_path(&bot.bot_id)}));
    }
    Ok(bots)
}

pub(super) fn closed(
    t: &mut TaskStoreTables<'_>,
    workspace: &str,
    cursor: Option<&str>,
) -> Result<Value> {
    require_workspace(t, workspace)?;
    let before = cursor
        .map(|raw| {
            let mut parts = raw.splitn(3, ':');
            if parts.next() != Some(workspace) {
                return Err(TaskStoreError::InvalidCursor);
            }
            let at = parts
                .next()
                .and_then(|s| s.parse::<i64>().ok())
                .filter(|v| *v >= 0)
                .ok_or(TaskStoreError::InvalidCursor)?;
            let id = parts
                .next()
                .filter(|id| Uuid::parse_str(id).is_ok())
                .ok_or(TaskStoreError::InvalidCursor)?;
            Ok((at, id))
        })
        .transpose()?;

    let mut rows = t.closed_issues(workspace, before, 21)?;
    let next = if rows.len() > 20 {
        rows.truncate(20);
        rows.last().and_then(|r| {
            r.placement
                .closed_at()
                .map(|at| format!("{workspace}:{at}:{}", r.issue_id))
        })
    } else {
        None
    };

    let ids = rows.iter().map(|r| r.issue_id.clone()).collect::<Vec<_>>();
    let links = t.issue_labels(&ids)?;
    let (_, labels) = ordered_labels(t, workspace)?;
    let no_nodes = HashMap::new();
    let issues = rows
        .iter()
        .map(|r| {
            let mut item = summary(r, &no_nodes)?;
            item["labels"] = json!(
                labels
                    .iter()
                    .filter(|l| links
                        .iter()
                        .any(|pair| pair.issue_id == r.issue_id && pair.label_id == l.label_id))
                    .collect::<Vec<_>>()
            );
            Ok(item)
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"issues":issues,"nextCursor":next}))
}

/// Every label view follows named sections in order, the labels inside each
/// section, then uncategorized labels. A reference to a section outside the
/// workspace reads as uncategorized.
fn ordered_labels(
    t: &mut TaskStoreTables<'_>,
    workspace: &str,
) -> Result<(Vec<BoardLabelSection>, Vec<BoardLabel>)> {
    let sections = t.board_label_sections(workspace)?;
    let rank = sections
        .iter()
        .enumerate()
        .map(|(i, section)| (section.section_id.as_str(), i))
        .collect::<HashMap<_, _>>();

    let mut labels = t.board_labels(workspace)?;
    for label in &mut labels {
        label.section_id = label
            .section_id
            .take()
            .filter(|id| rank.contains_key(id.as_str()));
    }

    // The sort is stable, so each list keeps the store's position order.
    labels.sort_by_key(|label| {
        label
            .section_id
            .as_deref()
            .map_or(sections.len(), |id| rank[id])
    });
    Ok((sections, labels))
}

// Only open issues that name the Task themselves. Their edge neighbors stay out.
pub(super) fn linked_issues(t: &mut TaskStoreTables<'_>, task: &str) -> Result<Vec<Value>> {
    Ok(t.open_issues_for_task(task)?
        .iter()
        .map(|row| {
            json!({
                "workspaceId": row.workspace_id,
                "issueId": row.issue_id,
                "title": row.title,
                "path": path(row)
            })
        })
        .collect())
}

fn board_to_read(
    t: &mut TaskStoreTables<'_>,
    caller: &str,
    workspace_id: Option<String>,
) -> Result<String> {
    if let Some(workspace) = workspace_id {
        return Ok(workspace);
    }

    let bot = t.bot_for_task(caller)?.ok_or_else(|| {
        TaskStoreError::BoardInput("Supply workspaceId to read a workspace's board.".into())
    })?;

    Ok(bot.workspace_id)
}

fn require_workspace(t: &mut TaskStoreTables<'_>, workspace: &str) -> Result<()> {
    if t.workspace(workspace)?.is_none() {
        return Err(TaskStoreError::BoardInput("Unknown workspace.".into()));
    }
    Ok(())
}

fn regular_task(t: &mut TaskStoreTables<'_>, id: &str) -> Result<Option<ManagedTask>> {
    if t.bot_for_task(id)?.is_some() {
        return Ok(None);
    }
    if let Some(task) = t.managed_task(id)? {
        return Ok(Some(task));
    }
    t.archived_managed_task(id)
}

fn owned(
    t: &mut TaskStoreTables<'_>,
    workspace: &str,
    id: &str,
    index: usize,
) -> Result<BoardIssue> {
    t.issue(id)?
        .filter(|r| r.workspace_id == workspace)
        .ok_or_else(|| mutations::invalid(index, "Unknown issue."))
}

// One ownership join per batch. Preserve input order for responses and errors.
fn owned_issues(
    t: &mut TaskStoreTables<'_>,
    workspace: &str,
    ids: &[String],
) -> Result<Vec<BoardIssue>> {
    let mut rows = t
        .issues_by_ids(workspace, ids)?
        .into_iter()
        .map(|row| (row.issue_id.clone(), row))
        .collect::<HashMap<_, _>>();

    ids.iter()
        .enumerate()
        .map(|(i, id)| {
            rows.remove(id)
                .ok_or_else(|| mutations::invalid(i, "Unknown issue."))
        })
        .collect()
}

fn list_summaries(lists: &[BoardList]) -> Vec<Value> {
    lists
        .iter()
        .map(|row| {
            let mut item = json!(row);
            item["path"] = json!(format!(
                "/workspaces/{}/board?list={}",
                row.workspace_id, row.list_id
            ));
            item
        })
        .collect()
}

fn box_summaries(boxes: &[BoardBox]) -> Vec<Value> {
    boxes
        .iter()
        .map(|row| {
            let mut item = json!(row);
            item["path"] = json!(format!(
                "/workspaces/{}/board?box={}",
                row.workspace_id, row.box_id
            ));
            item
        })
        .collect()
}

enum NodeKind {
    Issue,
    List { positions: Vec<i64> },
    Box,
}

fn record_position(nodes: &mut HashMap<&str, NodeKind>, list: &str, position: i64) -> Result<()> {
    let Some(NodeKind::List { positions }) = nodes.get_mut(list) else {
        return Err(TaskStoreError::InvalidRow("board_issues placement"));
    };
    if positions.last() == Some(&position) {
        return Err(TaskStoreError::InvalidRow("board_issues list_position"));
    }
    positions.push(position);
    Ok(())
}

fn summary(row: &BoardIssue, nodes: &HashMap<&str, NodeKind>) -> Result<Value> {
    let member = match &row.placement {
        IssuePlacement::List { list_id, position } => {
            let Some(NodeKind::List { positions }) = nodes.get(list_id.as_str()) else {
                return Err(TaskStoreError::InvalidRow("board_issues placement"));
            };
            let slot = positions
                .binary_search(position)
                .map_err(|_| TaskStoreError::InvalidRow("board_issues placement"))?;
            Some((list_id, slot))
        }
        _ => None,
    };

    Ok(json!({
        "issueId": row.issue_id,
        "boxId": row.placement.box_id().filter(|id| matches!(nodes.get(*id), Some(NodeKind::Box))),
        "listId": member.map(|(id, _)| id),
        "listPosition": member.map(|(_, position)| position),
        "title": row.title,
        "closedAt": row.placement.closed_at().map(schedules::instant),
        "path": path(row)
    }))
}

fn path(row: &BoardIssue) -> String {
    format!(
        "/workspaces/{}/board?issue={}",
        row.workspace_id, row.issue_id
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        agent::{
            codex::CodexThreadClient,
            task_management_tools::{TaskManagementCall, task_management_call},
        },
        app::tasks::{live::TaskLiveSource, test_support::task_state_with_codex_client},
        fs::RootedFs,
        task_store::{RunBy, take_issue_updates},
    };
    use futures_util::StreamExt;

    fn seed(s: &TaskStore) {
        s.transaction(|t| {
            for id in ["pm", "editor", "worker"] {
                t.insert_managed_task(&ManagedTask::new(id, RunBy::Codex, None, None, None))?;
            }
            t.insert_bot("a", "pm")?;
            t.insert_bot("b", "editor")
        })
        .unwrap()
    }

    fn command(name: &str, args: Value) -> BoardCall {
        let TaskManagementCall::Board(call) = task_management_call(name, &args).unwrap().unwrap()
        else {
            panic!()
        };
        call
    }

    fn write(s: &TaskStore, bot: &str, name: &str, args: Value) -> Result<Value> {
        let TaskManagementCall::Board(call) = task_management_call(name, &args)
            .unwrap()
            .map_err(TaskStoreError::BoardInput)?
        else {
            panic!()
        };

        s.transaction(|t| mutations::apply(t, bot, bot, call))
    }

    fn view(s: &TaskStore) -> Value {
        s.read(|t| read(t, "a", None, true)).unwrap().payload
    }

    fn edge(source: &Value, target: &Value) -> Value {
        json!({"sourceNodeId":source, "targetNodeId":target})
    }

    #[test]
    fn every_pair_of_kinds_shares_one_directed_graph_scoped_to_a_workspace() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let call = |name, input| write(&s, "a", name, input);
        let lists = call(
            "create_lists",
            json!({"lists":[
                {"name":"Build","color":"blue","row":0,"column":0,"rowSpan":2},
                {"name":"Ship","color":"teal","row":0,"column":1,"rowSpan":2,"joinLeft":true}
            ]}),
        )
        .unwrap();
        let boxes = call(
            "create_boxes",
            json!({"boxes":[
                {"name":"Site","color":"blue"},{"name":"QA","color":"teal"}
            ]}),
        )
        .unwrap();
        let l = &lists["lists"][0]["listId"];
        let r = &lists["lists"][1]["listId"];
        let a = &boxes["boxes"][0]["boxId"];
        let b = &boxes["boxes"][1]["boxId"];

        let layers = [edge(l, r), edge(l, b), edge(a, r), edge(a, b)];
        call("update_board", json!({"setEdges":layers})).unwrap();
        let empty = view(&s);
        assert_eq!(empty["issues"], json!([]));
        assert_eq!(empty["edges"].as_array().unwrap().len(), 4);

        let created = call(
            "create_issues",
            json!({"issues":[
                {"title":"Video","row":3,"column":0},{"title":"Preview","listId":l}
            ]}),
        )
        .unwrap();
        let i = &created["issues"][0]["issueId"];
        let j = &created["issues"][1]["issueId"];
        let more = [edge(i, j), edge(i, r), edge(i, b), edge(a, j), edge(r, i)];
        call("update_board", json!({"setEdges":more})).unwrap();
        let before = view(&s);
        let edges = before["edges"].as_array().unwrap();
        assert_eq!(edges.len(), 9);
        assert!(layers.iter().chain(&more).all(|e| edges.contains(e)));

        let foreign = write(
            &s,
            "b",
            "create_boxes",
            json!({"boxes":[{"name":"Other","color":"red"}]}),
        )
        .unwrap();
        let other = &foreign["boxes"][0]["boxId"];
        for invalid in [
            edge(l, other),
            edge(other, a),
            edge(r, r),
            edge(a, &json!("missing")),
            edge(i, b),
            edge(l, j),
            edge(j, l),
            json!({"sourceNodeId":i,"targetNodeId":a,"labelId":null}),
            json!({"sourceIssueId":i,"targetIssueId":j}),
        ] {
            assert!(call("update_board", json!({"setEdges":[edge(b,l),invalid]})).is_err());
        }
        assert!(call("update_board", json!({"removeEdges":[edge(b,l)]})).is_err());
        assert!(
            call(
                "update_board",
                json!({"setEdges":[edge(l,a)],"removeEdges":[edge(l,a)]})
            )
            .is_err()
        );
        assert_eq!(view(&s), before);

        call("close_issues", json!({"issueIds":[i]})).unwrap();
        assert_eq!(view(&s)["edges"].as_array().unwrap().len(), 5);
        let detail = s
            .read(|t| read(t, "a", Some(&[i.as_str().unwrap().into()]), true))
            .unwrap()
            .payload;
        assert_eq!(detail["edges"].as_array().unwrap().len(), 4);
        assert_eq!(detail["neighbors"].as_array().unwrap().len(), 1);
        assert_eq!(detail["neighbors"][0]["issueId"], *j);

        assert!(
            call(
                "reopen_issues",
                json!({"issues":[{"issueId":i,"listId":r}]})
            )
            .is_err()
        );
        assert!(
            call(
                "reopen_issues",
                json!({"issues":[{"issueId":i,"row":3,"column":0,"boxId":b}]})
            )
            .is_err()
        );

        call("delete_lists", json!({"listIds":[r]})).unwrap();
        call("delete_boxes", json!({"boxIds":[b]})).unwrap();
        call(
            "reopen_issues",
            json!({"issues":[{"issueId":i,"row":3,"column":0}]}),
        )
        .unwrap();
        let after = view(&s);
        assert_eq!(after["edges"].as_array().unwrap().len(), 2);
        assert!(after["edges"].as_array().unwrap().contains(&edge(i, j)));
        assert!(after["edges"].as_array().unwrap().contains(&edge(a, j)));
    }

    #[test]
    fn detail_keeps_neighbors_in_their_full_list_without_including_their_schedules() {
        use crate::task_store::BotSchedule;

        let (s, list, later) = queue();
        write(
            &s,
            "a",
            "update_board",
            json!({"setEdges":[
                {"sourceNodeId":"i1","targetNodeId":"i0"},
                {"sourceNodeId":"i1","targetNodeId":"i8"},
                {"sourceNodeId":"i8","targetNodeId":"i0"},
                {"sourceNodeId":"i0","targetNodeId":later},
                {"sourceNodeId":"i8","targetNodeId":later}
            ]}),
        )
        .unwrap();
        s.transaction(|t| {
            for id in ["i1", "i8"] {
                t.insert_schedule(&BotSchedule {
                    schedule_id: format!("schedule-{id}"),
                    bot_id: "a".into(),
                    name: "Review".into(),
                    prompt: "Check the build".into(),
                    dtstart: "20990101T000000Z".into(),
                    rrule: None,
                    next_run_at: Some(4070908800000),
                    issue_id: Some(id.into()),
                    previous_schedule_id: None,
                })?;
            }
            Ok(())
        })
        .unwrap();

        let requested = ["i1".into(), "i0".into()];
        let detail = s
            .read(|t| read(t, "a", Some(&requested), true))
            .unwrap()
            .payload;
        assert_eq!(detail["issues"][0]["issueId"], "i1");
        assert_eq!(detail["issues"][1]["issueId"], "i0");
        assert_eq!(detail["edges"].as_array().unwrap().len(), 4);
        assert_eq!(detail["neighbors"].as_array().unwrap().len(), 1);
        assert_eq!(detail["neighbors"][0]["issueId"], "i8");
        assert_eq!(detail["neighbors"][0]["listId"], list);
        assert_eq!(detail["neighbors"][0]["listPosition"], 8);
        assert_eq!(detail["schedules"].as_array().unwrap().len(), 1);
        assert_eq!(detail["schedules"][0]["issueId"], "i1");
    }

    #[test]
    fn missing_and_foreign_endpoints_do_not_leak_into_board_or_detail_reads() {
        use crate::task_store::BoardNodeEdge;

        let (s, _, _) = queue();
        let other = write(
            &s,
            "b",
            "create_issues",
            json!({"issues":[
                {"title":"Private","row":0,"column":0}
            ]}),
        )
        .unwrap();
        let foreign = other["issues"][0]["issueId"].as_str().unwrap();
        let stored = [("i0", foreign), ("missing", "i0")].map(|(from, to)| BoardNodeEdge {
            source_node_id: from.into(),
            target_node_id: to.into(),
        });
        s.transaction(|t| t.insert_node_edges(&stored)).unwrap();

        let requested = ["i0".into()];
        assert_eq!(view(&s)["edges"], json!([]));
        let detail = s
            .read(|t| read(t, "a", Some(&requested), false))
            .unwrap()
            .payload;
        assert_eq!(detail["neighbors"], json!([]));
        assert_eq!(detail["edges"], json!([]));
        assert_eq!(s.read(|t| t.node_edges(&requested)).unwrap().len(), 2);
    }

    #[test]
    fn membership_and_edges_are_checked_together_before_shifting_rows() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let call = |name, input| write(&s, "a", name, input);
        let lists = call(
            "create_lists",
            json!({"lists":[{"name":"Review","color":"red","row":0,"column":1,"rowSpan":2}]}),
        )
        .unwrap();
        let l = &lists["lists"][0]["listId"];
        let boxes = call(
            "create_boxes",
            json!({"boxes":[{"name":"Ready","color":"red"}]}),
        )
        .unwrap();
        let b = &boxes["boxes"][0]["boxId"];
        let created = call(
            "create_issues",
            json!({"issues":[
                {"title":"Card","row":0,"column":0,"boxId":b},{"title":"Resident","listId":l}
            ]}),
        )
        .unwrap();
        let i = &created["issues"][0]["issueId"];
        let edit = |patch| call("update_board", patch);

        for forbidden in [edge(i, b), edge(b, i)] {
            assert!(edit(json!({"setEdges":[forbidden]})).is_err());
        }
        edit(json!({"setEdges":[edge(i,l),edge(l,i)]})).unwrap();

        let before = view(&s);
        let moves = json!([{"issueId":i,"listId":l,"listPosition":0,"title":"Moved"}]);
        for patch in [
            json!({"issues":moves}),
            json!({"issues":moves,"removeEdges":[edge(i,l)],"boxes":[{"boxId":b,"name":"Rename"}]}),
        ] {
            let error = edit(patch).unwrap_err().to_string();
            assert!(
                error.contains(i.as_str().unwrap()) && error.contains(l.as_str().unwrap()),
                "{error}"
            );
            assert_eq!(view(&s), before);
        }

        let updated = edit(
            json!({"issues":moves,"setEdges":[edge(b,i)],"removeEdges":[edge(i,l),edge(l,i)]}),
        )
        .unwrap();
        assert_eq!(updated["setEdges"], 1);
        assert_eq!(updated["removeEdges"], 2);
        assert_eq!(view(&s)["edges"], json!([edge(b, i)]));

        let back = json!([{"issueId":i,"row":0,"column":0,"boxId":b}]);
        assert!(edit(json!({"issues":back})).is_err());
        edit(json!({"issues":back,"removeEdges":[edge(b,i)]})).unwrap();
        assert_eq!(view(&s)["edges"], json!([]));
    }

    fn add_box(s: &TaskStore, name: &str, parent: &Value) -> Value {
        write(
            s,
            "a",
            "create_boxes",
            json!({"boxes":[{
                "name":name,"color":"blue","parentBoxId":parent
            }]}),
        )
        .unwrap()["boxes"][0]["boxId"]
            .clone()
    }

    #[test]
    fn ancestor_checks_include_hidden_members_and_final_parent_exchanges() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let call = |name, input| write(&s, "a", name, input);
        let edit = |input| call("update_board", input);
        let a = add_box(&s, "Site", &Value::Null);
        let b = add_box(&s, "Launch", &Value::Null);
        let c = add_box(&s, "Review", &b);
        let list = call(
            "create_lists",
            json!({"lists":[
                {"name":"QA","row":0,"column":0,"rowSpan":2,"color":"red","parentBoxId":c}
            ]}),
        )
        .unwrap()["lists"][0]["listId"]
            .clone();
        let issue = call(
            "create_issues",
            json!({"issues":[{"title":"Phone","listId":list}]}),
        )
        .unwrap()["issues"][0]["issueId"]
            .clone();

        edit(json!({"setEdges":[edge(&a,&issue),edge(&issue,&a)]})).unwrap();
        let before = view(&s);
        let nest = json!([{"boxId":b,"parentBoxId":a}]);
        for patch in [
            json!({"boxes":nest}),
            json!({"boxes":nest,"removeEdges":[edge(&a,&issue)]}),
            json!({"boxes":[{"boxId":a,"parentBoxId":a}]}),
            json!({"boxes":[{"boxId":b,"parentBoxId":c}]}),
            json!({"boxes":[{"boxId":a,"parentBoxId":c},{"boxId":b,"parentBoxId":a}]}),
            json!({"setEdges":[edge(&b,&issue)]}),
            json!({"setEdges":[edge(&issue,&b)]}),
            json!({"setEdges":[edge(&list,&b)]}),
            json!({"setEdges":[edge(&c,&b)]}),
        ] {
            assert!(edit(patch).is_err());
            assert_eq!(view(&s), before);
        }

        edit(json!({"boxes":nest,"removeEdges":[edge(&a,&issue), edge(&issue,&a)]})).unwrap();
        assert!(edit(json!({"setEdges":[edge(&issue,&a)]})).is_err());

        edit(
            json!({"boxes":[{"boxId":b,"parentBoxId":c},{"boxId":c,"parentBoxId":null}],
            "setEdges":[edge(&a,&issue),edge(&b,&list)]}),
        )
        .unwrap();
        let board = view(&s);
        assert_eq!(board["boxes"][1]["parentBoxId"], c);
        assert!(board["boxes"][2]["parentBoxId"].is_null());
        assert_eq!(board["lists"][0]["parentBoxId"], c);
        assert_eq!(board["issues"], before["issues"]);

        call("close_issues", json!({"issueIds":[issue]})).unwrap();
        edit(json!({"setEdges":[edge(&issue,&c)]})).unwrap();
        let reopen = json!({"issues":[{"issueId":issue,"listId":list}]});
        assert!(call("reopen_issues", reopen.clone()).is_err());
        edit(json!({"removeEdges":[edge(&issue,&c)]})).unwrap();
        call("reopen_issues", reopen).unwrap();
        assert_eq!(view(&s)["issues"], before["issues"]);
    }

    #[test]
    fn joined_columns_share_a_direct_parent_only_while_adjacent() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let call = |name, input| write(&s, "a", name, input);
        let edit = |lists| call("update_board", json!({"lists":lists}));
        let outer = add_box(&s, "Site", &Value::Null);
        let left = add_box(&s, "Build", &outer);
        let right = add_box(&s, "Review", &outer);
        let column = |i, parent: &Value| {
            json!({"name":"Queue","row":0,"column":i,
            "rowSpan":2,"joinLeft":true,"parentBoxId":parent,"color":"red"})
        };
        let lists = call(
            "create_lists",
            json!({"lists":[column(0,&left),column(1,&left),column(2,&left)]}),
        )
        .unwrap();
        let id = |i: usize| &lists["lists"][i]["listId"];

        let before = view(&s);
        assert!(call("create_lists", json!({"lists":[column(3,&right)]})).is_err());
        for patch in [
            json!([{"listId":id(1),"parentBoxId":right}]),
            json!([{"listId":id(1),"joinLeft":false,"parentBoxId":right}]),
            json!([{"listId":id(0),"parentBoxId":null}]),
        ] {
            let message = edit(patch).unwrap_err().to_string();
            assert!(message.contains("joinLeft"), "{message}");
            assert_eq!(view(&s), before);
        }

        edit(json!([{"listId":id(1),"parentBoxId":right,"rowSpan":3}])).unwrap();
        assert!(edit(json!([{"listId":id(1),"rowSpan":2}])).is_err());
        edit(json!([{"listId":id(1),"rowSpan":2,"row":0,"column":4}])).unwrap();
        assert!(edit(json!([{"listId":id(1),"row":0,"column":1}])).is_err());
        edit(json!([{"listId":id(1),"row":0,"column":1,"joinLeft":false},
                    {"listId":id(2),"joinLeft":false}]))
        .unwrap();
        edit(
            json!([{"listId":id(0),"parentBoxId":right},{"listId":id(1),"joinLeft":true},
                    {"listId":id(2),"joinLeft":true,"parentBoxId":right}]),
        )
        .unwrap();
        assert!(
            view(&s)["lists"]
                .as_array()
                .unwrap()
                .iter()
                .all(|l| l["parentBoxId"] == right)
        );
    }

    #[test]
    fn removing_nested_boxes_skips_all_deleted_parents_in_either_order() {
        for reverse in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("nested.redb");
            let s = TaskStore::redb(&path).unwrap();
            seed(&s);
            let call = |name, input| write(&s, "a", name, input);
            let a = add_box(&s, "A", &Value::Null);
            let b = add_box(&s, "B", &a);
            let c = add_box(&s, "C", &b);
            let d = add_box(&s, "D", &c);
            let lists = call(
                "create_lists",
                json!({"lists":[
                    {"name":"QA","row":0,"column":0,"rowSpan":2,"color":"red","parentBoxId":b}
                ]}),
            )
            .unwrap();
            let l = &lists["lists"][0]["listId"];
            call(
                "create_issues",
                json!({"issues":[{"title":"Card","row":1,"column":2,"boxId":c},
                {"title":"Member","listId":l}]}),
            )
            .unwrap();
            call("update_board", json!({"setEdges":[edge(l,&d),edge(&c,l)]})).unwrap();
            let ids = if reverse {
                json!([c, b])
            } else {
                json!([b, c])
            };

            let before = view(&s);
            let deletion = json!({"boxIds":ids});
            let result: Result<()> = s.transaction(|t| {
                mutations::apply(t, "a", "a", command("delete_boxes", deletion.clone()))?;
                Err(TaskStoreError::UnexpectedPayload)
            });
            assert!(result.is_err());
            assert_eq!(view(&s), before);
            call("delete_boxes", deletion).unwrap();
            drop(s);

            let s = TaskStore::redb(&path).unwrap();
            let after = view(&s);
            assert_eq!(after["boxes"][1]["boxId"], d);
            assert_eq!(after["boxes"][1]["parentBoxId"], a);
            assert_eq!(after["lists"][0]["parentBoxId"], a);
            assert_eq!(after["issues"][0]["boxId"], a);
            assert_eq!(after["issues"][1], before["issues"][1]);
            assert_eq!(after["edges"], json!([edge(l, &d)]));

            write(&s, "a", "delete_boxes", json!({"boxIds":[a]})).unwrap();
            let root = view(&s);
            assert!(root["boxes"][0]["parentBoxId"].is_null());
            assert!(root["lists"][0]["parentBoxId"].is_null());
            assert!(root["issues"][0]["boxId"].is_null());
        }
    }

    #[tokio::test]
    async fn board_gateway_follows_committed_issues_across_reconnects() {
        use crate::app::{auth::VerifiedDevice, live_updates};
        use crate::watch::WatchHub;
        use axum::{
            Extension,
            body::Body,
            http::{Request, StatusCode},
        };
        use std::time::Duration;
        use tokio::sync::watch;
        use tower::ServiceExt;
        use uuid::Uuid;

        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let bot = Uuid::now_v7().to_string();
        state
            .task_store
            .transaction(|t| {
                for task in ["pm", "worker"] {
                    t.insert_managed_task(&ManagedTask::new(task, RunBy::Codex, None, None, None))?;
                }
                t.insert_bot(&bot, "pm")
            })
            .unwrap();
        let app = live_updates::router(
            TaskLiveSource::new(&state),
            WatchHub::new(state.fs.clone(), state.shutdown.clone()),
            watch::channel(None).1,
            state.shutdown.clone(),
        )
        .layer(Extension(VerifiedDevice::fixture()));

        for generation in [1, 2] {
            let response = app
                .clone()
                .oneshot(Request::get("/api/live").body(Body::empty()).unwrap())
                .await
                .unwrap();
            let mut frames = Box::pin(response.into_body().into_data_stream().map(|frame| {
                let frame = frame.unwrap();
                let data = std::str::from_utf8(&frame)
                    .unwrap()
                    .lines()
                    .find_map(|line| line.strip_prefix("data: "))
                    .unwrap();
                serde_json::from_str::<Value>(data).unwrap()
            }));

            let ready = frames.next().await.unwrap();
            let id = ready["connectionId"].as_str().unwrap();
            let control = Request::put(format!("/api/live/{id}/subscriptions"))
                .header("host", "localhost")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "controlRevision":1, "taskList":null, "taskDetail":null, "watches":[],
                        "workspaceBoard":{"workspaceId":bot, "generation":generation}
                    })
                    .to_string(),
                ))
                .unwrap();
            assert_eq!(
                app.clone().oneshot(control).await.unwrap().status(),
                StatusCode::NO_CONTENT
            );

            tokio::time::timeout(Duration::from_secs(5), async {
                let opened = frames.next().await.unwrap();
                assert_eq!(opened["type"], "channel-open");
                assert_eq!(opened["channel"], "workspace-board");
                if generation == 1 {
                    assert_eq!(frames.next().await.unwrap()["payload"]["issues"], json!([]));
                    write(
                        &state.task_store,
                        &bot,
                        "create_issues",
                        json!({"issues": [
                            {"title": "From the conversation", "row": -2, "column": 3}
                        ]}),
                    )
                    .unwrap();
                    state.task_list_events.refresh_board(bot.clone());
                }
                let event = frames.next().await.unwrap();
                assert_eq!(event["type"], "workspace-board-snapshot");
                assert_eq!(event["generation"], generation);
                assert_eq!(event["payload"]["workspaceId"], bot);
                assert_eq!(event["payload"]["issues"][0]["row"], -2);
            })
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn linked_tasks_publish_only_visible_changes_without_a_subscription() {
        use crate::agent::{
            Conversation,
            codex::{CodexThread, MockCodexResponse},
        };
        use crate::app::tasks::{
            TaskDetailPublication, TaskDetailSync,
            detail::loading_detail,
            projection::{TaskRecord, task_record_from_conversation},
            test_support::task_thread_list,
        };

        let root = tempfile::tempdir().unwrap();
        let list = task_thread_list("worker", root.path());
        let mut reviewing = list.clone();
        reviewing["data"][0]["status"] = json!({
            "type": "active",
            "activeFlags": ["waitingOnApproval", "waitingOnUserInput"]
        });

        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/list", reviewing)]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        seed(&state.task_store);
        let created = write(
            &state.task_store,
            "a",
            "create_issues",
            json!({"issues":[
                {"title":"Review","row":1,"column":0,"taskId":"worker"},
                {"title":"Ship","row":1,"column":1,"taskId":"worker"}
            ]}),
        )
        .unwrap();

        state.task_runtime.spawn_test_bridge(client.clone(), 1);
        let mut stream = Box::pin(TaskLiveSource::new(&state).workspace_board("a".into()));
        let first = stream.next().await.unwrap();
        assert_eq!(first["payload"]["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(first["payload"]["tasks"][0]["recovery"], true);
        assert_eq!(
            first["payload"]["tasks"][0]["threadStatus"],
            json!({ "type": "active", "activeFlags": ["waitingOnUserInput"] })
        );
        assert_eq!(client.mock_requests().await.len(), 1);

        let thread: CodexThread = serde_json::from_value(list["data"][0].clone()).unwrap();
        let mut task = task_record_from_conversation(&Conversation::from(&thread), &[], None);
        task.title = "Renamed".into();
        task.background_work = true;
        let publish = |revision, task: TaskRecord| {
            let task_id = task.task_id.clone();
            let mut detail = loading_detail(&task_id, revision, None);
            detail.task = Some(task);
            state
                .task_sync
                .publish(TaskDetailPublication::Sync(Box::new(TaskDetailSync {
                    task_id,
                    revision,
                    detail,
                    reason: "app-server-notification",
                    error: None,
                })));
        };
        let mut elsewhere = task.clone();
        elsewhere.task_id = "elsewhere".into();
        publish(1, elsewhere);
        publish(2, task.clone());

        let change = stream.next().await.unwrap();
        assert_eq!(change["payload"]["changedTaskId"], "worker");
        assert_eq!(change["payload"]["tasks"][0]["title"], "Renamed");
        assert_eq!(change["payload"]["tasks"][0]["backgroundWork"], true);

        publish(3, task.clone());
        task.title = "Outdated".into();
        publish(1, task.clone());
        task.title = "Current".into();
        publish(4, task.clone());
        assert_eq!(
            stream.next().await.unwrap()["payload"]["tasks"][0]["title"],
            "Current"
        );
        assert_eq!(client.mock_requests().await.len(), 1);

        state
            .lifecycle
            .archive_record("worker")
            .await
            .unwrap()
            .unwrap();
        state.task_list_events.remove("elsewhere", "deleted");
        state.task_list_events.remove("worker", "archived");
        assert_eq!(
            stream.next().await.unwrap()["payload"]["tasks"][0]["archived"],
            true
        );

        let rows = &created["issues"];
        write(
            &state.task_store,
            "a",
            "close_issues",
            json!({"issueIds":[rows[0]["issueId"],rows[1]["issueId"]]}),
        )
        .unwrap();
        state.task_list_events.refresh_board("a".into());
        assert_eq!(stream.next().await.unwrap()["payload"]["issues"], json!([]));

        publish(5, task);
        let update = stream.next().await.unwrap();
        assert_eq!(update["type"], "workspace-board-invalidated");
        assert_eq!(update["payload"]["taskId"], "worker");
        assert!(
            state
                .task_store
                .read(|t| t.subscribed_bots("worker"))
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn both_stores_validate_final_cells_and_keep_the_graph_when_closed() {
        let dir = tempfile::tempdir().unwrap();
        for s in [
            TaskStore::memory().unwrap(),
            TaskStore::redb(dir.path().join("test.redb")).unwrap(),
        ] {
            seed(&s);
            let submit = |name, args| write(&s, "a", name, args);
            let labels = submit(
                "create_labels",
                json!({"labels": [
                    {"name":"Review","color":"amber"},
                    {"name":"unused","color":"slate"}
                ]}),
            )
            .unwrap();
            let l = &labels["labels"][0]["labelId"];
            let rows = submit("create_issues", json!({"issues": [
                {"title":"A","description":"  **a**\n","row":-1,"column":0,"taskId":"worker","labelIds":[l]},
                {"title":"B","row":0,"column":0}
            ]})).unwrap();
            let a = &rows["issues"][0]["issueId"];
            let b = &rows["issues"][1]["issueId"];
            let before = view(&s);

            // A storage error after a valid write must roll back the whole batch.
            let failed = s.transaction(|t| {
                let call = command(
                    "create_issues",
                    json!({"issues": [
                        {"title":"First","row":3,"column":2},
                        {"title":"Second","row":3,"column":3}
                    ]}),
                );
                mutations::apply(t, "a", "a", call)?;
                let duplicate = t.issue(a.as_str().unwrap())?.unwrap();
                insert_issues(t, &[duplicate])
            });
            assert!(failed.is_err());
            assert_eq!(view(&s), before);
            assert_eq!(before["issues"][0]["labelIds"][0], *l);
            assert!(before["issues"][0].get("description").is_none());

            let error = submit(
                "update_board",
                json!({"issues": [
                    {"issueId":a,"row":1,"column":1},
                    {"issueId":b,"row":1,"column":1}
                ]}),
            )
            .unwrap_err()
            .to_string();
            assert!(error.contains("Item 2") && error.contains("(1, 1)"));
            assert!(
                submit(
                    "update_board",
                    json!({"issues": [
                        {"issueId":a,"title":"Changed"},
                        {"issueId":b,"taskId":"editor"}
                    ]})
                )
                .is_err()
            );
            assert!(write(&s, "b", "close_issues", json!({"issueIds":[a]})).is_err());
            assert_eq!(view(&s), before);

            submit(
                "update_board",
                json!({"issues": [
                    {"issueId":a,"row":0,"column":0},
                    {"issueId":b,"row":-1,"column":0}
                ]}),
            )
            .unwrap();
            let ab = json!({"sourceNodeId":a,"targetNodeId":b});
            let ba = json!({"sourceNodeId":b,"targetNodeId":a});
            submit("update_board", json!({"setEdges":[ab,ba]})).unwrap();
            assert!(submit("update_board", json!({"setEdges":[ab]})).is_err());
            assert!(
                submit(
                    "update_board",
                    json!({"setEdges":[{"sourceNodeId":a,"targetNodeId":a}]})
                )
                .is_err()
            );

            submit(
                "update_board",
                json!({"labels":[{"labelId":l,"name":"renamed","color":"pink","position":-2}]}),
            )
            .unwrap();
            s.transaction(|t| {
                t.archive_managed_task("worker", 1234)?;
                Ok(())
            })
            .unwrap();
            assert_eq!(view(&s)["tasks"][0]["archived"], true);

            submit("close_issues", json!({"issueIds":[a]})).unwrap();
            assert_eq!(view(&s)["edges"], json!([]));
            let id = a.as_str().unwrap().to_string();
            let detail = s.read(|t| read(t, "a", Some(&[id]), true)).unwrap().payload;
            assert_eq!(detail["issues"][0]["description"], "  **a**\n");
            assert_eq!(detail["neighbors"][0]["issueId"], *b);
            assert_eq!(detail["edges"].as_array().unwrap().len(), 2);

            let foreign = write(
                &s,
                "b",
                "create_labels",
                json!({"labels":[{"name":"B","color":"green"}]}),
            )
            .unwrap();
            let before = view(&s);
            let bad = submit("create_issues", json!({"issues":[
                {"title":"Valid","row":3,"column":0},
                {"title":"Invalid","row":4,"column":0,"labelIds":[foreign["labels"][0]["labelId"]]}
            ]})).unwrap_err().to_string();
            assert!(bad.contains("Item 2"));
            assert_eq!(view(&s), before);
            assert!(
                submit(
                    "update_board",
                    json!({"setEdges":[{"sourceNodeId":a,"targetNodeId":b,"labelId":l}]})
                )
                .is_err()
            );

            submit(
                "update_board",
                json!({"issues":[{"issueId":a,"description":"","labelIds":[],"taskId":null}]}),
            )
            .unwrap();
            let id = a.as_str().unwrap().to_string();
            let cleared = s.read(|t| read(t, "a", Some(&[id]), true)).unwrap().payload;
            assert_eq!(cleared["issues"][0]["labelIds"], json!([]));
            assert!(cleared["issues"][0]["taskId"].is_null());
            assert_eq!(cleared["issues"][0]["description"], "");

            submit("delete_labels", json!({"labelIds":[l]})).unwrap();
            let occupy = submit(
                "create_issues",
                json!({"issues":[{"title":"C","row":0,"column":0}]}),
            )
            .unwrap();
            let conflict = submit(
                "reopen_issues",
                json!({"issues":[{"issueId":a,"row":0,"column":0}]}),
            )
            .unwrap_err()
            .to_string();
            assert!(conflict.contains(occupy["issues"][0]["issueId"].as_str().unwrap()));
            assert!(conflict.contains("(0, 0)"));
            assert!(
                submit(
                    "update_board",
                    json!({"issues":[{"issueId":a,"row":2,"column":0}]})
                )
                .is_err()
            );
            assert!(submit("close_issues", json!({"issueIds":[a]})).is_err());
            submit(
                "reopen_issues",
                json!({"issues":[{"issueId":a,"row":2,"column":0}]}),
            )
            .unwrap();
            assert!(submit("reopen_issues", json!({"issues":[{"issueId":a}]})).is_err());
            let after = view(&s);
            assert_eq!(after["edges"].as_array().unwrap().len(), 2);
            assert!(
                after["edges"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|e| e.get("labelId").is_none())
            );

            submit("update_board", json!({"removeEdges":[ab]})).unwrap();
            submit(
                "update_board",
                json!({"issues": [
                    {"issueId":a,"title":"updated","description":"","taskId":null,"labelIds":[]}
                ]}),
            )
            .unwrap();
            assert_eq!(view(&s)["tasks"], json!([]));
            assert_eq!(view(&s)["edges"][0]["sourceNodeId"], *b);
        }
    }

    #[test]
    fn box_order_is_stable_and_an_overflow_does_not_insert_part_of_a_batch() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        write(
            &s,
            "a",
            "create_boxes",
            json!({"boxes":[
                {"name":"Review","color":"blue","position":-2},
                {"name":"Publish","color":"green","position":-2},
                {"name":"Later","color":"pink"}
            ]}),
        )
        .unwrap();
        let before = view(&s);
        let boxes = &before["boxes"];
        assert_eq!(boxes[0]["position"], -2);
        assert_eq!(boxes[1]["position"], -2);
        assert!(boxes[0]["boxId"].as_str().unwrap() < boxes[1]["boxId"].as_str().unwrap());
        assert_eq!(boxes[2]["position"], -1);

        let error = write(
            &s,
            "a",
            "create_boxes",
            json!({"boxes":[
                {"name":"Last","color":"red","position":i64::MAX},
                {"name":"Next","color":"blue"}
            ]}),
        )
        .unwrap_err();
        assert!(error.to_string().contains("Item 2"));
        assert_eq!(view(&s), before);
    }

    #[test]
    fn invalid_membership_blocks_snapshots_and_edits() {
        let s = TaskStore::memory().unwrap();
        seed(&s);

        let lists = write(
            &s,
            "a",
            "create_lists",
            json!({"lists":[
                {"name":"QA","color":"blue","row":-1,"column":2,"rowSpan":2}
            ]}),
        )
        .unwrap();
        let id = &lists["lists"][0]["listId"];
        let rows = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[{"title":"A","listId":id},{"title":"B","listId":id}]}),
        )
        .unwrap();
        let issue = rows["issues"][0]["issueId"].as_str().unwrap();

        let edit = json!({"issues":[{"issueId":issue,"title":"Changed"}]});

        s.transaction(|t| t.set_issue_position(issue, id.as_str().unwrap(), 1))
            .unwrap();
        assert!(matches!(
            s.read(|t| read(t, "a", None, false)),
            Err(TaskStoreError::InvalidRow("board_issues list_position"))
        ));
        let requested = [issue.to_owned()];
        assert!(matches!(
            s.read(|t| read(t, "a", Some(&requested), true)),
            Err(TaskStoreError::InvalidRow("board_issues list_position"))
        ));

        let duplicate = s.read(|t| t.issue(issue)).unwrap().unwrap();
        assert!(matches!(
            write(&s, "a", "update_board", edit.clone()),
            Err(TaskStoreError::InvalidRow("board_issues placement"))
        ));
        assert_eq!(s.read(|t| t.issue(issue)).unwrap().unwrap(), duplicate);

        s.transaction(|t| {
            t.set_issue_position(issue, id.as_str().unwrap(), 0)?;
            t.delete_list(id.as_str().unwrap())
        })
        .unwrap();
        assert!(matches!(
            s.read(|t| read(t, "a", None, false)),
            Err(TaskStoreError::InvalidRow("board_issues placement"))
        ));
        let orphan = s.read(|t| t.issue(issue)).unwrap().unwrap();
        assert!(matches!(
            write(&s, "a", "update_board", edit),
            Err(TaskStoreError::InvalidRow("board_issues placement"))
        ));
        assert_eq!(s.read(|t| t.issue(issue)).unwrap().unwrap(), orphan);
    }

    #[test]
    fn editing_a_closed_member_preserves_closure_until_an_explicit_reopen() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let lists = write(
            &s,
            "a",
            "create_lists",
            json!({"lists":[{"name":"Queue","color":"blue","row":0,"column":2,"rowSpan":2}]}),
        )
        .unwrap();
        let list = &lists["lists"][0]["listId"];
        let created = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[{"title":"Draft","listId":list}]}),
        )
        .unwrap();
        let id = created["issues"][0]["issueId"].as_str().unwrap();

        write(&s, "a", "close_issues", json!({"issueIds":[id]})).unwrap();
        let before = s.read(|t| t.issue(id)).unwrap().unwrap();
        assert!(matches!(before.placement, IssuePlacement::Closed { .. }));

        write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":id,"title":"Ready"}]}),
        )
        .unwrap();
        let edited = s.read(|t| t.issue(id)).unwrap().unwrap();
        assert_eq!(edited.title, "Ready");
        assert_eq!(edited.placement, before.placement);

        let rejected = write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":id,"title":"Lost","listId":list}]}),
        );
        assert!(matches!(rejected, Err(TaskStoreError::BoardInput(_))));
        assert_eq!(s.read(|t| t.issue(id)).unwrap().unwrap(), edited);

        write(
            &s,
            "a",
            "reopen_issues",
            json!({"issues":[{"issueId":id,"row":-1,"column":2}]}),
        )
        .unwrap();
        let board = view(&s);
        let issue = &board["issues"][0];
        assert_eq!(issue["title"], "Ready");
        assert_eq!(issue["row"], -1);
        assert_eq!(issue["column"], 2);
        assert_eq!(issue.get("listId"), Some(&Value::Null));
        assert_eq!(issue.get("listPosition"), Some(&Value::Null));
        assert_eq!(issue.get("closedAt"), Some(&Value::Null));

        let open = write(
            &s,
            "a",
            "reopen_issues",
            json!({"issues":[{"issueId":id,"listId":list}]}),
        )
        .unwrap_err();
        assert!(open.to_string().contains("Already open"));
        assert_eq!(view(&s), board);
    }

    #[test]
    fn prepending_to_a_hundred_members_writes_only_the_new_issue() {
        let (store, list, _) = queue();

        let created = write(
            &store,
            "a",
            "create_issues",
            json!({"issues":[{"title":"First","listId":list,"listPosition":0}]}),
        )
        .unwrap();

        assert!(take_issue_updates().is_empty());
        let first = created["issues"][0]["issueId"].as_str().unwrap();
        assert_eq!(
            stored_placement(&store, first),
            IssuePlacement::List {
                list_id: list,
                position: -1
            }
        );
        let board = view(&store);
        assert_eq!(board["issues"][0]["issueId"], first);
        assert_eq!(board["issues"][1]["issueId"], "i0");
        assert_eq!(board["issues"][100]["issueId"], "i99");
        assert_eq!(board["issues"][100]["listPosition"], 100);
    }

    #[test]
    fn appending_to_a_hundred_members_writes_only_the_new_issue() {
        let (store, list, _) = queue();

        let created = write(
            &store,
            "a",
            "create_issues",
            json!({"issues":[{"title":"Last","listId":list}]}),
        )
        .unwrap();

        assert!(take_issue_updates().is_empty());
        let last = created["issues"][0]["issueId"].as_str().unwrap();
        assert_eq!(
            stored_placement(&store, last),
            IssuePlacement::List {
                list_id: list,
                position: 100
            }
        );
        assert_eq!(view(&store)["issues"][100]["issueId"], last);
    }

    #[test]
    fn moving_a_member_to_either_end_updates_only_that_member() {
        let (store, list, _) = queue();

        write(
            &store,
            "a",
            "update_board",
            json!({"issues":[{"issueId":"i40","listPosition":0}]}),
        )
        .unwrap();

        assert_eq!(take_issue_updates(), ["i40"]);
        assert_eq!(
            stored_placement(&store, "i40"),
            IssuePlacement::List {
                list_id: list.clone(),
                position: -1
            }
        );
        assert_eq!(view(&store)["issues"][0]["issueId"], "i40");

        write(
            &store,
            "a",
            "update_board",
            json!({"issues":[{"issueId":"i40","listPosition":99}]}),
        )
        .unwrap();

        assert_eq!(take_issue_updates(), ["i40"]);
        assert_eq!(
            stored_placement(&store, "i40"),
            IssuePlacement::List {
                list_id: list,
                position: 100
            }
        );
        assert_eq!(view(&store)["issues"][99]["issueId"], "i40");
    }

    #[test]
    fn closing_leaves_a_gap_that_a_middle_insert_reuses_without_updates() {
        let (store, list, _) = queue();

        write(&store, "a", "close_issues", json!({"issueIds":["i40"]})).unwrap();

        assert_eq!(take_issue_updates(), ["i40"]);
        let board = view(&store);
        assert_eq!(board["issues"][40]["issueId"], "i41");
        assert_eq!(board["issues"][40]["listPosition"], 40);

        let created = write(
            &store,
            "a",
            "create_issues",
            json!({"issues":[{"title":"Replacement","listId":list,"listPosition":40}]}),
        )
        .unwrap();

        assert!(take_issue_updates().is_empty());
        let replacement = created["issues"][0]["issueId"].as_str().unwrap();
        assert_eq!(
            stored_placement(&store, replacement),
            IssuePlacement::List {
                list_id: list,
                position: 40
            }
        );
    }

    #[test]
    fn moving_to_another_list_updates_only_the_departing_member() {
        let (store, _, later) = queue();

        write(
            &store,
            "a",
            "update_board",
            json!({"issues":[{"issueId":"i40","listId":later}]}),
        )
        .unwrap();

        assert_eq!(take_issue_updates(), ["i40"]);
        assert_eq!(
            stored_placement(&store, "i40"),
            IssuePlacement::List {
                list_id: later,
                position: 0
            }
        );
        assert_eq!(view(&store)["issues"][40]["issueId"], "i41");
    }

    #[test]
    fn moving_to_a_cell_updates_only_the_departing_member() {
        let (store, _, _) = queue();

        write(
            &store,
            "a",
            "update_board",
            json!({"issues":[{"issueId":"i41","row":3,"column":0}]}),
        )
        .unwrap();

        assert_eq!(take_issue_updates(), ["i41"]);
        let board = view(&store);
        assert_eq!(board["issues"][0]["issueId"], "i41");
        assert_eq!(board["issues"][42]["issueId"], "i42");
        assert_eq!(board["issues"][42]["listPosition"], 41);
    }

    #[test]
    fn a_packed_insert_shifts_only_the_shorter_run() {
        let (store, list, _) = queue();

        write(
            &store,
            "a",
            "create_issues",
            json!({"issues":[{"title":"Priority","listId":list,"listPosition":2}]}),
        )
        .unwrap();

        assert_eq!(take_issue_updates(), ["i0", "i1"]);
        let board = view(&store);
        assert_eq!(board["issues"][1]["issueId"], "i1");
        assert_eq!(board["issues"][2]["title"], "Priority");
        assert_eq!(board["issues"][3]["issueId"], "i2");
    }

    #[test]
    fn exchanging_two_final_slots_does_not_shift_other_members() {
        let (store, _, _) = queue();

        write(
            &store,
            "a",
            "update_board",
            json!({"issues":[
                {"issueId":"i80","listPosition":10},
                {"issueId":"i10","listPosition":80}
            ]}),
        )
        .unwrap();

        assert_eq!(take_issue_updates(), ["i80", "i10"]);
        let board = view(&store);
        assert_eq!(board["issues"][10]["issueId"], "i80");
        assert_eq!(board["issues"][80]["issueId"], "i10");
    }

    #[test]
    fn concurrent_exchanges_in_the_same_list_preserve_both_results() {
        use std::{sync::Barrier, thread};

        let (store, _, _) = queue();
        let start = Barrier::new(2);
        let first = json!({"issues":[
            {"issueId":"i0","listPosition":99},
            {"issueId":"i99","listPosition":0}
        ]});
        let second = json!({"issues":[
            {"issueId":"i1","listPosition":98},
            {"issueId":"i98","listPosition":1}
        ]});

        thread::scope(|scope| {
            scope.spawn(|| {
                start.wait();
                write(&store, "a", "update_board", first).unwrap();
            });

            start.wait();
            write(&store, "a", "update_board", second).unwrap();
        });

        let board = view(&store);
        assert_eq!(board["issues"][0]["issueId"], "i99");
        assert_eq!(board["issues"][1]["issueId"], "i98");
        assert_eq!(board["issues"][98]["issueId"], "i1");
        assert_eq!(board["issues"][99]["issueId"], "i0");
    }

    #[test]
    fn a_failed_transaction_rolls_back_both_the_shift_and_the_insert_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rollback.redb");
        let store = TaskStore::redb(&path).unwrap();
        seed(&store);
        let lists = write(
            &store,
            "a",
            "create_lists",
            json!({"lists":[{"name":"Q","color":"blue","row":0,"column":0,"rowSpan":2}]}),
        )
        .unwrap();
        let list = &lists["lists"][0]["listId"];
        let created = write(
            &store,
            "a",
            "create_issues",
            json!({"issues":[
                {"title":"A","listId":list},{"title":"B","listId":list},{"title":"C","listId":list}
            ]}),
        )
        .unwrap();
        let first = created["issues"][0]["issueId"].as_str().unwrap();
        let before = stored_placement(&store, first);
        let board = view(&store);

        take_issue_updates();
        let insert = command(
            "create_issues",
            json!({"issues":[{"title":"Middle","listId":list,"listPosition":1}]}),
        );
        let failed = store.transaction(|t| {
            mutations::apply(t, "a", "a", insert)?;
            Err::<(), _>(TaskStoreError::InvalidRow("after insert"))
        });

        assert!(matches!(
            failed,
            Err(TaskStoreError::InvalidRow("after insert"))
        ));
        assert_eq!(take_issue_updates(), [first]);
        drop(store);

        let reopened = TaskStore::redb(&path).unwrap();
        assert_eq!(stored_placement(&reopened, first), before);
        assert_eq!(view(&reopened), board);
    }

    // Start each write measurement with consecutive positions in a pair of joined lists.
    fn queue() -> (TaskStore, String, String) {
        let store = TaskStore::memory().unwrap();
        seed(&store);
        let lists = write(
            &store,
            "a",
            "create_lists",
            json!({"lists":[
                {"name":"Queue","color":"blue","row":0,"column":0,"rowSpan":2},
                {"name":"Later","color":"gray","row":0,"column":1,"rowSpan":2,"joinLeft":true}
            ]}),
        )
        .unwrap();
        let queue = lists["lists"][0]["listId"].as_str().unwrap();
        let later = lists["lists"][1]["listId"].as_str().unwrap();

        let issues = (0..100)
            .map(|position| BoardIssue {
                issue_id: format!("i{position}"),
                workspace_id: "a".into(),
                title: format!("Issue {position}"),
                description: String::new(),
                task_id: None,
                bot_id: None,
                placement: IssuePlacement::List {
                    list_id: queue.into(),
                    position,
                },
            })
            .collect::<Vec<_>>();
        store.transaction(|t| insert_issues(t, &issues)).unwrap();

        take_issue_updates();
        (store, queue.into(), later.into())
    }

    fn stored_placement(store: &TaskStore, id: &str) -> IssuePlacement {
        store.read(|t| t.issue(id)).unwrap().unwrap().placement
    }

    #[test]
    fn final_slots_are_independent_of_edit_order_and_survive_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("queue.redb");
        let s = TaskStore::redb(&path).unwrap();
        seed(&s);

        let lists = write(
            &s,
            "a",
            "create_lists",
            json!({"lists":[
              {"name":"Queue","color":"blue","row":-1,"column":-1,"rowSpan":2,"position":-3},
              {"name":"Later","color":"gray","row":1,"column":-1,"rowSpan":3}
            ]}),
        )
        .unwrap();
        let id = &lists["lists"][0]["listId"];
        let later = &lists["lists"][1]["listId"];
        assert_eq!(
            lists["lists"][0]["path"],
            format!("/workspaces/a/board?list={}", id.as_str().unwrap())
        );
        assert_eq!(view(&s)["lists"][1]["position"], -2);

        let result = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[
              {"title":"A","listId":id},{"title":"B","listId":id},{"title":"C","listId":id},
              {"title":"D","listId":id},{"title":"E","listId":id}
            ]}),
        )
        .unwrap();
        let ids = &result["issues"];
        let b = &ids[1]["issueId"];
        let d = &ids[3]["issueId"];

        write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":d,"listPosition":0},{"issueId":b,"listPosition":3}]}),
        )
        .unwrap();
        let board = view(&s);
        let titles = board["issues"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["title"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(titles, ["D", "A", "C", "B", "E"]);

        write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":b,"listPosition":1},{"issueId":d,"listPosition":3}]}),
        )
        .unwrap();
        write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":b,"listPosition":3},{"issueId":d,"listPosition":0}]}),
        )
        .unwrap();
        assert_eq!(view(&s), board);

        assert!(
            write(
                &s,
                "a",
                "update_board",
                json!({"issues":[{"issueId":b,"listPosition":2},{"issueId":d,"listPosition":2}]})
            )
            .is_err()
        );
        assert!(
            write(
                &s,
                "a",
                "update_board",
                json!({"issues":[{"issueId":b,"listPosition":5}]})
            )
            .is_err()
        );
        assert!(write(&s, "a", "delete_lists", json!({"listIds":[later,id]})).is_err());
        assert_eq!(view(&s), board);

        write(
            &s,
            "a",
            "close_issues",
            json!({"issueIds":[d,ids[4]["issueId"]]}),
        )
        .unwrap();
        assert_eq!(view(&s)["issues"][2]["listPosition"], 2);

        assert!(write(&s, "a", "reopen_issues", json!({"issues":[{"issueId":d}]})).is_err());
        write(
            &s,
            "a",
            "reopen_issues",
            json!({"issues":[{"issueId":d,"listId":id,"listPosition":1}]}),
        )
        .unwrap();

        let moved = write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":b,"listId":later},{"issueId":d,"listId":id,"title":"D2"}]}),
        )
        .unwrap();
        assert_eq!(moved["issues"][1]["issueId"], *d);
        let board = view(&s);
        assert_eq!(board["issues"][1]["title"], "D2");
        assert_eq!(board["issues"][1]["listPosition"], 1);
        assert_eq!(board["issues"][3]["listId"], *later);
        assert_eq!(board["issues"][3]["listPosition"], 0);

        drop(s);
        let s = TaskStore::redb(&path).unwrap();
        assert_eq!(view(&s), board);

        write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":b,"row":-1,"column":1}]}),
        )
        .unwrap();
        write(&s, "a", "delete_lists", json!({"listIds":[later]})).unwrap();
        assert_eq!(view(&s)["issues"][0]["issueId"], *b);
        assert_eq!(view(&s)["issues"][0]["listPosition"], Value::Null);
        assert_eq!(view(&s)["lists"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn departures_leave_room_for_reserved_slots_then_arrivals_append_in_request_order() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let call = |name, args| write(&s, "a", name, args);

        let lists = call(
            "create_lists",
            json!({"lists":[
                {"name":"First","color":"gray","row":-1,"column":2,"rowSpan":2,"position":-4},
                {"name":"Second","color":"blue","row":1,"column":2,"rowSpan":2,"position":-4}
            ]}),
        )
        .unwrap();
        let first = &lists["lists"][0]["listId"];
        let second = &lists["lists"][1]["listId"];
        let sorted = view(&s);
        assert!(sorted["lists"][0]["listId"].as_str() < sorted["lists"][1]["listId"].as_str());

        assert!(
            call(
                "create_issues",
                json!({"issues":[{"title":"Overlap","row":0,"column":2}]})
            )
            .is_err()
        );

        let created = call(
            "create_issues",
            json!({"issues": [
                {"title": "A", "listId": first},
                {"title": "B", "listId": first},
                {"title": "C", "listId": first},
                {"title": "X", "row": 0, "column": 3},
                {"title": "Z", "listId": second},
                {"title": "Y", "listId": second}
            ]}),
        )
        .unwrap();
        let items = &created["issues"];
        let x = &items[3]["issueId"];

        let before = view(&s);
        assert!(
            call(
                "update_board",
                json!({"issues":[{"issueId":x,"listPosition":0}]})
            )
            .is_err()
        );
        assert!(
            call(
                "update_board",
                json!({"lists":[{"listId":"missing","name":"Gone"}]})
            )
            .is_err()
        );
        assert_eq!(view(&s), before);

        call(
            "update_board",
            json!({
                "issues":[
                    {"issueId":items[4]["issueId"],"listId":first},
                    {"issueId":items[1]["issueId"],"row":0,"column":4},
                    {"issueId":x,"listId":first,"listPosition":1},
                    {"issueId":items[0]["issueId"],"title":"A1"},
                    {"issueId":items[5]["issueId"],"listId":first}
                ],
                "lists":[{"listId":first,"color":"amber","position":9223372036854775807_i64}]
            }),
        )
        .unwrap();
        let board = view(&s);
        let titles = board["issues"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["title"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(titles, ["B", "A1", "X", "C", "Z", "Y"]);
        assert_eq!(board["lists"][1]["color"], "amber");

        assert!(
            call(
                "create_lists",
                json!({"lists":[{"name":"Third","row":4,"column":2,"rowSpan":2,"color":"gray"}]})
            )
            .is_err()
        );
        assert_eq!(view(&s), board);
    }

    #[test]
    fn lists_use_one_column_including_the_last_signed_column() {
        let s = TaskStore::memory().unwrap();
        seed(&s);

        let lists = write(
            &s,
            "a",
            "create_lists",
            json!({"lists":[
                {"name":"Left","color":"blue","row":0,"column":2147483646,"rowSpan":2},
                {"name":"Right","color":"gray","row":1,"column":2147483647,"rowSpan":2}
            ]}),
        )
        .unwrap();
        let id = &lists["lists"][1]["listId"];

        let before = view(&s);
        let error = write(
            &s,
            "a",
            "update_board",
            json!({"lists":[
                {"listId":id,"row":1,"column":2147483646}
            ]}),
        )
        .unwrap_err();
        assert!(error.to_string().contains("(1, 2147483646)"), "{error}");
        assert_eq!(view(&s), before);

        let overflow = write(
            &s,
            "a",
            "update_board",
            json!({"lists":[{"listId":id,"name":"Changed","rowSpan":2147483648_i64}]}),
        )
        .unwrap_err();
        assert!(overflow.to_string().contains("rowSpan"));
        assert_eq!(view(&s), before);
    }

    #[test]
    fn a_join_preference_follows_the_list_across_swaps_and_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        let s = TaskStore::redb(&path).unwrap();
        seed(&s);

        let created = write(
            &s,
            "a",
            "create_lists",
            json!({"lists":[
                {"name":"A","color":"gray","row":0,"column":0,"rowSpan":2},
                {"name":"B","color":"blue","row":0,"column":1,"rowSpan":2,"joinLeft":true}
            ]}),
        )
        .unwrap();
        let left = &created["lists"][0]["listId"];
        let right = &created["lists"][1]["listId"];
        assert_eq!(created["lists"][0]["joinLeft"], false);
        assert_eq!(created["lists"][1]["joinLeft"], true);

        let swapped = write(
            &s,
            "a",
            "update_board",
            json!({"lists":[
                {"listId":left,"row":0,"column":1,"rowSpan":3},
                {"listId":right,"row":0,"column":0}
            ]}),
        )
        .unwrap();
        assert_eq!(swapped["lists"][0]["listId"], *left);
        assert_eq!(swapped["lists"][0]["column"], 1);
        assert_eq!(swapped["lists"][0]["joinLeft"], false);
        assert_eq!(swapped["lists"][1]["listId"], *right);
        assert_eq!(swapped["lists"][1]["column"], 0);
        assert_eq!(swapped["lists"][1]["joinLeft"], true);
        assert_eq!(view(&s)["lists"], swapped["lists"]);
        drop(s);

        let s = TaskStore::redb(&path).unwrap();
        assert_eq!(view(&s)["lists"], swapped["lists"]);
        let detached = write(
            &s,
            "a",
            "update_board",
            json!({"lists":[
                {"listId":right,"joinLeft":false}
            ]}),
        )
        .unwrap();
        assert_eq!(detached["lists"][0]["listId"], *right);
        assert_eq!(detached["lists"][0]["joinLeft"], false);
        drop(s);

        let reopened = TaskStore::redb(&path).unwrap();
        let saved = view(&reopened);
        assert_eq!(saved["lists"][0], swapped["lists"][0]);
        assert_eq!(saved["lists"][1], detached["lists"][0]);
    }

    #[test]
    fn board_edits_check_the_final_cells_before_writing_any_category() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let call = |name, args| write(&s, "a", name, args);

        assert!(
            call(
                "create_lists",
                json!({"lists": [{
                    "name": "Outside", "color": "blue", "row": 2147483647, "column": 0, "rowSpan": 2
                }]})
            )
            .is_err()
        );
        assert!(
            call(
                "create_lists",
                json!({"lists": [{
                    "name": "Outside", "color": "blue", "row": 0, "column": 0,
                    "rowSpan": 9223372036854775807_i64
                }]})
            )
            .is_err()
        );

        let lists = call(
            "create_lists",
            json!({"lists":[{"name":"Ship","row":0,"column":0,"rowSpan":2,"color":"blue"}]}),
        )
        .unwrap();
        let l = &lists["lists"][0]["listId"];
        assert!(
            call(
                "create_lists",
                json!({"lists":[{"name":"Overlap","row":1,"column":0,"rowSpan":2,"color":"blue"}]})
            )
            .is_err()
        );

        let boxes = call(
            "create_boxes",
            json!({"boxes":[{"name":"Start","color":"gray"}]}),
        )
        .unwrap();
        let p = &boxes["boxes"][0]["boxId"];
        let labels = call(
            "create_labels",
            json!({"labels":[{"name":"Ready","color":"gray"}]}),
        )
        .unwrap();
        let label = &labels["labels"][0]["labelId"];

        let created = call(
            "create_issues",
            json!({"issues": [
                {"title": "Build", "row": 0, "column": 2, "boxId": p},
                {"title": "Third", "row": 1, "column": 2},
                {"title": "Inside", "listId": l}
            ]}),
        )
        .unwrap();
        let a = &created["issues"][0]["issueId"];
        let b = &created["issues"][1]["issueId"];
        let c = &created["issues"][2]["issueId"];

        let before = view(&s);
        let mut change = json!({
          "lists":[{"listId":l,"row":0,"column":2,"rowSpan":3,"joinLeft":true}],
          "issues":[{"issueId":a,"row":0,"column":0,"labelIds":[label],"title":"Built"}],
          "labels":[{"labelId":label,"name":"Done"}],
          "boxes":[{"boxId":p,"position":-1}],
          "setEdges":[{"sourceNodeId":a,"targetNodeId":c}]
        });
        let error = call("update_board", change.clone()).unwrap_err();
        assert!(error.to_string().contains("(1, 2)"), "{error}");
        assert_eq!(view(&s), before);

        change["issues"]
            .as_array_mut()
            .unwrap()
            .push(json!({"issueId":b,"listId":l,"listPosition":0}));
        let failed = s.transaction(|t| {
            mutations::apply(t, "a", "a", command("update_board", change.clone()))?;
            Err::<(), _>(TaskStoreError::InvalidRow("forced"))
        });
        assert!(matches!(failed, Err(TaskStoreError::InvalidRow("forced"))));
        assert_eq!(view(&s), before);

        let result = call("update_board", change).unwrap();
        assert_eq!(result["setEdges"], 1);
        let board = view(&s);
        assert_eq!(board["issues"][0]["boxId"], *p);
        assert_eq!(board["issues"][1]["issueId"], *b);
        assert_eq!(board["issues"][2]["listPosition"], 1);
        assert_eq!(board["lists"][0]["column"], 2);
        assert_eq!(board["lists"][0]["joinLeft"], true);
        assert_eq!(board["labels"][0]["name"], "Done");
        assert_eq!(board["boxes"][0]["position"], -1);

        assert!(call("update_board", json!({"issues":[{"issueId":b,"boxId":p}]})).is_err());
        assert!(
            call(
                "update_board",
                json!({
                    "setEdges": [{"sourceNodeId": a, "targetNodeId": c}],
                    "removeEdges": [{"sourceNodeId": a, "targetNodeId": c}]
                })
            )
            .is_err()
        );
        assert!(write(&s, "b", "delete_lists", json!({"listIds":[l]})).is_err());
        assert!(
            write(
                &s,
                "b",
                "create_issues",
                json!({"issues":[{"title":"Wrong","listId":l}]})
            )
            .is_err()
        );
        assert_eq!(view(&s), board);

        call(
            "update_board",
            json!({
                "issues": [
                    {"issueId": a, "listId": l},
                    {"issueId": b, "row": 0, "column": 0, "boxId": p}
                ],
                "removeEdges": [{"sourceNodeId": a, "targetNodeId": c}]
            }),
        )
        .unwrap();
        let after = view(&s);
        assert_eq!(after["issues"][0]["boxId"], *p);
        assert_eq!(after["issues"][2]["boxId"], Value::Null);
        assert_eq!(after["issues"][2]["listPosition"], 1);
        assert_eq!(after["edges"], json!([]));
    }

    #[test]
    fn final_cells_and_membership_commit_together() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let created = write(
            &s,
            "a",
            "create_boxes",
            json!({"boxes":[
                {"name":"Build","color":"blue"},{"name":"Review","color":"amber"}
            ]}),
        )
        .unwrap();
        let first = &created["boxes"][0]["boxId"];
        let second = &created["boxes"][1]["boxId"];
        assert_eq!(created["boxes"][1]["position"], 1);
        assert_eq!(
            created["boxes"][1]["path"],
            format!("/workspaces/a/board?box={}", second.as_str().unwrap())
        );

        let labels = write(
            &s,
            "a",
            "create_labels",
            json!({"labels":[{"name":"Test","color":"gray"}]}),
        )
        .unwrap();
        let label = &labels["labels"][0]["labelId"];
        let created = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[
                {"title":"Map","row":0,"column":1,"boxId":first,"description":"Before","labelIds":[label]},
                {"title":"Phone","row":1,"column":1,"boxId":first},
                {"title":"Other","row":-1,"column":0,"boxId":null}
            ]}),
        ).unwrap();
        let a = &created["issues"][0]["issueId"];
        let b = &created["issues"][1]["issueId"];
        let c = &created["issues"][2]["issueId"];

        let detail = || {
            s.read(|t| {
                read(
                    t,
                    "a",
                    Some(&[a.as_str().unwrap().into(), b.as_str().unwrap().into()]),
                    true,
                )
            })
            .unwrap()
            .payload
        };

        let before = detail();
        assert_eq!(before["issues"][1]["boxId"], *first);
        let duplicate = write(
            &s,
            "a",
            "update_board",
            json!({"issues":[
                {"issueId":a,"row":1,"column":1,"boxId":second,"description":"After","labelIds":[]},
                {"issueId":b,"row":1,"column":1,"boxId":null}
            ]}),
        )
        .unwrap_err();
        assert!(duplicate.to_string().contains("Item 2"));
        assert_eq!(detail(), before);
        assert!(
            write(
                &s,
                "a",
                "update_board",
                json!({"issues":[{"issueId":a,"row":-1,"column":0,"boxId":null}]})
            )
            .is_err()
        );
        assert_eq!(detail(), before);

        write(
            &s,
            "a",
            "update_board",
            json!({"issues":[
                {"issueId":a,"row":1,"column":1,"boxId":second,"description":"After","labelIds":[]},
                {"issueId":b,"row":0,"column":1}
            ]}),
        )
        .unwrap();
        let after = detail();
        assert_eq!(after["issues"][0]["boxId"], *second);
        assert_eq!(after["issues"][0]["row"], 1);
        assert_eq!(after["issues"][0]["description"], "After");
        assert_eq!(after["issues"][0]["labelIds"], json!([]));
        assert_eq!(after["issues"][1]["boxId"], *first);
        assert_eq!(after["issues"][1]["row"], 0);

        write(&s, "a", "close_issues", json!({"issueIds":[a]})).unwrap();
        assert!(
            write(
                &s,
                "a",
                "update_board",
                json!({"issues":[{"issueId":a,"boxId":first}]})
            )
            .is_err()
        );
        assert!(s.read(|t| closed(t, "a", None)).unwrap()["issues"][0]["boxId"].is_null());

        write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":b,"row":1,"column":1}]}),
        )
        .unwrap();
        let conflict = write(
            &s,
            "a",
            "update_board",
            json!({"issues":[
                {"issueId":a,"description":"Edited"},{"issueId":c,"row":1,"column":1}
            ]}),
        )
        .unwrap_err();
        assert!(conflict.to_string().contains("Item 2"));

        assert!(write(&s, "a", "reopen_issues", json!({"issues":[{"issueId":a}]})).is_err());
        write(
            &s,
            "a",
            "reopen_issues",
            json!({"issues":[{"issueId":a,"row":0,"column":1,"boxId":first}]}),
        )
        .unwrap();
        assert_eq!(detail()["issues"][0]["boxId"], *first);

        write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":a,"boxId":null}]}),
        )
        .unwrap();
        let cleared = detail();
        assert!(cleared["issues"][0]["boxId"].is_null());
        assert_eq!(cleared["issues"][1]["boxId"], *first);
    }

    #[test]
    fn box_edits_and_owner_cleanup_survive_reopening_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("boxes.redb");
        let s = TaskStore::redb(&path).unwrap();
        seed(&s);
        let created = write(
            &s,
            "a",
            "create_boxes",
            json!({"boxes":[
                {"name":"Build","color":"blue"}
            ]}),
        )
        .unwrap();
        let id = &created["boxes"][0]["boxId"];
        write(
            &s,
            "b",
            "create_boxes",
            json!({"boxes":[
                {"name":"Private","color":"gray"}
            ]}),
        )
        .unwrap();
        write(
            &s,
            "a",
            "update_board",
            json!({"boxes":[
                {"boxId":id,"name":"Review","position":-1}
            ]}),
        )
        .unwrap();
        let args =
            json!({"lists":[{"name":"Review","color":"blue","row":0,"column":0,"rowSpan":2}]});
        write(&s, "a", "create_lists", args.clone()).unwrap();
        write(&s, "b", "create_lists", args).unwrap();

        s.transaction(|t| {
            let ids = t.node_ids("b")?;
            t.remove_board_boxes(&ids)?;
            t.remove_board_lists(&ids)?;
            t.remove_nodes(&ids)
        })
        .unwrap();
        drop(s);

        let s = TaskStore::redb(&path).unwrap();
        let board = view(&s);
        assert_eq!(board["boxes"][0]["boxId"], *id);
        assert_eq!(board["boxes"][0]["position"], -1);
        assert_eq!(board["boxes"][0]["name"], "Review");
        assert_eq!(board["boxes"][0]["color"], "blue");
        assert!(s.read(|t| t.board_boxes("b")).unwrap().is_empty());
        assert!(s.read(|t| t.board_lists("b")).unwrap().is_empty());
        assert_eq!(board["lists"][0]["name"], "Review");
    }

    #[test]
    fn deleting_boxes_clears_members_and_closing_already_cleared_the_box() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("boxes.redb");
        let s = TaskStore::redb(&path).unwrap();
        seed(&s);
        let other = write(
            &s,
            "b",
            "create_boxes",
            json!({"boxes":[{"name":"Private","color":"red"}]}),
        )
        .unwrap();
        let foreign = &other["boxes"][0]["boxId"];
        let created = write(
            &s,
            "a",
            "create_boxes",
            json!({"boxes":[{"name":"QA","color":"pink"}]}),
        )
        .unwrap();
        let id = &created["boxes"][0]["boxId"];

        let invalid = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[{"title":"No","row":0,"column":0,"boxId":foreign}]}),
        )
        .unwrap_err();
        let unknown = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[{"title":"No","row":0,"column":0,"boxId":"missing"}]}),
        )
        .unwrap_err();
        assert_eq!(invalid.to_string(), unknown.to_string());
        assert_eq!(view(&s)["issues"], json!([]));

        let created = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[
                {"title":"First","row":0,"column":0,"boxId":id,"taskId":"worker"},
                {"title":"Second","row":0,"column":1,"boxId":id}
            ]}),
        )
        .unwrap();
        let a = created["issues"][0]["issueId"].as_str().unwrap();
        let b = created["issues"][1]["issueId"].as_str().unwrap();
        write(
            &s,
            "a",
            "update_board",
            json!({"setEdges":[{"sourceNodeId":a,"targetNodeId":b}]}),
        )
        .unwrap();

        write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":b,"boxId":null}]}),
        )
        .unwrap();
        assert_eq!(
            s.read(|t| t.issue(a)).unwrap().unwrap().placement.box_id(),
            id.as_str()
        );
        write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":b,"boxId":id}]}),
        )
        .unwrap();
        write(&s, "a", "close_issues", json!({"issueIds":[b]})).unwrap();
        drop(s);

        let s = TaskStore::redb(&path).unwrap();
        let before = view(&s);
        assert!(write(&s, "a", "delete_boxes", json!({"boxIds":[id,foreign]})).is_err());
        assert!(
            write(
                &s,
                "a",
                "update_board",
                json!({"boxes":[{"boxId":id,"position":2},{"boxId":foreign,"name":"fail"}]})
            )
            .is_err()
        );
        assert!(
            write(
                &s,
                "a",
                "update_board",
                json!({"issues":[{"issueId":a,"boxId":null},{"issueId":b,"boxId":foreign}]})
            )
            .is_err()
        );
        assert_eq!(view(&s), before);

        let deletion = command("delete_boxes", json!({"boxIds":[id]}));
        let rolled_back = s.transaction(|t| {
            mutations::apply(t, "a", "a", deletion)?;
            Err::<(), _>(TaskStoreError::InvalidRow("injected_transaction_failure"))
        });
        assert!(rolled_back.is_err());
        assert_eq!(view(&s), before);
        assert_eq!(
            s.read(|t| t.issue(b)).unwrap().unwrap().placement.box_id(),
            None
        );

        write(&s, "a", "delete_boxes", json!({"boxIds":[id]})).unwrap();
        assert_eq!(view(&s)["boxes"], json!([]));
        assert!(
            s.read(|t| t.issue(a))
                .unwrap()
                .unwrap()
                .placement
                .box_id()
                .is_none()
        );
        assert!(
            s.read(|t| t.issue(b))
                .unwrap()
                .unwrap()
                .placement
                .box_id()
                .is_none()
        );

        write(
            &s,
            "a",
            "reopen_issues",
            json!({"issues":[{"issueId":b,"row":0,"column":1}]}),
        )
        .unwrap();
        let board = view(&s);
        assert_eq!(board["edges"][0]["sourceNodeId"], a);
        assert_eq!(
            s.read(|t| t.issue(a)).unwrap().unwrap().task_id.as_deref(),
            Some("worker")
        );
        assert_eq!(s.read(|t| t.board_boxes("b")).unwrap().len(), 1);

        s.transaction(|t| t.set_node_box(a, foreign.as_str()))
            .unwrap();
        let detail = s
            .read(|t| read(t, "a", Some(&[a.into()]), false))
            .unwrap()
            .payload;
        assert_eq!(detail["issues"][0]["boxId"], Value::Null);
        assert_eq!(detail["boxes"], json!([]));

        write(
            &s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":a,"title":"Retitled"}]}),
        )
        .unwrap();
        assert_eq!(
            s.read(|t| t.issue(a)).unwrap().unwrap().placement.box_id(),
            foreign.as_str()
        );
        assert!(
            write(
                &s,
                "a",
                "create_boxes",
                json!({"boxes":[{"name":"X","color":"red","parentBoxId":foreign}]})
            )
            .is_err()
        );
        assert!(write(&s,"a","create_lists",json!({"lists":[{"name":"X","row":0,"column":5,"rowSpan":2,"color":"red","parentBoxId":foreign}]})).is_err());
    }

    #[test]
    fn closed_page_has_a_stable_scoped_cursor_even_for_a_single_batch() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let batch = (0..23)
            .map(|i| json!({"title":"x","row":i,"column":0}))
            .collect::<Vec<_>>();
        let created = write(&s, "a", "create_issues", json!({"issues":batch})).unwrap();
        let ids = created["issues"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| &v["issueId"])
            .collect::<Vec<_>>();
        write(&s, "a", "close_issues", json!({"issueIds":ids})).unwrap();

        let page = s.read(|t| closed(t, "a", None)).unwrap();
        let cursor = page["nextCursor"].as_str().unwrap();
        assert!(s.read(|t| closed(t, "b", Some(cursor))).is_err());
        assert!(s.read(|t| closed(t, "a", Some("a:1:no"))).is_err());

        let end = s.read(|t| closed(t, "a", Some(cursor))).unwrap();
        assert!(end["nextCursor"].is_null());
        let all = page["issues"]
            .as_array()
            .unwrap()
            .iter()
            .chain(end["issues"].as_array().unwrap())
            .map(|v| v["issueId"].as_str().unwrap())
            .collect::<HashSet<_>>();
        assert_eq!(all.len(), 23);
    }

    #[test]
    fn every_label_view_follows_section_order_then_uncategorized_labels() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sections.redb");

        for s in [
            TaskStore::memory().unwrap(),
            TaskStore::redb(&path).unwrap(),
        ] {
            seed(&s);
            let submit = |name, args| write(&s, "a", name, args).unwrap();
            let labels = submit(
                "create_labels",
                json!({"labels":[
                    {"name":"앱 검수","color":"blue"},
                    {"name":"버그","color":"red"},
                    {"name":"구현 중","color":"amber"},
                    {"name":"병합","color":"green"}
                ]}),
            );
            let label = |i: usize| labels["labels"][i]["labelId"].as_str().unwrap();
            let (review, bug, building, merge) = (label(0), label(1), label(2), label(3));

            let board = view(&s);
            assert_eq!(label_ids(&board["labels"]), [review, bug, building, merge]);
            assert!(board["labels"][0]["sectionId"].is_null());
            assert_eq!(board["labelSections"], json!([]));

            let sections = submit(
                "create_label_sections",
                json!({"labelSections":[
                    {"name":"진행 상태"},{"name":"위임 범위"},{"name":"비어 있음"}
                ]}),
            );
            let section = |i: usize| &sections["labelSections"][i]["sectionId"];

            submit(
                "update_board",
                json!({"labels":[
                    {"labelId":building,"sectionId":section(0)},
                    {"labelId":merge,"sectionId":section(1)},
                    {"labelId":review,"sectionId":section(1)}
                ]}),
            );

            let created = submit(
                "create_issues",
                json!({"issues":[
                    {"title":"Open","row":0,"column":0,"labelIds":[bug,merge,review,building]},
                    {"title":"Closed","row":0,"column":1,"labelIds":[bug,review,building]}
                ]}),
            );
            let open = created["issues"][0]["issueId"].as_str().unwrap();
            let shut = &created["issues"][1]["issueId"];
            submit("close_issues", json!({"issueIds":[shut]}));

            let detail = || {
                s.read(|t| read(t, "a", Some(&[open.into()]), true))
                    .unwrap()
                    .payload
            };
            let closed_labels =
                || s.read(|t| closed(t, "a", None)).unwrap()["issues"][0]["labels"].clone();

            let board = view(&s);
            let order = [building, merge, review, bug];
            assert_eq!(board["labelSections"], sections["labelSections"]);
            assert_eq!(label_ids(&board["labels"]), order);
            assert_eq!(board["labels"][2]["sectionId"], *section(1));
            assert_eq!(label_ids(&board["issues"][0]["labelIds"]), order);
            assert_eq!(label_ids(&detail()["labels"]), order);
            assert_eq!(label_ids(&detail()["issues"][0]["labelIds"]), order);
            assert_eq!(label_ids(&closed_labels()), [building, review, bug]);

            submit(
                "update_board",
                json!({"labelSections":[
                    {"sectionId":section(0),"position":1},
                    {"sectionId":section(1),"position":0}
                ]}),
            );

            let order = [merge, review, building, bug];
            assert_eq!(label_ids(&view(&s)["issues"][0]["labelIds"]), order);
            assert_eq!(label_ids(&detail()["issues"][0]["labelIds"]), order);
            assert_eq!(label_ids(&closed_labels()), [review, building, bug]);
        }
    }

    #[test]
    fn label_sections_and_assignments_survive_reopening_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sections.redb");
        let s = TaskStore::redb(&path).unwrap();
        seed(&s);
        let scope = new_sections(&s, "a", &["Scope"]).remove(0);
        write(
            &s,
            "a",
            "create_labels",
            json!({"labels":[
                {"name":"A","color":"blue","sectionId":scope},{"name":"B","color":"red"}
            ]}),
        )
        .unwrap();
        let stored = view(&s);
        drop(s);

        let reopened = TaskStore::redb(&path).unwrap();
        assert_eq!(view(&reopened), stored);
        assert_eq!(stored["labelSections"][0]["name"], "Scope");
        assert_eq!(stored["labels"][0]["sectionId"], scope.as_str());
    }

    #[test]
    fn labels_pointing_at_a_missing_or_foreign_section_read_as_uncategorized() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let scope = new_sections(&s, "a", &["Scope"]).remove(0);
        let private = new_sections(&s, "b", &["Private"]).remove(0);
        write(
            &s,
            "a",
            "create_labels",
            json!({"labels":[
                {"name":"Kept","color":"blue","sectionId":scope},
                {"name":"Foreign","color":"blue","sectionId":scope},
                {"name":"Missing","color":"blue","sectionId":scope},
                {"name":"Plain","color":"blue"}
            ]}),
        )
        .unwrap();

        s.transaction(|t| {
            for mut row in t.board_labels("a")? {
                row.section_id = match row.name.as_str() {
                    "Foreign" => Some(private.clone()),
                    "Missing" => Some("gone".into()),
                    _ => continue,
                };
                t.update_label(&row)?;
            }
            Ok(())
        })
        .unwrap();

        let board = view(&s);
        assert_eq!(
            label_placements(&board["labels"]),
            [
                ("Kept", Some(scope.as_str()), 0),
                ("Plain", None, 0),
                ("Foreign", None, 1024),
                ("Missing", None, 2048),
            ]
        );
        assert!(!board.to_string().contains("Private"));
    }

    #[test]
    fn moving_a_label_appends_it_to_its_new_list_unless_a_position_is_given() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let sections = new_sections(&s, "a", &["Scope", "State"]);
        let (scope, state) = (sections[0].as_str(), sections[1].as_str());
        let labels = write(
            &s,
            "a",
            "create_labels",
            json!({"labels":[
                {"name":"A","color":"blue","sectionId":scope},
                {"name":"B","color":"blue","sectionId":scope},
                {"name":"C","color":"blue"},
                {"name":"D","color":"blue"},
                {"name":"E","color":"blue","sectionId":state}
            ]}),
        )
        .unwrap();
        let label = |i: usize| &labels["labels"][i]["labelId"];

        let edited = write(
            &s,
            "a",
            "update_board",
            json!({"labels":[
                {"labelId":label(0),"name":"A2"},
                {"labelId":label(1),"sectionId":scope},
                {"labelId":label(2),"sectionId":scope},
                {"labelId":label(3),"sectionId":state,"position":-5},
                {"labelId":label(4),"sectionId":null}
            ]}),
        )
        .unwrap();

        let after = [
            ("A2", Some(scope), 0),
            ("B", Some(scope), 1024),
            ("C", Some(scope), 2048),
            ("D", Some(state), -5),
            ("E", None, 2048),
        ];
        assert_eq!(label_placements(&edited["labels"]), after);
        let board = view(&s);
        assert_eq!(label_placements(&board["labels"]), after);
    }

    #[test]
    fn label_section_names_are_unique_per_workspace_after_the_whole_call() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let sections = new_sections(&s, "a", &["Scope", "State"]);
        let (scope, state) = (&sections[0], &sections[1]);
        new_sections(&s, "b", &["Scope"]);
        let before = view(&s);

        for (tool, args, item) in [
            (
                "create_label_sections",
                json!({"labelSections":[{"name":"Scope"}]}),
                "Item 1",
            ),
            (
                "create_label_sections",
                json!({"labelSections":[{"name":"New"},{"name":"New"}]}),
                "Item 2",
            ),
            (
                "update_board",
                json!({"labelSections":[{"sectionId":state,"name":"Scope"}]}),
                "labelSections Item 1",
            ),
        ] {
            let error = write(&s, "a", tool, args).unwrap_err();
            assert_eq!(
                error.to_string(),
                format!("{item}: Another label section already has this name."),
                "{tool}"
            );
            assert_eq!(view(&s), before);
        }

        write(
            &s,
            "a",
            "update_board",
            json!({"labelSections":[
                {"sectionId":scope,"name":"State"},{"sectionId":state,"name":"Scope"}
            ]}),
        )
        .unwrap();
        let board = view(&s);
        assert_eq!(board["labelSections"][0]["name"], "State");
        assert_eq!(board["labelSections"][1]["name"], "Scope");
    }

    #[test]
    fn label_writes_reject_a_section_in_another_workspace() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let scope = new_sections(&s, "a", &["Scope"]).remove(0);
        let foreign = new_sections(&s, "b", &["Scope"]).remove(0);
        let labels = write(
            &s,
            "a",
            "create_labels",
            json!({"labels":[
                {"name":"A","color":"blue","sectionId":scope},{"name":"B","color":"blue"}
            ]}),
        )
        .unwrap();
        let label = |i: usize| &labels["labels"][i]["labelId"];
        let before = view(&s);

        for (tool, args, expected) in [
            (
                "create_labels",
                json!({"labels":[
                    {"name":"F","color":"red"},{"name":"G","color":"red","sectionId":"missing"}
                ]}),
                "Item 2: Unknown section.",
            ),
            (
                "create_labels",
                json!({"labels":[
                    {"name":"F","color":"red"},{"name":"G","color":"red","sectionId":foreign}
                ]}),
                "Item 2: Unknown section.",
            ),
            (
                "update_board",
                json!({"labels":[
                    {"labelId":label(0),"sectionId":null},{"labelId":label(1),"sectionId":foreign}
                ]}),
                "labels Item 2: Unknown section.",
            ),
            (
                "update_board",
                json!({"labelSections":[
                    {"sectionId":scope,"name":"X"},{"sectionId":foreign,"name":"Y"}
                ]}),
                "labelSections Item 2: Unknown section.",
            ),
            (
                "delete_label_sections",
                json!({"sectionIds":[scope, foreign]}),
                "Item 2: Unknown section.",
            ),
        ] {
            let error = write(&s, "a", tool, args).unwrap_err();
            assert_eq!(error.to_string(), expected, "{tool}");
            assert_eq!(view(&s), before);
        }
    }

    #[test]
    fn omitted_positions_append_to_the_end_of_each_list() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let submit = |name, args| write(&s, "a", name, args).unwrap();

        let sections = submit(
            "create_label_sections",
            json!({"labelSections":[{"name":"Scope","position":5},{"name":"State"}]}),
        );
        assert_eq!(sections["labelSections"][1]["position"], 1029);
        let scope = sections["labelSections"][0]["sectionId"].as_str().unwrap();
        let state = sections["labelSections"][1]["sectionId"].as_str().unwrap();

        let labels = submit(
            "create_labels",
            json!({"labels":[
                {"name":"A","color":"blue","sectionId":scope},
                {"name":"B","color":"blue","sectionId":scope},
                {"name":"C","color":"blue"},
                {"name":"D","color":"blue","sectionId":null},
                {"name":"E","color":"blue","sectionId":state,"position":-3}
            ]}),
        );
        assert_eq!(
            label_placements(&labels["labels"]),
            [
                ("A", Some(scope), 0),
                ("B", Some(scope), 1024),
                ("C", None, 0),
                ("D", None, 1024),
                ("E", Some(state), -3),
            ]
        );

        let later = submit(
            "create_labels",
            json!({"labels":[{"name":"F","color":"blue","sectionId":scope}]}),
        );
        assert_eq!(
            label_placements(&later["labels"]),
            [("F", Some(scope), 2048)]
        );

        let later = submit(
            "create_label_sections",
            json!({"labelSections":[{"name":"Later"}]}),
        );
        assert_eq!(later["labelSections"][0]["position"], 2053);
    }

    #[test]
    fn an_append_with_no_position_left_rejects_the_whole_call() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let scope = new_sections(&s, "a", &["Scope"]).remove(0);
        let labels = write(
            &s,
            "a",
            "create_labels",
            json!({"labels":[
                {"name":"A","color":"blue","sectionId":scope},
                {"name":"Max","color":"blue","position":i64::MAX}
            ]}),
        )
        .unwrap();
        let label = |i: usize| &labels["labels"][i]["labelId"];
        let before = view(&s);

        for (tool, args, error) in [
            (
                "create_labels",
                json!({"labels":[
                    {"name":"B","color":"red","sectionId":scope},{"name":"C","color":"red"}
                ]}),
                "Item 2: Supply an explicit position.",
            ),
            (
                "update_board",
                json!({"labels":[
                    {"labelId":label(1),"name":"Last"},{"labelId":label(0),"sectionId":null}
                ]}),
                "labels Item 2: Supply an explicit position.",
            ),
            (
                "create_label_sections",
                json!({"labelSections":[{"name":"Last","position":i64::MAX},{"name":"Next"}]}),
                "Item 2: Supply an explicit position.",
            ),
            (
                "delete_label_sections",
                json!({"sectionIds":[scope]}),
                "Item 1: No position left after the uncategorized labels.",
            ),
        ] {
            let rejected = write(&s, "a", tool, args).unwrap_err();
            assert_eq!(rejected.to_string(), error, "{tool}");
            assert_eq!(view(&s), before);
        }
    }

    #[test]
    fn deleting_an_empty_label_section_needs_no_uncategorized_position() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let sections = new_sections(&s, "a", &["Empty", "Keep"]);
        let labels = write(
            &s,
            "a",
            "create_labels",
            json!({"labels":[{"name":"Last","color":"blue","position":i64::MAX}]}),
        )
        .unwrap();

        write(
            &s,
            "a",
            "delete_label_sections",
            json!({"sectionIds":[sections[0]]}),
        )
        .unwrap();

        let board = view(&s);
        assert_eq!(board["labels"], labels["labels"]);
        assert_eq!(
            board["labelSections"],
            json!([{"sectionId":sections[1],"name":"Keep","position":1024}])
        );
    }

    #[test]
    fn deleting_label_sections_moves_their_labels_after_uncategorized_ones() {
        let dir = tempfile::tempdir().unwrap();
        let s = TaskStore::redb(dir.path().join("sections.redb")).unwrap();
        seed(&s);
        let submit = |name, args| write(&s, "a", name, args).unwrap();
        let sections = new_sections(&s, "a", &["위임 범위", "진행 상태"]);
        let (scope, progress) = (&sections[0], &sections[1]);
        new_sections(&s, "b", &["진행 상태"]);
        let labels = submit(
            "create_labels",
            json!({"labels":[
                {"name":"구현 중","color":"amber","sectionId":progress},
                {"name":"병합","color":"green","sectionId":scope,"position":1},
                {"name":"앱 검수","color":"blue","sectionId":scope,"position":0},
                {"name":"버그","color":"red"}
            ]}),
        );
        let label = |i: usize| labels["labels"][i]["labelId"].as_str().unwrap();
        let (building, merge, review, bug) = (label(0), label(1), label(2), label(3));

        let created = submit(
            "create_issues",
            json!({"issues":[
                {"title":"One","row":0,"column":0,"labelIds":[bug,building,merge,review]},
                {"title":"Two","row":0,"column":1}
            ]}),
        );
        let one = &created["issues"][0]["issueId"];
        let two = &created["issues"][1]["issueId"];

        submit(
            "update_board",
            json!({"setEdges":[{"sourceNodeId":one,"targetNodeId":two}]}),
        );
        assert_eq!(
            label_ids(&view(&s)["labels"]),
            [review, merge, building, bug]
        );

        submit(
            "delete_label_sections",
            json!({"sectionIds":[progress, scope]}),
        );

        let board = view(&s);
        assert_eq!(board["labelSections"], json!([]));
        assert_eq!(
            label_placements(&board["labels"]),
            [
                ("버그", None, 0),
                ("앱 검수", None, 1024),
                ("병합", None, 2048),
                ("구현 중", None, 3072),
            ]
        );
        assert_eq!(
            label_ids(&board["issues"][0]["labelIds"]),
            [bug, review, merge, building]
        );
        assert!(board["edges"][0].get("labelId").is_none());
        assert_eq!(s.read(|t| t.board_label_sections("b")).unwrap().len(), 1);
    }

    #[test]
    fn a_label_section_deletion_commits_its_moves_and_deletes_together() {
        let dir = tempfile::tempdir().unwrap();
        let s = TaskStore::redb(dir.path().join("sections.redb")).unwrap();
        seed(&s);
        let scope = new_sections(&s, "a", &["Scope"]).remove(0);
        write(
            &s,
            "a",
            "create_labels",
            json!({"labels":[{"name":"A","color":"blue","sectionId":scope}]}),
        )
        .unwrap();
        let before = view(&s);

        let deletion = command("delete_label_sections", json!({"sectionIds":[scope]}));
        let rolled_back = s.transaction(|t| {
            mutations::apply(t, "a", "a", deletion)?;
            Err::<(), _>(TaskStoreError::InvalidRow("injected_transaction_failure"))
        });

        assert!(rolled_back.is_err());
        assert_eq!(view(&s), before);
    }

    fn new_sections(s: &TaskStore, bot: &str, names: &[&str]) -> Vec<String> {
        let items = names
            .iter()
            .map(|name| json!({"name":name}))
            .collect::<Vec<_>>();

        let created = write(
            s,
            bot,
            "create_label_sections",
            json!({"labelSections":items}),
        )
        .unwrap();
        created["labelSections"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["sectionId"].as_str().unwrap().to_owned())
            .collect()
    }

    fn label_ids(rows: &Value) -> Vec<&str> {
        rows.as_array()
            .unwrap()
            .iter()
            .map(|r| r.as_str().or(r["labelId"].as_str()).unwrap())
            .collect()
    }

    /// Each label's name, section and position, in response order.
    fn label_placements(labels: &Value) -> Vec<(&str, Option<&str>, i64)> {
        labels
            .as_array()
            .unwrap()
            .iter()
            .map(|l| {
                (
                    l["name"].as_str().unwrap(),
                    l["sectionId"].as_str(),
                    l["position"].as_i64().unwrap(),
                )
            })
            .collect()
    }

    fn add_reviewer(s: &TaskStore) {
        s.transaction(|t| {
            let mut task = ManagedTask::new("review", RunBy::Codex, None, None, None);
            task.display_name = "Reviewer".into();
            t.insert_managed_task(&task)?;
            t.register_bot("reviewer", "review", "a")
        })
        .unwrap();
    }

    #[test]
    fn an_issue_changes_its_assigned_bot_and_its_task_independently() {
        let dir = tempfile::tempdir().unwrap();
        for s in [
            TaskStore::memory().unwrap(),
            TaskStore::redb(dir.path().join("assigned.redb")).unwrap(),
        ] {
            seed(&s);
            add_reviewer(&s);

            let created = write(
                &s,
                "a",
                "create_issues",
                json!({"issues":[
                    {"title":"Plan","row":0,"column":0},
                    {"title":"Ship","row":0,"column":1,"taskId":"worker","botId":"a"}
                ]}),
            )
            .unwrap();
            let plan = &created["issues"][0]["issueId"];
            let ship = &created["issues"][1]["issueId"];

            let links = || {
                let board = view(&s);
                let of = |id: &Value| {
                    let issue = board["issues"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|issue| issue["issueId"] == *id)
                        .unwrap();
                    (issue["botId"].clone(), issue["taskId"].clone())
                };
                [of(plan), of(ship)]
            };
            let edit = |issue: &Value, field: &str, value: Value| {
                let mut row = json!({"issueId":issue});
                row[field] = value;
                write(&s, "a", "update_board", json!({"issues":[row]})).unwrap()
            };

            assert_eq!(
                links(),
                [(json!(null), json!(null)), (json!("a"), json!("worker"))]
            );

            edit(plan, "botId", json!("a"));
            edit(ship, "botId", json!("reviewer"));
            assert_eq!(
                links(),
                [
                    (json!("a"), json!(null)),
                    (json!("reviewer"), json!("worker"))
                ]
            );

            edit(ship, "title", json!("Release"));
            edit(ship, "taskId", json!(null));
            edit(plan, "botId", json!(null));
            assert_eq!(
                links(),
                [(json!(null), json!(null)), (json!("reviewer"), json!(null))]
            );
            assert!(
                s.read(|t| t.subscribed_bots("worker")).unwrap().is_empty(),
                "assigning a bot must not subscribe it"
            );
        }
    }

    #[test]
    fn an_unknown_bot_or_one_from_another_workspace_cannot_be_assigned() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let created = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[{"title":"Plan","row":0,"column":0,"botId":"a"}]}),
        )
        .unwrap();
        let id = &created["issues"][0]["issueId"];
        let before = view(&s);

        for bot in ["b", "missing"] {
            for (tool, args) in [
                (
                    "create_issues",
                    json!({"issues":[{"title":"Next","row":1,"column":0,"botId":bot}]}),
                ),
                (
                    "update_board",
                    json!({"issues":[{"issueId":id,"title":"Changed","botId":bot}]}),
                ),
            ] {
                let error = write(&s, "a", tool, args).unwrap_err().to_string();
                assert!(
                    error.contains("Expected a bot in this workspace."),
                    "{error}"
                );
            }
        }
        assert_eq!(view(&s), before);
    }

    #[test]
    fn an_assigned_bot_survives_closing_reopening_and_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("assigned.redb");
        let s = TaskStore::redb(&path).unwrap();
        seed(&s);
        let created = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[{"title":"Plan","row":0,"column":0,"botId":"a"}]}),
        )
        .unwrap();
        let id = created["issues"][0]["issueId"].as_str().unwrap();

        write(&s, "a", "close_issues", json!({"issueIds":[id]})).unwrap();
        drop(s);

        let s = TaskStore::redb(&path).unwrap();
        let closed = s
            .read(|t| read(t, "a", Some(&[id.into()]), true))
            .unwrap()
            .payload;
        assert_eq!(closed["issues"][0]["botId"], "a");
        assert_eq!(closed["bots"][0]["botId"], "a");

        write(
            &s,
            "a",
            "reopen_issues",
            json!({"issues":[{"issueId":id,"row":0,"column":0}]}),
        )
        .unwrap();
        assert_eq!(view(&s)["issues"][0]["botId"], "a");
    }

    #[test]
    fn agents_read_the_name_and_path_of_each_assigned_bot_once() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        add_reviewer(&s);
        assert_eq!(view(&s)["bots"], json!([]));

        write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[
                {"title":"Plan","row":0,"column":0,"botId":"reviewer"},
                {"title":"Ship","row":0,"column":1,"botId":"reviewer"}
            ]}),
        )
        .unwrap();
        assert_eq!(
            view(&s)["bots"],
            json!([{"name":"Reviewer","botId":"reviewer","botPath":"/bots/reviewer"}])
        );

        // The web follows the bot list for names and states.
        let web = s.read(|t| read(t, "a", None, false)).unwrap().payload;
        assert_eq!(web["issues"][0]["botId"], "reviewer");
        assert!(web.get("bots").is_none());
    }

    #[test]
    fn linked_issues_are_the_open_issues_naming_the_task_on_every_board() {
        let dir = tempfile::tempdir().unwrap();
        for s in [
            TaskStore::memory().unwrap(),
            TaskStore::redb(dir.path().join("test.redb")).unwrap(),
        ] {
            seed(&s);
            s.transaction(|t| {
                t.insert_managed_task(&ManagedTask::new(
                    "reviewer",
                    RunBy::Codex,
                    None,
                    None,
                    None,
                ))
            })
            .unwrap();

            let linked = |task: &str| s.read(|t| linked_issues(t, task)).unwrap();
            let ids = |task: &str| {
                linked(task)
                    .iter()
                    .map(|issue| issue["issueId"].as_str().unwrap().to_owned())
                    .collect::<Vec<_>>()
            };
            assert!(linked("worker").is_empty());

            let created = write(
                &s,
                "a",
                "create_issues",
                json!({"issues":[
                    {"title":"Right","row":0,"column":1,"taskId":"worker"},
                    {"title":"Left","row":0,"column":0,"taskId":"worker","description":"Body"},
                    {"title":"Neighbor","row":1,"column":0},
                    {"title":"Reopened","row":2,"column":0,"taskId":"worker"}
                ]}),
            )
            .unwrap();
            let id = |i: usize| created["issues"][i]["issueId"].as_str().unwrap().to_owned();
            let lists = write(
                &s,
                "a",
                "create_lists",
                json!({"lists":[{"name":"Queue","color":"blue","row":5,"column":0,"rowSpan":2}]}),
            )
            .unwrap();
            let queued = write(
                &s,
                "a",
                "create_issues",
                json!({"issues":[
                    {"title":"Queued","listId":lists["lists"][0]["listId"],"taskId":"worker"}
                ]}),
            )
            .unwrap()["issues"][0]["issueId"]
                .as_str()
                .unwrap()
                .to_owned();
            let other = write(
                &s,
                "b",
                "create_issues",
                json!({"issues":[{"title":"Other board","row":0,"column":0,"taskId":"worker"}]}),
            )
            .unwrap()["issues"][0]["issueId"]
                .as_str()
                .unwrap()
                .to_owned();
            write(
                &s,
                "a",
                "update_board",
                json!({"setEdges":[{"sourceNodeId":id(1),"targetNodeId":id(2)}]}),
            )
            .unwrap();
            write(&s, "a", "close_issues", json!({"issueIds":[id(3)]})).unwrap();

            assert_eq!(
                linked("worker")[1],
                json!({
                    "workspaceId":"a", "issueId":id(1), "title":"Left",
                    "path":format!("/workspaces/a/board?issue={}", id(1))
                })
            );
            assert_eq!(ids("worker"), [id(0), id(1), queued.clone(), other.clone()]);
            assert!(linked("reviewer").is_empty());

            write(
                &s,
                "a",
                "reopen_issues",
                json!({"issues":[{"issueId":id(3),"row":-3,"column":-1}]}),
            )
            .unwrap();
            assert_eq!(
                ids("worker"),
                [id(0), id(1), id(3), queued.clone(), other.clone()]
            );

            write(
                &s,
                "a",
                "update_board",
                json!({"issues":[
                    {"issueId":id(0),"taskId":"reviewer"},
                    {"issueId":id(1),"taskId":null},
                    {"issueId":queued,"row":4,"column":0}
                ]}),
            )
            .unwrap();
            assert_eq!(ids("worker"), [id(3), queued.clone(), other.clone()]);
            assert_eq!(ids("reviewer"), [id(0)]);

            write(&s, "b", "close_issues", json!({"issueIds":[other]})).unwrap();
            delete(&s, &TaskListEvents::new(), "b", &other).unwrap();
            write(&s, "a", "close_issues", json!({"issueIds":[id(3), queued]})).unwrap();
            assert!(linked("worker").is_empty());
        }
    }

    #[tokio::test]
    async fn independent_boards_receive_commits_and_detail_only_invalidations() {
        let dir = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(dir.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        seed(&state.task_store);
        let source = TaskLiveSource::new(&state);
        let mut streams = [
            Box::pin(source.workspace_board("a".into())),
            Box::pin(source.workspace_board("a".into())),
        ];
        for s in &mut streams {
            assert_eq!(s.next().await.unwrap()["payload"]["issues"], json!([]));
        }

        let call = |caller: &str, name: &str, args: Value| {
            execute(
                &state.task_runtime,
                &state.task_sessions,
                state.task_store.clone(),
                state.task_list_events.clone(),
                caller.to_owned(),
                command(name, args),
            )
        };

        assert!(call("worker", "get_board", json!({})).await.is_err());
        let boxes = call(
            "pm",
            "create_boxes",
            json!({"boxes":[{"name":"Build","color":"blue"}]}),
        )
        .await
        .unwrap();
        let box_id = &boxes["boxes"][0]["boxId"];
        for stream in &mut streams {
            assert_eq!(
                stream.next().await.unwrap()["payload"]["boxes"],
                boxes["boxes"]
            );
        }

        call(
            "pm",
            "update_board",
            json!({"boxes":[{"boxId":box_id,"name":"Review","color":"amber","position":-2}]}),
        )
        .await
        .unwrap();
        for stream in &mut streams {
            let event = stream.next().await.unwrap();
            assert_eq!(event["payload"]["boxes"][0]["name"], "Review");
            assert_eq!(event["payload"]["boxes"][0]["color"], "amber");
            assert_eq!(event["payload"]["boxes"][0]["position"], -2);
        }

        let sections = call(
            "pm",
            "create_label_sections",
            json!({"labelSections":[{"name":"Scope"}]}),
        )
        .await
        .unwrap();
        for stream in &mut streams {
            assert_eq!(
                stream.next().await.unwrap()["payload"]["labelSections"],
                sections["labelSections"]
            );
        }

        let section = &sections["labelSections"][0]["sectionId"];
        call(
            "pm",
            "update_board",
            json!({"labelSections":[{"sectionId":section,"name":"Review scope"}]}),
        )
        .await
        .unwrap();
        for stream in &mut streams {
            assert_eq!(
                stream.next().await.unwrap()["payload"]["labelSections"][0]["name"],
                "Review scope"
            );
        }

        let lists = call(
            "pm",
            "create_lists",
            json!({"lists":[{"name":"Review","row":-2,"column":0,"rowSpan":2,"color":"gray"}]}),
        )
        .await
        .unwrap();
        let list = &lists["lists"][0]["listId"];
        for stream in &mut streams {
            assert_eq!(
                stream.next().await.unwrap()["payload"]["lists"],
                lists["lists"]
            );
        }

        let enabled = call(
            "pm",
            "update_board",
            json!({"lists":[{"listId":list,"joinLeft":true}]}),
        )
        .await
        .unwrap();
        assert_eq!(enabled["lists"][0]["joinLeft"], true);
        for stream in &mut streams {
            let event = stream.next().await.unwrap();
            assert_eq!(event["type"], "workspace-board-snapshot");
            assert_eq!(event["payload"]["lists"], enabled["lists"]);
        }

        let args = json!({"issues":[{"title":"New","row":0,"column":0}]});
        call("editor", "create_issues", args.clone()).await.unwrap();
        let result = call("pm", "create_issues", args).await.unwrap();
        let id = result["issues"][0]["issueId"].as_str().unwrap();
        for s in &mut streams {
            assert_eq!(
                s.next().await.unwrap()["payload"]["issues"][0]["issueId"],
                id
            );
        }

        call(
            "pm",
            "update_board",
            json!({"issues":[{"issueId":id,"listId":list}]}),
        )
        .await
        .unwrap();
        for stream in &mut streams {
            let event = stream.next().await.unwrap();
            assert_eq!(event["payload"]["issues"][0]["listId"], *list);
            assert_eq!(event["payload"]["issues"][0]["listPosition"], 0);
        }

        call(
            "pm",
            "update_board",
            json!({"issues":[{"issueId":id,"row":0,"column":0,"boxId":box_id}]}),
        )
        .await
        .unwrap();
        for stream in &mut streams {
            assert_eq!(
                stream.next().await.unwrap()["payload"]["issues"][0]["boxId"],
                *box_id
            );
        }

        call(
            "pm",
            "update_board",
            json!({"issues":[{"issueId":id,"description":"Body"}]}),
        )
        .await
        .unwrap();
        assert_eq!(
            streams[0].next().await.unwrap()["type"],
            "workspace-board-invalidated"
        );
        assert_eq!(
            call("pm", "get_issues", json!({"issueIds":[id]}))
                .await
                .unwrap()["issues"][0]["description"],
            "Body"
        );

        assert!(delete(&state.task_store, &state.task_list_events, "a", id).is_err());
        call("pm", "close_issues", json!({"issueIds":[id]}))
            .await
            .unwrap();
        assert_eq!(
            call("pm", "list_closed_issues", json!({})).await.unwrap()["issues"][0]["issueId"],
            id
        );
        assert_eq!(
            streams[0].next().await.unwrap()["payload"]["issues"],
            json!([])
        );

        call(
            "pm",
            "update_board",
            json!({"issues":[{"issueId":id,"description":"New"}]}),
        )
        .await
        .unwrap();
        assert_eq!(
            streams[0].next().await.unwrap()["type"],
            "workspace-board-invalidated"
        );

        assert!(delete(&state.task_store, &state.task_list_events, "b", id).is_err());
        call(
            "pm",
            "update_board",
            json!({"issues":[{"issueId":id,"title":"Closed"}]}),
        )
        .await
        .unwrap();
        delete(&state.task_store, &state.task_list_events, "a", id).unwrap();
        assert_eq!(
            call("pm", "get_board", json!({})).await.unwrap()["boxes"][0]["boxId"],
            *box_id
        );

        assert!(
            call("worker", "delete_boxes", json!({"boxIds":[box_id]}))
                .await
                .is_err()
        );
        call("pm", "delete_boxes", json!({"boxIds":[box_id]}))
            .await
            .unwrap();
        assert_eq!(
            call("pm", "get_board", json!({})).await.unwrap()["boxes"],
            json!([])
        );

        assert!(
            call("pm", "get_issues", json!({"issueIds":[id]}))
                .await
                .is_err()
        );
        assert_eq!(
            call("editor", "get_board", json!({})).await.unwrap()["issues"][0]["title"],
            "New"
        );
    }

    #[tokio::test]
    async fn reads_name_any_board_while_changes_stay_with_the_owner() {
        let dir = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![]);
        let state =
            task_state_with_codex_client(RootedFs::new(dir.path()).unwrap(), client.clone()).await;
        seed(&state.task_store);
        let call = |caller: &str, name: &str, args: Value| {
            execute(
                &state.task_runtime,
                &state.task_sessions,
                state.task_store.clone(),
                state.task_list_events.clone(),
                caller.to_owned(),
                command(name, args),
            )
        };

        let boxes = call(
            "pm",
            "create_boxes",
            json!({"boxes":[{"name":"Review","color":"blue"}]}),
        )
        .await
        .unwrap();
        let box_id = &boxes["boxes"][0]["boxId"];
        let created = call(
            "pm",
            "create_issues",
            json!({"issues":[
                {"title":"Spec","description":"**Body**","row":0,"column":0,"boxId":box_id},
                {"title":"Done","description":"Closed body","row":0,"column":1,"boxId":box_id}
            ]}),
        )
        .await
        .unwrap();
        let open = &created["issues"][0]["issueId"];
        let done = &created["issues"][1]["issueId"];
        call(
            "pm",
            "update_board",
            json!({"setEdges":[{"sourceNodeId":done,"targetNodeId":open}]}),
        )
        .await
        .unwrap();
        let lists = call(
            "pm",
            "create_lists",
            json!({"lists":[{"name":"Queue","color":"amber","row":2,"column":0,"rowSpan":2}]}),
        )
        .await
        .unwrap();
        let list = &lists["lists"][0]["listId"];
        let queued = call(
            "pm",
            "create_issues",
            json!({"issues":[
                {"title":"Q1","listId":list},
                {"title":"Q2","listId":list},
                {"title":"Q3","listId":list}
            ]}),
        )
        .await
        .unwrap();
        let q = |i: usize| queued["issues"][i]["issueId"].as_str().unwrap().to_owned();
        call(
            "pm",
            "update_board",
            json!({"issues":[{"issueId":q(1),"row":5,"column":3}]}),
        )
        .await
        .unwrap();
        let front = call(
            "pm",
            "create_issues",
            json!({"issues":[{"title":"Q0","listId":list,"listPosition":0}]}),
        )
        .await
        .unwrap()["issues"][0]["issueId"]
            .as_str()
            .unwrap()
            .to_owned();

        // Stored positions are not the slots a reader sees.
        let members = [front, q(0), q(2)];
        let stored = state
            .task_store
            .read(|t| {
                let mut stored = Vec::new();
                for id in &members {
                    match t.issue(id)?.unwrap().placement {
                        IssuePlacement::List { position, .. } => stored.push(position),
                        _ => panic!("{id} left the list"),
                    }
                }
                Ok(stored)
            })
            .unwrap();
        assert_ne!(stored, [0, 1, 2]);
        call("pm", "close_issues", json!({"issueIds":[done]}))
            .await
            .unwrap();
        let elsewhere = call(
            "editor",
            "create_issues",
            json!({"issues":[{"title":"Elsewhere","row":0,"column":0}]}),
        )
        .await
        .unwrap();
        let foreign = &elsewhere["issues"][0]["issueId"];

        let mut stream = Box::pin(TaskLiveSource::new(&state).workspace_board("a".into()));
        let first = stream.next().await.unwrap();
        assert_eq!(first["payload"]["issues"][0]["title"], "Spec");

        let own = call("pm", "get_board", json!({})).await.unwrap();
        assert_eq!(own["boxes"][0]["boxId"], *box_id);
        assert_eq!(own["issues"][0]["boxId"], *box_id);
        let slots = own["issues"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|issue| issue["listId"] == *list)
            .map(|issue| (issue["issueId"].as_str().unwrap(), &issue["listPosition"]))
            .collect::<Vec<_>>();
        assert_eq!(
            slots,
            [
                (members[0].as_str(), &json!(0)),
                (members[1].as_str(), &json!(1)),
                (members[2].as_str(), &json!(2))
            ]
        );
        for caller in ["pm", "editor", "worker"] {
            let named = call(caller, "get_board", json!({"workspaceId":"a"})).await;
            assert_eq!(named.unwrap(), own, "{caller}");
        }
        let error = call("worker", "get_board", json!({})).await.unwrap_err();
        assert_eq!(error, "Supply workspaceId to read a workspace's board.");

        let detail = json!([done, open, members[2]]);
        let own = call("pm", "get_issues", json!({"issueIds":detail}))
            .await
            .unwrap();
        assert_eq!(own["issues"][0]["description"], "Closed body");
        assert!(own["issues"][0]["closedAt"].is_string());
        assert_eq!(own["issues"][1]["boxId"], *box_id);
        assert_eq!(own["issues"][2]["listPosition"], 2);
        assert_eq!(own["edges"][0]["sourceNodeId"], *done);
        let named = json!({"workspaceId":"a","issueIds":detail});
        for caller in ["pm", "editor", "worker"] {
            let read = call(caller, "get_issues", named.clone()).await;
            assert_eq!(read.unwrap(), own, "{caller}");
        }

        for (name, args, reason) in [
            (
                "get_issues",
                json!({"workspaceId":"a","issueIds":[open, foreign]}),
                "Item 2: Unknown issue.",
            ),
            (
                "get_issues",
                json!({"workspaceId":"b","issueIds":[open]}),
                "Item 1: Unknown issue.",
            ),
            (
                "get_issues",
                json!({"workspaceId":"missing","issueIds":[open]}),
                "Unknown workspace.",
            ),
            (
                "get_board",
                json!({"workspaceId":"missing"}),
                "Unknown workspace.",
            ),
            (
                "get_board",
                json!({"workspaceId":"pm"}),
                "Unknown workspace.",
            ),
        ] {
            let error = call("worker", name, args.clone()).await.unwrap_err();
            assert_eq!(error, reason, "{name} {args}");
        }

        let before = call("pm", "get_board", json!({})).await.unwrap();
        for (name, args) in [
            ("list_closed_issues", json!({})),
            (
                "create_issues",
                json!({"issues":[{"title":"Not mine","row":5,"column":5}]}),
            ),
            ("close_issues", json!({"issueIds":[open]})),
            (
                "update_board",
                json!({"issues":[{"issueId":open,"title":"Taken"}]}),
            ),
        ] {
            assert!(call("worker", name, args).await.is_err(), "{name}");
        }
        assert!(
            call("editor", "close_issues", json!({"issueIds":[open]}))
                .await
                .is_err()
        );
        let closed = call("editor", "list_closed_issues", json!({}))
            .await
            .unwrap();
        assert_eq!(closed["issues"], json!([]));

        call(
            "editor",
            "create_issues",
            json!({"issues":[{"title":"Mine","row":1,"column":0}]}),
        )
        .await
        .unwrap();
        assert_eq!(call("pm", "get_board", json!({})).await.unwrap(), before);
        let editor = call("editor", "get_board", json!({})).await.unwrap();
        assert_eq!(editor["issues"][1]["title"], "Mine");

        // The next thing open views see is this change, not anything a read did.
        call(
            "pm",
            "update_board",
            json!({"issues":[{"issueId":open,"title":"Spec v2"}]}),
        )
        .await
        .unwrap();
        let next = stream.next().await.unwrap();
        assert_eq!(next["payload"]["issues"][0]["title"], "Spec v2");

        state
            .task_store
            .read(|t| {
                assert!(t.subscribed_bots("worker")?.is_empty());
                for bot in ["a", "b"] {
                    assert!(t.subscribed_tasks(bot)?.is_empty());
                    assert!(t.current_schedules(bot)?.is_empty());
                }
                Ok(())
            })
            .unwrap();
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn http_detail_and_delete_recheck_owner_and_state_and_leave_the_promises() {
        use crate::{app::tasks::routes, task_store::BotSchedule};
        use axum::{
            body::Body,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;

        let dir = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(dir.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let s = &state.task_store;
        seed(s);
        let created = write(
            s,
            "a",
            "create_issues",
            json!({"issues":[{"title":"A","row":0,"column":0},{"title":"B","row":1,"column":0}]}),
        )
        .unwrap();
        let id = created["issues"][0]["issueId"].as_str().unwrap();
        let other = &created["issues"][1]["issueId"];
        write(
            s,
            "a",
            "update_board",
            json!({"setEdges": [
                {"sourceNodeId":id,"targetNodeId":other},
                {"sourceNodeId":other,"targetNodeId":id}
            ]}),
        )
        .unwrap();
        s.transaction(|t| {
            for (name, next) in [("active", Some(5000)), ("ended", None)] {
                t.insert_schedule(&BotSchedule {
                    previous_schedule_id: None,
                    schedule_id: name.into(),
                    bot_id: "a".into(),
                    name: name.into(),
                    prompt: "report".into(),
                    dtstart: "20990101T000000Z".into(),
                    rrule: None,
                    next_run_at: next,
                    issue_id: Some(id.into()),
                })?;
            }
            Ok(())
        })
        .unwrap();

        let app = routes::router(state.clone());
        let path = format!("/api/workspaces/a/issues/{id}");
        let status = async |request: axum::http::request::Builder| {
            app.clone()
                .oneshot(request.body(Body::empty()).unwrap())
                .await
                .unwrap()
                .status()
        };

        assert_eq!(status(Request::get(&path)).await, StatusCode::OK);
        assert_eq!(
            status(Request::get(format!("/api/workspaces/b/issues/{id}"))).await,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            status(Request::get("/api/workspaces/a/closed-issues?cursor=wrong")).await,
            StatusCode::BAD_REQUEST
        );

        let close = || write(s, "a", "close_issues", json!({"issueIds":[id]})).unwrap();
        close();
        assert_eq!(
            status(Request::get("/api/workspaces/a/closed-issues")).await,
            StatusCode::OK
        );

        write(
            s,
            "a",
            "update_board",
            json!({"issues":[{"issueId":other,"row":0,"column":0}]}),
        )
        .unwrap();
        assert!(write(s, "a", "reopen_issues", json!({"issues":[{"issueId":id}]})).is_err());
        write(
            s,
            "a",
            "reopen_issues",
            json!({"issues":[{"issueId":id,"row":-1,"column":2}]}),
        )
        .unwrap();

        assert_eq!(status(Request::delete(&path)).await, StatusCode::CONFLICT);
        close();
        assert_eq!(status(Request::delete(&path)).await, StatusCode::OK);
        assert_eq!(status(Request::delete(&path)).await, StatusCode::NOT_FOUND);

        s.read(|t| {
            assert!(t.node_edges(&[id.into()])?.is_empty());
            assert_eq!(t.node_ids("a")?, vec![other.as_str().unwrap().to_string()]);
            for name in ["active", "ended"] {
                let row = t.schedule(name)?.unwrap();
                assert!(row.issue_id.is_none());
                assert_eq!(row.prompt, "report");
                assert_eq!(row.next_run_at.is_some(), name == "active");
            }
            Ok(())
        })
        .unwrap();
    }
}
