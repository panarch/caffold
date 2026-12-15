use super::{agent_settings, internal, task_path, unknown_section};
use crate::agent::{Conversation, TurnState};
use crate::app::error::ApiError;
use crate::app::tasks::{
    active_list::{self, ActiveTask},
    bots,
    presence::active_record,
    projection::{apply_turn_states_projection, task_record_from_conversation},
    runtime::TaskRuntime,
    sections::DirectoryObservation,
    sessions::SessionLifecycle,
};
use crate::task_store::{ManagedTask, RunBy, TaskStoreError};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

impl TaskRuntime {
    pub(super) async fn management_sections(&self) -> Result<Value, ApiError> {
        let fs = self.management_fs()?;
        let store = self.task_store.clone();
        let sections = tokio::task::spawn_blocking(move || {
            let registered = store.read(|tables| tables.managed_sections())?;
            Ok::<_, TaskStoreError>(registered.into_iter().map(|section| {
                let directory = DirectoryObservation::read(&fs, &section.logical_path);
                json!({
                    "sectionId": section.section_id,
                    "name": if section.logical_path.is_empty() { "." } else { &section.logical_path },
                    "logicalPath": section.logical_path,
                    "directoryStatus": directory.status,
                })
            }).collect::<Vec<_>>())
        }).await.map_err(internal)?.map_err(internal)?;
        Ok(json!({"sections":sections}))
    }

    pub(super) async fn management_tasks(
        &self,
        section_id: Option<String>,
        query: Option<String>,
        subscriber: Option<String>,
    ) -> Result<Value, ApiError> {
        let store = self.task_store.clone();
        let (registered, mut rows) = tokio::task::spawn_blocking(move || {
            store.read(|tables| {
                let mut rows = bots::regular_tasks(tables)?;
                if let Some(id) = subscriber {
                    let tasks = tables.subscribed_tasks(&id)?;
                    rows.retain(|row| tasks.contains(&row.task_id));
                }
                Ok((tables.managed_sections()?, rows))
            })
        })
        .await
        .map_err(internal)?
        .map_err(internal)?;
        let section_ids: HashSet<_> = registered.into_iter().map(|s| s.section_id).collect();
        if section_id
            .as_ref()
            .is_some_and(|id| !section_ids.contains(id))
        {
            return Err(unknown_section());
        }
        let query = query.map(|text| text.to_lowercase());
        rows.retain(|row| {
            section_id
                .as_deref()
                .is_none_or(|id| row.section_id() == Some(id))
                && query
                    .as_ref()
                    .is_none_or(|text| row.display_name.to_lowercase().contains(text))
        });
        let mut codex_threads = HashMap::new();
        if rows.iter().any(|row| matches!(row.run_by, RunBy::Codex)) {
            let connection = self.usable_codex_connection().await;
            for thread in active_list::listed_codex_threads(connection.as_ref()).await {
                codex_threads.insert(thread.id.clone(), thread);
            }
        }
        let mut tasks = Vec::with_capacity(rows.len());
        for row in rows {
            let conversation = match &row.run_by {
                RunBy::Codex => codex_threads
                    .remove(&row.task_id)
                    .map(|thread| Conversation::from(&thread)),
                _ => {
                    active_list::watched_task_conversation(
                        &row,
                        &self.sessions,
                        &self.claude,
                        &self.grok,
                    )
                    .await
                }
            };
            let observed = match conversation {
                Some(conversation) => ActiveTask::observed(&row, &conversation, false),
                None => ActiveTask::stored(&row, false),
            };
            let section = row.section_id().filter(|id| section_ids.contains(*id));
            tasks.push(summary(&row, section, &observed));
        }
        Ok(json!({"tasks":tasks}))
    }

    pub(super) async fn management_task(&self, id: &str) -> Result<Value, ApiError> {
        bots::require_regular(&self.task_store, id).await?;
        let row = active_record(&self.task_store, id).await?;
        let store = self.task_store.clone();
        let task = row.task_id.clone();
        let section = row.section_id().map(str::to_owned);
        let (section, worktree) = tokio::task::spawn_blocking(move || {
            let section = store
                .read(|tables| {
                    section
                        .as_deref()
                        .map(|id| tables.managed_section(id))
                        .transpose()
                })?
                .flatten();
            Ok::<_, TaskStoreError>((section, store.worktree_for_task(&task)?))
        })
        .await
        .map_err(internal)?
        .map_err(internal)?;
        let snapshot = self
            .sessions
            .snapshot(id)
            .await
            .filter(|s| s.lifecycle == SessionLifecycle::Subscribed);
        let conversation = match snapshot.as_ref().and_then(|s| s.conversation.clone()) {
            Some(conversation) => Some(conversation),
            None => match &row.run_by {
                RunBy::Claude { .. } => self.claude.watched_conversation(id).await,
                RunBy::Grok { .. } => self.grok.watched_conversation(id).await,
                RunBy::Codex => match self.usable_codex_connection().await {
                    Some(connection) => connection
                        .client
                        .read_thread(id)
                        .await
                        .ok()
                        .map(|thread| Conversation::from(&thread)),
                    None => None,
                },
                RunBy::Muse { .. } | RunBy::Copilot { .. } | RunBy::Antigravity { .. } => None,
            },
        };
        let record = conversation.as_ref().map(|c| {
            let mut record = task_record_from_conversation(c, &[], None);
            let turns = match snapshot.as_ref().and_then(|s| s.turns_page.as_ref()) {
                Some(page) => page.turns.iter().rev().cloned().collect::<Vec<_>>(),
                None => c.turns.iter().map(TurnState::from).collect(),
            };
            apply_turn_states_projection(&mut record, &turns);
            record
        });
        let projected = match &record {
            Some(record) => ActiveTask::of(record, worktree.is_some()),
            None => ActiveTask::stored(&row, worktree.is_some()),
        };
        let mut body = summary(
            &row,
            section.as_ref().map(|s| s.section_id.as_str()),
            &projected,
        );
        body["agentSettings"] = agent_settings(&row);
        body["cwd"] = json!(
            worktree
                .as_ref()
                .filter(|w| active_list::isolates_task(w))
                .map(|w| w.worktree_path.as_str())
                .or_else(|| conversation.as_ref().map(|c| c.cwd.as_str()))
                .or_else(|| row.run_by.cwd())
        );
        body["worktree"] =
            json!(worktree.map(
                |w| json!({"id":w.worktree_id,"path":w.worktree_path,"state":w.state.as_str()})
            ));
        body["activeTurn"] = match snapshot
            .as_ref()
            .and_then(|s| s.active_turn_id.as_deref().map(|id| (s, id)))
        {
            Some((live, id)) => {
                let started = live
                    .turns_page
                    .as_ref()
                    .and_then(|p| p.turns.iter().find(|t| t.id == id))
                    .and_then(|t| t.started_at_ms);
                json!({"id":id,"startedAtMs":started})
            }
            None => json!(record.as_ref().and_then(|r| r.active_turn.as_ref())),
        };
        body["latestTurnStatus"] = json!(record.and_then(|r| r.latest_turn_status));
        Ok(body)
    }
}

fn summary(row: &ManagedTask, section: Option<&str>, observed: &ActiveTask) -> Value {
    json!({
        "taskId": row.task_id,
        "title": row.display_name,
        "sectionId": section,
        "threadStatus": observed.thread_status,
        "backgroundWork": observed.background_work,
        "recencyMs": observed.recency_ms,
        "taskPath": task_path(&row.task_id),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::tasks::runtime::test_runtime;
    use crate::fs::RootedFs;
    use crate::task_store::TaskStore;
    use std::sync::Arc;

    #[tokio::test]
    async fn empty_sections_and_missing_directories_remain_discoverable() {
        let root = tempfile::tempdir().unwrap();
        let store = TaskStore::memory().unwrap();
        store
            .transaction(|tables| {
                tables.insert_managed_section_at_top("empty", "")?;
                tables.insert_managed_section_at_top("missing", "moved")?;
                Ok(())
            })
            .unwrap();
        let runtime =
            test_runtime(store).with_filesystem(Arc::new(RootedFs::new(root.path()).unwrap()));
        let listed = runtime.management_sections().await.unwrap();
        assert_eq!(listed["sections"][0]["sectionId"], "missing");
        assert_eq!(listed["sections"][0]["directoryStatus"], "missing");
        assert_eq!(listed["sections"][1]["sectionId"], "empty");
        assert_eq!(listed["sections"][1]["directoryStatus"], "available");
    }

    #[tokio::test]
    async fn active_rows_keep_their_section_while_pinned_and_archived_rows_are_excluded() {
        let store = TaskStore::memory().unwrap();
        store
            .transaction(|tables| {
                tables.insert_managed_section_at_top("work", "work")?;
                tables.insert_managed_section_at_top("docs", "docs")?;
                tables.claim_managed_task_at_top(
                    ManagedTask::new(
                        "A",
                        RunBy::Claude {
                            cwd: "/work".into(),
                            config_dir: None,
                        },
                        None,
                        None,
                        None,
                    ),
                    "Release Watch",
                    "work",
                    1,
                )?;
                tables.pin_managed_task("A")?;
                tables.claim_managed_task_at_top(
                    ManagedTask::new(
                        "B",
                        RunBy::Claude {
                            cwd: "/docs".into(),
                            config_dir: None,
                        },
                        None,
                        None,
                        None,
                    ),
                    "Release Watch",
                    "docs",
                    2,
                )?;
                Ok(())
            })
            .unwrap();
        let runtime = test_runtime(store.clone());
        let listed = runtime
            .management_tasks(Some("work".into()), Some("WATCH".into()), None)
            .await
            .unwrap();
        assert_eq!(listed["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(listed["tasks"][0]["taskId"], "A");
        assert_eq!(listed["tasks"][0]["sectionId"], "work");
        assert_eq!(listed["tasks"][0]["threadStatus"]["type"], "notLoaded");
        store.archive("A", 2).unwrap();
        let listed = runtime.management_tasks(None, None, None).await.unwrap();
        assert_eq!(listed["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(listed["tasks"][0]["taskId"], "B");
    }

    #[tokio::test]
    async fn listing_observes_codex_without_registering_its_tasks_as_watched() {
        use crate::agent::codex::{CodexThreadClient, MockCodexResponse};
        use crate::app::tasks::test_support::{
            manage_test_thread, task_state_with_codex_client, task_thread_list,
        };

        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/list",
            task_thread_list("worker", root.path()),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, "worker", root.path()).await;
        assert!(state.task_sessions.snapshot("worker").await.is_none());
        let listed = state
            .task_runtime
            .execute_mcp_tool("worker", "list_tasks", json!({}))
            .await
            .unwrap();
        let listed: Value = serde_json::from_str(&listed).unwrap();
        assert_eq!(listed["tasks"][0]["taskId"], "worker");
        assert_eq!(listed["tasks"][0]["threadStatus"]["type"], "idle");
        let calls = client.mock_requests().await;
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "thread/list");
        assert!(state.task_sessions.snapshot("worker").await.is_none());
    }

    #[tokio::test]
    async fn a_dormant_unplaced_task_can_inspect_itself_without_starting_its_agent() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new(
                    "A",
                    RunBy::Claude {
                        cwd: "/project".into(),
                        config_dir: None,
                    },
                    None,
                    Some("sonnet".into()),
                    None,
                ),
                1,
            )
            .unwrap();
        let runtime = test_runtime(store);
        let listed = runtime.management_tasks(None, None, None).await.unwrap();
        assert_eq!(listed["tasks"][0]["taskId"], "A");
        assert_eq!(listed["tasks"][0]["sectionId"], Value::Null);
        let response = runtime
            .execute_mcp_tool("A", "get_task", json!({}))
            .await
            .unwrap();
        let task: Value = serde_json::from_str(&response).unwrap();
        assert_eq!(task["cwd"], "/project");
        assert_eq!(task["taskPath"], "/tasks/A");
        assert_eq!(task["agentSettings"]["model"], "sonnet");
        assert_eq!(task["sectionId"], Value::Null);
        assert_eq!(task["activeTurn"], Value::Null);
        let error = runtime
            .execute_mcp_tool("unmanaged", "get_task", json!({"taskId":"A"}))
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&error).unwrap()["code"],
            "task_not_found"
        );
    }
}
