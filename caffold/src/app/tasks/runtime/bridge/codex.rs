//! Carry Codex connection events and server requests into the Task runtime.

use futures_util::{StreamExt, stream};
use tokio::sync::broadcast;

use crate::agent::codex::{
    CodexConnection, CodexConnectionObserver, CodexRuntimeEvent, CodexServerRequest,
    CodexThreadClient, session_events,
};
use crate::app::tasks::runtime::{TaskRuntime, TaskRuntimeSignal};

/// What every Codex session hears as the shared connection comes and goes.
impl CodexConnectionObserver for TaskRuntime {
    fn attach(&self, client: CodexThreadClient, generation: u64) {
        self.spawn_codex_bridge(client, generation, self.shutdown.subscribe());
    }

    fn connected(&self, connection: CodexConnection) {
        self.restore_connection_state(connection);
    }

    async fn lost(&self, generation: u64, message: String) {
        let affected = self
            .sessions
            .codex_connection_lost(generation, message.clone())
            .await;
        for thread_id in affected {
            self.lose_worktree_continuation(&thread_id, generation, &message);
            self.events.invalidate_continuity(&thread_id);
            let _ = self.signals.send(TaskRuntimeSignal::SessionUnavailable {
                thread_id,
                message: message.clone(),
            });
        }
    }
}

impl TaskRuntime {
    fn spawn_codex_bridge(
        &self,
        client: CodexThreadClient,
        generation: u64,
        mut shutdown: broadcast::Receiver<()>,
    ) {
        let runtime = self.clone();
        let mut receiver = client.subscribe();
        tokio::spawn(async move {
            let connection_error = loop {
                tokio::select! {
                    _ = shutdown.recv() => return,
                    event = receiver.recv() => {
                        let event = match event {
                            Ok(event) => event,
                            Err(error) => {
                                break format!("Codex app-server event stream closed: {error}");
                            }
                        };
                        match event {
                            CodexRuntimeEvent::Notification(notification) => {
                                for reported in session_events(&notification, &client).await {
                                    runtime.handle_session_event(generation, reported).await;
                                }
                            }
                            CodexRuntimeEvent::ServerRequest(request) => {
                                runtime.handle_codex_request(&client, generation, request).await;
                            }
                            CodexRuntimeEvent::Diagnostic { message } => {
                                eprintln!("{message}");
                            }
                            CodexRuntimeEvent::Error { message } => {
                                break message;
                            }
                        }
                    }
                }
            };

            runtime.withdraw_codex_approvals(generation).await;
            let affected = runtime
                .sessions
                .codex_connection_lost(generation, connection_error.clone())
                .await;
            for thread_id in affected {
                runtime.lose_worktree_continuation(&thread_id, generation, &connection_error);
                let _ = runtime.signals.send(TaskRuntimeSignal::SessionUnavailable {
                    thread_id,
                    message: connection_error.clone(),
                });
            }
            runtime.codex.invalidate(generation).await;
        });
    }

    pub(in crate::app::tasks::runtime) async fn handle_codex_request(
        &self,
        client: &CodexThreadClient,
        generation: u64,
        request: CodexServerRequest,
    ) {
        match client.handle_server_request(request).await {
            Ok(Some(approval)) => {
                self.record_codex_approval(client, generation, approval)
                    .await
            }
            Ok(None) => {}
            Err(error) => eprintln!("Failed to answer Codex server request: {error}"),
        }
    }

    fn restore_connection_state(&self, connection: CodexConnection) {
        let runtime = self.clone();
        tokio::spawn(async move {
            for (thread_id, error) in runtime
                .sessions
                .resubscribe_leased_codex_threads(
                    &connection.driver(),
                    connection.generation,
                    |thread_id, snapshot| {
                        let _ = runtime.signals.send(TaskRuntimeSignal::SessionChanged {
                            thread_id,
                            snapshot: Box::new(snapshot),
                        });
                    },
                )
                .await
            {
                eprintln!("failed to restore Codex thread subscription {thread_id}: {error}");
                let _ = runtime.signals.send(TaskRuntimeSignal::SessionUnavailable {
                    thread_id,
                    message: error.to_string(),
                });
            }
            runtime.recover_loaded_sessions(connection).await;
        });
    }

    async fn recover_loaded_sessions(&self, connection: CodexConnection) {
        let loaded_thread_ids = match connection.client.list_all_loaded_threads().await {
            Ok(thread_ids) => thread_ids,
            Err(error) => {
                eprintln!("failed to list loaded Codex threads during startup recovery: {error}");
                return;
            }
        };

        let task_store = self.task_store.clone();
        let managed_tasks = match tokio::task::spawn_blocking(move || {
            loaded_thread_ids
                .into_iter()
                .map(|thread_id| task_store.get(&thread_id))
                .filter_map(|result| match result {
                    Ok(managed) => managed.map(Ok),
                    Err(error) => Some(Err(error)),
                })
                .collect::<Result<Vec<_>, _>>()
        })
        .await
        {
            Ok(Ok(thread_ids)) => thread_ids,
            Ok(Err(error)) => {
                eprintln!("failed to read managed threads during startup recovery: {error}");
                return;
            }
            Err(error) => {
                eprintln!("managed thread recovery worker failed: {error}");
                return;
            }
        };

        stream::iter(managed_tasks)
            .for_each_concurrent(8, |managed| {
                let runtime = self.clone();
                let connection = connection.clone();
                async move {
                    let _mutation = runtime.sessions.reserve_mutation(&managed.task_id).await;
                    if let Err(error) = runtime.require_workspace_write(&managed).await {
                        eprintln!(
                            "not reopening workspace for Task {}: {error}",
                            managed.task_id
                        );
                        return;
                    }
                    let thread_id = managed.task_id;
                    runtime
                        .sessions
                        .restore_managed_composer_settings(
                            &thread_id,
                            &managed.speed,
                            managed.permission_mode.as_deref(),
                        )
                        .await;
                    match runtime
                        .sessions
                        .recover_loaded_thread(
                            &connection.driver(),
                            connection.generation,
                            &thread_id,
                        )
                        .await
                    {
                        Ok(Some(snapshot)) => {
                            let _ = runtime.signals.send(TaskRuntimeSignal::SessionChanged {
                                thread_id,
                                snapshot: Box::new(snapshot),
                            });
                        }
                        Ok(None) => {}
                        Err(error) => {
                            eprintln!("failed to recover loaded Codex thread {thread_id}: {error}");
                        }
                    }
                }
            })
            .await;
    }

    #[cfg(test)]
    pub(in crate::app::tasks) fn restore_test_sessions(&self, connection: CodexConnection) {
        self.connected(connection);
    }

    #[cfg(test)]
    pub(in crate::app::tasks) fn spawn_test_bridge(
        &self,
        client: CodexThreadClient,
        generation: u64,
    ) {
        self.attach(client, generation);
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::json;

    use super::*;
    use crate::agent::codex::{self, CodexNotification, MockCodexResponse};
    use crate::agent::driver::REVIEWED_PERMISSION_MODE;
    use crate::agent::{NORMAL_SPEED, ThreadStatus};
    use crate::app::tasks::{
        events::TaskEvents, runtime::test_runtime_with_store, test_support::active_codex_resume,
    };
    use crate::task_store::{ComposerSettings, ManagedTask, RunBy, TaskStore};

    #[tokio::test]
    async fn event_notification_has_no_session_changed_signal_of_its_own() {
        let events = TaskEvents::default();
        let runtime = test_runtime_with_store(
            events.clone(),
            TaskStore::memory().expect("in-memory task store"),
        );
        let thread_id = "thread-event-only";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            active_codex_resume(thread_id),
        )]);
        let _viewer = runtime
            .sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .expect("viewer");
        let initial_revision = runtime
            .sessions
            .snapshot(thread_id)
            .await
            .expect("initial snapshot")
            .revision;
        let mut task_events = events.subscribe();
        let mut signals = runtime.subscribe();
        runtime.spawn_test_bridge(client.clone(), 1);

        client.mock_publish_event(CodexRuntimeEvent::Notification(
            CodexNotification::ItemStarted {
                thread_id: thread_id.to_string(),
                turn_id: "turn-active".to_string(),
                item: json!({
                    "id": "reasoning-1",
                    "type": "reasoning",
                    "summary": ["Read the current behavior."],
                    "content": []
                }),
                started_at_ms: 10,
            },
        ));
        client.mock_publish_event(CodexRuntimeEvent::Notification(
            CodexNotification::ThreadStatusChanged {
                thread_id: thread_id.to_string(),
                status: codex::ThreadStatus::Idle,
            },
        ));

        let event = tokio::time::timeout(Duration::from_secs(1), task_events.recv())
            .await
            .expect("item notification publishes a Task event")
            .expect("Task event channel remains open")
            .event;
        assert_eq!(event.task_id, thread_id);
        assert_eq!(event.event_type, "reasoning");

        let signal = tokio::time::timeout(Duration::from_secs(1), signals.recv())
            .await
            .expect("canonical status change publishes a runtime signal")
            .expect("runtime signal channel remains open");
        let TaskRuntimeSignal::TaskStateChanged {
            thread_id: signal_thread_id,
            snapshot,
        } = signal
        else {
            panic!("a status change moves the Task state alone");
        };
        assert_eq!(signal_thread_id, thread_id);
        assert_eq!(snapshot.revision, initial_revision + 2);
        assert_eq!(
            snapshot.conversation.expect("canonical thread").status,
            ThreadStatus::Idle
        );
    }

    #[tokio::test]
    async fn the_bridge_answers_only_the_id_bearing_unknown_method() {
        let runtime = test_runtime_with_store(TaskEvents::default(), TaskStore::memory().unwrap());
        let client = CodexThreadClient::mock(Vec::new());
        runtime.spawn_test_bridge(client.clone(), 1);
        let notification = codex::decode_notification("future/example", json!({})).unwrap();
        client.mock_publish_event(CodexRuntimeEvent::Notification(notification));
        let request =
            codex::decode_server_request(json!("r1"), "future/example", json!({})).unwrap();
        client.mock_publish_event(CodexRuntimeEvent::ServerRequest(request));

        tokio::time::timeout(Duration::from_secs(2), async {
            while client.mock_server_errors().await.is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the later request received a reply");
        assert_eq!(
            client.mock_server_errors().await,
            [
                json!({"jsonrpc":"2.0","id":"r1","error":{"code":-32601,"message":"Method not found"}})
            ]
        );
        assert!(client.mock_server_responses().await.is_empty());
    }

    #[tokio::test]
    async fn a_failed_clarification_leaves_the_bridge_listening_for_requests() {
        let runtime = test_runtime_with_store(TaskEvents::default(), TaskStore::memory().unwrap());
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/inject_items",
            json!({}),
        )]);
        runtime.spawn_test_bridge(client.clone(), 1);
        let malformed =
            codex::decode_server_request(json!(1), "item/tool/requestUserInput", json!({}))
                .unwrap();
        client.mock_publish_event(CodexRuntimeEvent::ServerRequest(malformed));
        let next = codex::decode_server_request(
            json!(2),
            "item/tool/requestUserInput",
            json!({"threadId":"thread_1"}),
        )
        .unwrap();
        client.mock_publish_event(CodexRuntimeEvent::ServerRequest(next));

        tokio::time::timeout(Duration::from_secs(2), async {
            while client.mock_server_responses().await.is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the bridge answered the next clarification");
        let errors = client.mock_server_errors().await;
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0]["id"], 1);
        assert_eq!(errors[0]["error"]["code"], -32602);
        assert_eq!(
            client.mock_server_responses().await,
            [(json!(2), json!({"answers":{}}))]
        );
    }

    #[tokio::test]
    async fn startup_recovery_resumes_only_loaded_threads_managed_by_caffold() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("managed", RunBy::Codex, None, None, None),
                10,
            )
            .unwrap();
        let runtime = test_runtime_with_store(TaskEvents::default(), store);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/loaded/list",
                json!({
                    "data": ["managed", "outside-caffold"],
                    "nextCursor": "next"
                }),
            ),
            MockCodexResponse::ok(
                "thread/loaded/list",
                json!({ "data": ["managed"], "nextCursor": null }),
            ),
            MockCodexResponse::ok("thread/resume", active_codex_resume("managed")),
        ]);

        runtime
            .recover_loaded_sessions(CodexConnection {
                client: client.clone(),
                generation: 4,
            })
            .await;

        assert_eq!(
            client.mock_requests().await,
            [
                ("thread/loaded/list".to_string(), json!({ "limit": 100 })),
                (
                    "thread/loaded/list".to_string(),
                    json!({ "cursor": "next", "limit": 100 })
                ),
                (
                    "thread/resume".to_string(),
                    json!({
                        "threadId": "managed",
                        "serviceTier": "default",
                        "excludeTurns": true,
                        "initialTurnsPage": {
                            "limit": 8,
                            "sortDirection": "desc",
                            "itemsView": "full"
                        }
                    })
                )
            ]
        );
    }

    #[tokio::test]
    async fn startup_recovery_takes_a_task_back_to_the_reviewed_mode_it_ran_under() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("managed", RunBy::Codex, None, None, None),
                10,
            )
            .unwrap();
        store
            .update_composer_settings(
                "managed",
                &ComposerSettings {
                    model: None,
                    reasoning_effort: None,
                    speed: NORMAL_SPEED.to_string(),
                    permission_mode: Some(REVIEWED_PERMISSION_MODE.to_string()),
                },
            )
            .unwrap();
        let runtime = test_runtime_with_store(TaskEvents::default(), store);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/loaded/list",
                json!({ "data": ["managed"], "nextCursor": null }),
            ),
            MockCodexResponse::ok("thread/resume", active_codex_resume("managed")),
        ]);

        runtime
            .recover_loaded_sessions(CodexConnection {
                client: client.clone(),
                generation: 4,
            })
            .await;

        let snapshot = runtime
            .sessions
            .snapshot("managed")
            .await
            .expect("a recovered session");
        assert_eq!(
            snapshot.permission_mode.as_deref(),
            Some(REVIEWED_PERMISSION_MODE)
        );
    }
}
