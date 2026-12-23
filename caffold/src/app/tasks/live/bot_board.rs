//! The active board listens even if the Task list and subscriptions are closed.
use super::{ActiveTask, TaskListEventReceivers, TaskListUpdate, TaskLiveSource};
use crate::app::tasks::board;
use futures_util::{Stream, stream};
use serde_json::{Value, json};
use std::collections::HashMap;
use tokio::sync::broadcast::error::RecvError;

#[derive(Default)]
struct BoardState {
    payload: Value,
    closed_tasks: HashMap<String, Value>,
    revisions: HashMap<String, u64>,
}

impl TaskLiveSource {
    pub(in crate::app) fn workspace_board(
        &self,
        workspace: String,
    ) -> impl Stream<Item = Value> + Send + use<> {
        let source = self.list.clone();
        let changes = source.events.board.subscribe();
        let receivers = TaskListEventReceivers::subscribe(&source);
        stream::unfold(
            (BoardState::default(), changes, receivers),
            move |(mut state, mut changes, mut rx)| {
                let source = source.clone();
                let workspace = workspace.clone();
                async move {
                    let event = loop {
                        let mut invalidate = false;
                        if !state.payload.is_null() {
                            let update = tokio::select! {
                                _ = rx.shutdown.recv() => return None,
                                change = changes.recv() => {
                                    match change {
                                        Ok(id) if id != workspace => continue,
                                        Err(RecvError::Closed) => return None,
                                        _ => invalidate = true,
                                    }
                                    None
                                }
                                change = rx.removals.recv() => {
                                    let removal = change.ok()?;
                                    if !removal.bot && !state.observes(&removal.task_id) {
                                        continue;
                                    }
                                    invalidate = state.closed_tasks.contains_key(&removal.task_id);
                                    None
                                }
                                change = rx.updates.recv() => match change.ok()? {
                                    TaskListUpdate::Refresh => {
                                        invalidate = !state.closed_tasks.is_empty();
                                        None
                                    }
                                    TaskListUpdate::Placement(p) if state.observes(&p.task.task_id) => {
                                        invalidate = state.closed_tasks.contains_key(&p.task.task_id);
                                        None
                                    }
                                    TaskListUpdate::Task(task) if state.observes(&task.task_id) => Some(*task),
                                    _ => continue,
                                },
                                change = rx.sync.recv() => {
                                    let change = change.ok()?;
                                    let id = change.task_id();
                                    if !state.observes(id) {
                                        continue;
                                    }
                                    let last = state.revisions.entry(id.into()).or_default();
                                    if change.revision() > 0 && change.revision() < *last {
                                        continue;
                                    }
                                    *last = (*last).max(change.revision());
                                    let worktree = state.row(id).is_some_and(|r| r["worktree"] == true);
                                    change.task().map(|r| ActiveTask::of(r, worktree))
                                }
                            };

                            if let Some(task) = update {
                                let id = &task.task_id;
                                if let Some(current) = state.row(id) {
                                    if current["archived"] == true {
                                        continue;
                                    }
                                    let fresh = board::task_row(&task, current["recovery"] == true);
                                    if fresh == *current {
                                        continue;
                                    }
                                    *current = fresh;
                                    let mut event = snapshot(&state.payload);
                                    event["payload"]["changedTaskId"] = json!(id);
                                    break event;
                                }
                                if let Some(previous) = state.closed_tasks.get_mut(id) {
                                    let fresh = board::task_row(&task, false);
                                    if *previous != fresh {
                                        *previous = fresh;
                                        break invalidated(&workspace, Some(id));
                                    }
                                }
                                continue;
                            }
                        }

                        let store = source.store.clone();
                        let id = workspace.clone();
                        let (view, closed) = tokio::task::spawn_blocking(move || {
                            store.read(|t| {
                                Ok((
                                    board::read(t, &id, None, false)?,
                                    t.closed_issue_tasks(&id)?,
                                ))
                            })
                        })
                        .await
                        .ok()?
                        .ok()?;
                        state.closed_tasks =
                            closed.into_iter().map(|id| (id, Value::Null)).collect();
                        let fresh = view.project(&source.runtime, &source.sessions).await;
                        if fresh != state.payload {
                            state.revisions.retain(|id, _| {
                                state.closed_tasks.contains_key(id)
                                    || fresh["tasks"]
                                        .as_array()
                                        .is_some_and(|rows| rows.iter().any(|r| r["taskId"] == *id))
                            });
                            state.payload = fresh;
                            break snapshot(&state.payload);
                        }
                        if invalidate {
                            break invalidated(&workspace, None);
                        }
                    };
                    Some((event, (state, changes, rx)))
                }
            },
        )
    }
}

impl BoardState {
    fn row(&mut self, id: &str) -> Option<&mut Value> {
        self.payload["tasks"]
            .as_array_mut()?
            .iter_mut()
            .find(|r| r["taskId"] == id)
    }

    fn observes(&mut self, id: &str) -> bool {
        self.closed_tasks.contains_key(id) || self.row(id).is_some()
    }
}

fn snapshot(payload: &Value) -> Value {
    json!({"type":"workspace-board-snapshot","payload":payload})
}

fn invalidated(workspace: &str, task: Option<&str>) -> Value {
    json!({"type":"workspace-board-invalidated","payload":{"workspaceId":workspace,"taskId":task}})
}
