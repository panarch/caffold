//! Apply reports from the agent bridges to their Tasks.

mod antigravity;
mod claude;
mod codex;
mod copilot;
mod goose;
mod grok;
mod muse;

use super::{TaskRuntime, TaskRuntimeSignal};
use crate::agent::{SessionEvent, SessionEventKind, TurnState, TurnStatus};
use crate::app::tasks::{
    bots,
    events::now_ms,
    push,
    sent_by_agent::{SentByAgent, TaskTurnKind},
    sessions::SessionLifecycle,
};

impl TaskRuntime {
    /// Everything Caffold does about one report from the live stream.
    ///
    /// The canonical session takes it first, because the rest depends on what it
    /// did: whether the session actually moved decides whether readers are told,
    /// and whether this is the first time a turn ended decides whether a phone
    /// is notified.
    async fn handle_session_event(&self, generation: u64, event: SessionEvent) {
        let outcome = self
            .sessions
            .apply_session_event_with_outcome(generation, &event)
            .await;
        if !outcome.accepted {
            return;
        }

        let first_current_transition = outcome
            .terminal
            .is_some_and(|terminal| terminal.first_current_transition);
        if first_current_transition && let SessionEventKind::TurnEnded { turn } = &event.kind {
            let preparation = self.continuation_turn_ended(&event.thread_id, generation, turn);
            match turn.status {
                TurnStatus::Completed if !preparation => {
                    self.notify_subscribers(&event.thread_id, TaskTurnKind::Completed)
                        .await
                }
                TurnStatus::Failed => {
                    self.notify_subscribers(&event.thread_id, TaskTurnKind::Failed)
                        .await
                }
                _ => {}
            }
        } else if let SessionEventKind::TurnStarted { turn } = &event.kind {
            self.continuation_turn_started(&event.thread_id, generation, turn);
        }

        let snapshot = if outcome.canonical_state_changed {
            self.sessions.snapshot(&event.thread_id).await
        } else {
            None
        };
        self.handle_terminal_push(
            &event,
            first_current_transition,
            outcome.completed_answer.as_deref(),
        )
        .await;
        self.withdraw_unanswerable_approvals(generation, &event)
            .await;
        self.record_reported_usage(&event);
        self.record_turn_recency(
            &event,
            is_acknowledgement(outcome.completed_answer.as_deref()),
        );

        // A status report can precede the resume reply. It already belongs
        // to the session, but only the completed open can publish the page.
        if let Some(snapshot) = snapshot
            && snapshot.lifecycle != SessionLifecycle::Subscribing
        {
            let thread_id = event.thread_id;
            let snapshot = Box::new(snapshot);
            let _ = self.signals.send(if changes_task_state_only(&event.kind) {
                TaskRuntimeSignal::TaskStateChanged {
                    thread_id,
                    snapshot,
                }
            } else {
                TaskRuntimeSignal::SessionChanged {
                    thread_id,
                    snapshot,
                }
            });
        }
    }

    /// Select the recipients once, independent of viewers and the source Task's push policy.
    async fn notify_subscribers(&self, task: &str, kind: TaskTurnKind) {
        let store = self.task_store.clone();
        let source = task.to_owned();
        let selected = tokio::task::spawn_blocking(move || {
            store.read(|tables| {
                let ids = tables.subscribed_bots(&source)?;
                if ids.is_empty() || tables.is_bot(&source)? {
                    return Ok(None);
                }
                let Some(row) = tables.managed_task(&source)? else {
                    return Ok(None);
                };
                let bots = tables
                    .managed_bots()?
                    .into_iter()
                    .filter(|bot| ids.contains(&bot.bot_id))
                    .collect::<Vec<_>>();
                Ok(Some((row.display_name, bots)))
            })
        })
        .await;
        let (title, recipients) = match selected {
            Ok(Ok(Some(selected))) => selected,
            Ok(Ok(None)) => return,
            _ => {
                eprintln!("Failed to read bot subscriptions for Task {task}");
                return;
            }
        };

        let message = SentByAgent::task_event(task, title, kind);
        let observed_ms = now_ms();
        for bot in recipients {
            // Never block another delivery or the provider's event loop on a bot turn.
            let runtime = self.clone();
            let message = message.clone();
            let source = task.to_owned();
            tokio::spawn(async move {
                let target = &bot.task_id;
                let Ok(recipient) = runtime.reserve_prompt(target).await else {
                    eprintln!("Could not reserve bot {} for Task {source}", bot.bot_id);
                    return;
                };
                if !matches!(bots::bot_id(&runtime.task_store, target).await, Ok(Some(id)) if id == bot.bot_id)
                {
                    eprintln!("Bot {} no longer available for Task {source}", bot.bot_id);
                    return;
                }
                if runtime
                    .submit_reserved_agent_prompt(
                        recipient,
                        &message,
                        &Default::default(),
                        true,
                        observed_ms,
                    )
                    .await
                    .is_err()
                {
                    eprintln!(
                        "Task {source} event delivery to bot {} was not confirmed",
                        bot.bot_id
                    );
                }
            });
        }
    }

    /// Persist Task recency separately from the session's conversation reports.
    fn record_turn_recency(&self, event: &SessionEvent, acknowledged: bool) {
        let thread_id = event.thread_id.as_str();
        let result = match &event.kind {
            SessionEventKind::TurnStarted { turn } => self
                .task_store
                .update_observed_recency(thread_id, turn.started_at_ms.unwrap_or_else(now_ms)),
            SessionEventKind::TurnEnded { turn } => self.task_store.record_completed_turn(
                thread_id,
                turn.completed_at_ms.unwrap_or_else(now_ms),
                acknowledged,
            ),
            _ => return,
        };
        match result {
            Ok(Some(_)) => self.refresh_persisted_task_list(thread_id),
            Ok(None) => {}
            Err(error) => eprintln!("failed to persist turn recency for {thread_id}: {error}"),
        }
    }

    /// Keep what the agent says the conversation has cost, for diagnostics.
    fn record_reported_usage(&self, event: &SessionEvent) {
        let SessionEventKind::UsageReported { turn_id, usage } = &event.kind else {
            return;
        };
        self.record_token_usage(&event.thread_id, turn_id, usage);
    }

    /// Tell a phone that a turn ended, the once.
    ///
    /// The name it carries is the one Caffold keeps for the Task. A session
    /// title is the agent's own, and not every agent reports one back, so a
    /// name read from the session would be whatever the agent running this
    /// Task happens to say — or nothing at all.
    async fn handle_terminal_push(
        &self,
        event: &SessionEvent,
        terminal_turn_is_first_current: bool,
        completed_answer: Option<&str>,
    ) {
        let SessionEventKind::TurnEnded { turn } = &event.kind else {
            return;
        };
        if !terminal_turn_is_first_current {
            eprintln!(
                "Web Push terminal delivery skipped because the turn was not current or was already terminal"
            );
            return;
        }

        // A fast driver can end a turn before returning its ID to the submitter.
        // Wait for the receipt off the bridge so other sessions keep moving.
        if let Some(pending) = self.sessions.pending_mutation(&event.thread_id).await {
            let runtime = self.clone();
            let task = event.thread_id.clone();
            let turn = turn.clone();
            let answer = completed_answer.map(str::to_owned);
            tokio::spawn(async move {
                pending.await;
                runtime.deliver_terminal_push(&task, &turn, answer.as_deref());
            });
        } else {
            self.deliver_terminal_push(&event.thread_id, turn, completed_answer);
        }
    }

    fn deliver_terminal_push(&self, task: &str, turn: &TurnState, completed_answer: Option<&str>) {
        let muted = self.completion_push_mutes.take(task, &turn.id);
        let acknowledged = is_acknowledgement(completed_answer);

        if turn.status == TurnStatus::Completed && (muted || acknowledged) {
            return;
        }

        let Some(push) = self.push.as_ref() else {
            return;
        };

        let status = match turn.status {
            TurnStatus::Completed => push::TerminalPushStatus::Completed,
            TurnStatus::Failed => push::TerminalPushStatus::Failed,
            TurnStatus::Interrupted => push::TerminalPushStatus::Interrupted,
            TurnStatus::InProgress => return,
        };

        let queued = push.notify_terminal(task, &turn.id, status, completed_answer);
        eprintln!("Web Push terminal delivery queued for {queued} active installation(s)");
    }

    fn refresh_persisted_task_list(&self, thread_id: &str) {
        if let Some(lifecycle) = &self.lifecycle {
            lifecycle.refresh_conversation_list(thread_id);
        }
    }
}

/// Whether a completed turn's final answer left the person nothing to read.
fn is_acknowledgement(completed_answer: Option<&str>) -> bool {
    completed_answer.map(str::trim) == Some("[ACK]")
}

/// Whether a report that changed the session moved only the Task's state
/// beside its conversation, leaving the conversation and its turns as they
/// were. Viewers then need that state alone, not the whole Task Detail again.
fn changes_task_state_only(kind: &SessionEventKind) -> bool {
    match kind {
        SessionEventKind::StatusChanged { .. }
        | SessionEventKind::ActivityChanged { .. }
        | SessionEventKind::BackgroundWorkChanged { .. }
        | SessionEventKind::TitleChanged { .. }
        | SessionEventKind::SettingsChanged { .. }
        | SessionEventKind::ContextReported { .. }
        | SessionEventKind::ContextCleared
        | SessionEventKind::CommandsReported { .. } => true,
        SessionEventKind::ConversationStarted { .. }
        | SessionEventKind::ConversationReplaced { .. }
        | SessionEventKind::TurnStarted { .. }
        | SessionEventKind::TurnEnded { .. }
        | SessionEventKind::ItemChanged { .. }
        | SessionEventKind::DiffChanged
        | SessionEventKind::UsageReported { .. }
        | SessionEventKind::ApprovalAnsweredElsewhere { .. } => false,
    }
}

#[cfg(test)]
mod tests {
    use super::{TaskRuntime, changes_task_state_only};
    use crate::agent::antigravity::AntigravityClient;
    use crate::agent::codex::{self, CodexThreadClient, MockCodexResponse, session_events};
    use crate::agent::{self, SessionEvent, SessionEventKind, ThreadStatus};
    use crate::app::tasks::{
        events::TaskEvents,
        lifecycle::TaskLifecycle,
        live::TaskListEvents,
        push::PushService,
        runtime::test_runtime_with_store,
        sessions::TaskSessions,
        test_support::{
            active_codex_resume, codex_report, resumed_task, subscribed_installation,
            task_state_with_codex_client, wait_for_mock_method, wait_for_mock_method_count,
        },
        worktrees::ManagedWorktrees,
    };
    use crate::app::terminal::TaskTerminals;
    use crate::fs::RootedFs;
    use crate::task_store::{ManagedTask, RunBy, TaskStore};
    use serde_json::{Value as JsonValue, json};
    use std::collections::HashSet;
    use tokio::sync::broadcast;
    use uuid::Uuid;

    fn runtime_with_list_events(
        events: TaskEvents,
        store: TaskStore,
    ) -> (TaskRuntime, TaskListEvents) {
        let root = tempfile::tempdir().unwrap();
        let fs = std::sync::Arc::new(RootedFs::new(root.path()).unwrap());
        let sessions = TaskSessions::new(events.clone());
        let list_events = TaskListEvents::new();
        let worktrees =
            ManagedWorktrees::new(fs.clone(), store.clone(), root.path().join("worktrees"))
                .unwrap();
        let (claude, _runner) = agent::claude::ClaudeClient::mock();
        let lifecycle = TaskLifecycle::new(
            fs,
            sessions.clone(),
            list_events.clone(),
            store.clone(),
            worktrees,
            "bots".into(),
            TaskTerminals::for_tests(),
        );
        let (shutdown, _) = broadcast::channel(1);
        (
            TaskRuntime::for_tests(
                claude,
                agent::grok::GrokClient::unreachable(),
                AntigravityClient::uninstalled(),
                sessions,
                events,
                store,
                shutdown,
            )
            .with_lifecycle(lifecycle),
            list_events,
        )
    }

    #[tokio::test]
    async fn status_during_resume_reaches_the_opened_page_without_an_incomplete_publication() {
        let runtime = test_runtime_with_store(TaskEvents::default(), TaskStore::memory().unwrap());
        let id = "opening";
        let (response, release) =
            MockCodexResponse::gated_ok("thread/resume", active_codex_resume(id));
        let client = CodexThreadClient::mock(vec![response]);
        let mut signals = runtime.subscribe();
        let _viewer = runtime.sessions.reserve_viewer(id).await;
        let driver = client.driver();
        let opening = runtime.sessions.ensure_subscribed(&driver, 1, id);
        tokio::pin!(opening);
        assert!(futures_util::poll!(&mut opening).is_pending());
        wait_for_mock_method(&client, "thread/resume").await;

        runtime
            .handle_session_event(
                1,
                SessionEvent {
                    thread_id: id.into(),
                    kind: SessionEventKind::StatusChanged {
                        status: ThreadStatus::Idle,
                    },
                },
            )
            .await;
        assert!(matches!(
            signals.try_recv(),
            Err(broadcast::error::TryRecvError::Empty)
        ));

        release.send(()).unwrap();
        let page = opening.await.unwrap();
        assert_eq!(page.conversation.unwrap().status, ThreadStatus::Idle);
    }

    #[tokio::test]
    async fn a_rejected_old_generation_report_never_enters_the_task_projection() {
        let events = TaskEvents::default();
        let mut receiver = events.subscribe();
        let runtime = test_runtime_with_store(
            events.clone(),
            TaskStore::memory().expect("in-memory task store"),
        );
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            active_codex_resume("thread-old-generation"),
        )]);
        let _viewer = runtime
            .sessions
            .acquire_viewer(&client.driver(), 2, "thread-old-generation")
            .await
            .expect("current generation viewer");
        let event = SessionEvent {
            thread_id: "thread-old-generation".to_string(),
            kind: SessionEventKind::ItemChanged {
                turn_id: "turn-active".to_string(),
                item: agent::ConversationItem {
                    id: "stale-item".to_string(),
                    observed_at_ms: None,
                    status: agent::ActivityStatus::Completed,
                    kind: agent::ItemKind::Reasoning {
                        summary: vec!["stale report".to_string()],
                        content: Vec::new(),
                    },
                },
                at_ms: 10,
            },
        };

        runtime.handle_session_event(1, event).await;

        assert!(receiver.try_recv().is_err());
        assert!(
            !events
                .for_thread("thread-old-generation")
                .iter()
                .any(|event| event.id.ends_with(":stale-item"))
        );
    }

    /// A session that reports no title of its own still names its Task.
    ///
    /// This is every Claude Task — a Claude session's title describes the
    /// agent's own surfaces and is never reported back — and it is any thread
    /// an agent has not named. The Task is named either way, because the name
    /// is read from the managed row rather than from the session.
    #[tokio::test]
    async fn terminal_push_names_a_task_whose_session_reports_no_title() {
        let store = TaskStore::memory().unwrap();
        let thread_id = "thread-untitled";
        store
            .claim(
                ManagedTask::new(thread_id, RunBy::Codex, None, None, None),
                1_000,
            )
            .unwrap();
        store
            .update_display_name(thread_id, "The name Caffold keeps")
            .unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1_000)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store.clone());
        let runtime = test_runtime_with_store(TaskEvents::default(), store).with_push_service(push);
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            active_codex_resume(thread_id),
        )]);
        let _viewer = runtime
            .sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .expect("viewer");
        assert!(
            runtime
                .sessions
                .snapshot(thread_id)
                .await
                .expect("subscribed session")
                .conversation
                .expect("canonical thread")
                .title
                .is_none(),
            "the session under test reports no title"
        );

        runtime
            .handle_session_event(
                1,
                codex_report(
                    "turn/completed",
                    json!({
                        "threadId": thread_id,
                        "turn": { "id": "turn-active", "status": "completed" }
                    }),
                )
                .await,
            )
            .await;

        let delivery = deliveries
            .try_recv()
            .expect("the terminal turn reaches the subscribed installation");
        let payload: JsonValue = serde_json::from_slice(&delivery.payload).unwrap();
        assert_eq!(payload["taskName"], "The name Caffold keeps");
        assert!(payload.get("answerPreview").is_none());
    }

    #[tokio::test]
    async fn a_slow_subscriber_does_not_hold_up_another_or_require_a_push_installation() {
        let root = tempfile::tempdir().unwrap();
        let first = Uuid::now_v7().to_string();
        let second = Uuid::now_v7().to_string();
        let folder = |id: &str| root.path().join(".caffold-test/bots").join(id);
        let start = json!({"turn":{"id":"auto","status":"inProgress","items":[]}});
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", active_codex_resume("worker")),
            MockCodexResponse::ok("thread/resume", resumed_task("first", &folder(&first))),
            MockCodexResponse::ok("turn/start", &start),
            MockCodexResponse::ok("thread/resume", resumed_task("second", &folder(&second))),
            MockCodexResponse::ok("turn/start", start),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let store = &state.task_store;
        let runtime = &state.task_runtime;

        store
            .claim(
                ManagedTask::new("worker", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        for (id, name) in [(&first, "first"), (&second, "second")] {
            let mut bot = ManagedTask::new(name, RunBy::Codex, None, None, None);
            bot.codex_cwd = Some(
                state
                    .lifecycle
                    .new_workspace_directory(id)
                    .unwrap()
                    .display()
                    .to_string(),
            );
            store
                .transaction(|tables| {
                    tables.insert_managed_task(&bot)?;
                    tables.insert_bot(id, name)
                })
                .unwrap();
            runtime
                .execute_mcp_tool(name, "subscribe_task", json!({"taskId":"worker"}))
                .await
                .unwrap();
        }

        runtime
            .sessions
            .recover_loaded_thread(&client.driver(), 1, "worker")
            .await
            .unwrap()
            .unwrap();
        let held = runtime.sessions.reserve_mutation("second").await;

        // An acknowledgement still reaches both subscribers.
        let answer = codex_report(
            "item/completed",
            json!({
                "threadId": "worker", "turnId": "turn-active",
                "item": {"id": "answer", "type": "agentMessage", "phase": "final_answer", "text": "[ACK]"}
            }),
        )
        .await;
        runtime.handle_session_event(1, answer).await;

        let completed = codex_report(
            "turn/completed",
            json!({
                "threadId":"worker","turn":{"id":"turn-active","status":"completed"}
            }),
        )
        .await;
        runtime.handle_session_event(1, completed.clone()).await;
        runtime.handle_session_event(1, completed).await;
        wait_for_mock_method(&client, "turn/start").await;
        drop(runtime.sessions.reserve_mutation("first").await);
        assert!(runtime.completion_push_mutes.take("first", "auto"));

        // An unsubscribe after the terminal read affects future turns.
        runtime
            .execute_mcp_tool("second", "unsubscribe_task", json!({"taskId":"worker"}))
            .await
            .unwrap();
        drop(held);
        wait_for_mock_method_count(&client, "turn/start", 2).await;
        drop(runtime.sessions.reserve_mutation("second").await);
        assert!(runtime.completion_push_mutes.take("second", "auto"));
        let targets = client
            .mock_requests()
            .await
            .into_iter()
            .filter(|(method, _)| method == "turn/start")
            .map(|(_, params)| params["threadId"].clone())
            .collect::<Vec<_>>();
        assert_eq!(targets, ["first", "second"]);
        assert_eq!(
            store
                .read(|tables| tables.subscribed_bots("worker"))
                .unwrap(),
            HashSet::from([first])
        );
    }

    #[tokio::test]
    async fn a_subscribed_task_wakes_its_bot_once_and_steers_a_running_bot_without_a_viewer() {
        use crate::app::tasks::runtime::{PromptInput, PromptSource};

        let root = tempfile::tempdir().unwrap();
        let id = Uuid::now_v7().to_string();
        let cwd = root.path().join(".caffold-test/bots").join(&id);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("worker", root.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"source","status":"inProgress","items":[]}}),
            ),
            MockCodexResponse::ok("thread/resume", resumed_task("pm", &cwd)),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"auto","status":"inProgress","items":[]}}),
            ),
            MockCodexResponse::ok("turn/steer", json!({"turnId":"auto"})),
            MockCodexResponse::ok("turn/steer", json!({"turnId":"auto"})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let mut pm = ManagedTask::new("pm", RunBy::Codex, None, None, None);
        pm.codex_cwd = Some(
            state
                .lifecycle
                .new_workspace_directory(&id)
                .unwrap()
                .display()
                .to_string(),
        );
        let mut worker = ManagedTask::new("worker", RunBy::Codex, None, None, None);
        worker.display_name = "A user's Task".into();
        let store = state.task_store;
        store
            .transaction(|tables| {
                tables.insert_managed_task(&pm)?;
                tables.insert_bot(&id, "pm")?;
                tables.insert_managed_task(&worker)
            })
            .unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store.clone());
        let runtime = state.task_runtime.with_push_service(push);

        runtime
            .execute_mcp_tool(
                "pm",
                "send_task_prompt",
                json!({
                    "taskId":"worker", "prompt":"Report progress", "muteCompletionPush":true
                }),
            )
            .await
            .unwrap();
        assert!(
            store
                .read(|tables| tables.subscribed_bots("worker"))
                .unwrap()
                .is_empty()
        );

        runtime
            .execute_mcp_tool("pm", "subscribe_task", json!({"taskId":"worker"}))
            .await
            .unwrap();
        for _ in 0..2 {
            let event = codex_report(
                "turn/completed",
                json!({
                    "threadId":"worker", "turn":{"id":"source","status":"completed"}
                }),
            )
            .await;
            runtime.handle_session_event(1, event).await;
        }
        wait_for_mock_method_count(&client, "turn/start", 2).await;
        drop(runtime.sessions.reserve_mutation("pm").await);
        assert!(deliveries.try_recv().is_err());
        let requests = client.mock_requests().await;
        let start = &requests.last().unwrap().1;
        assert_eq!(start["threadId"], "pm");
        let text = start["input"][0]["text"].as_str().unwrap();
        assert!(text.contains("task-turn-event") && text.contains("A user's Task"));
        assert!(text.contains("completed") && !text.contains("turnId"));

        runtime
            .handle_session_event(
                1,
                SessionEvent {
                    thread_id: "pm".into(),
                    kind: SessionEventKind::StatusChanged {
                        status: ThreadStatus::Active {
                            active_flags: vec![],
                        },
                    },
                },
            )
            .await;
        for (method, status) in [
            ("turn/started", "inProgress"),
            ("turn/completed", "interrupted"),
        ] {
            let event = codex_report(
                method,
                json!({
                    "threadId":"worker","turn":{"id":"stop","status":status}
                }),
            )
            .await;
            runtime.handle_session_event(1, event).await;
        }
        for (method, status) in [("turn/started", "inProgress"), ("turn/completed", "failed")] {
            let event = codex_report(method,json!({
                "threadId":"worker","turn":{"id":"retry","status":status,"error":{"message":"private reason"}}
            })).await;
            runtime.handle_session_event(1, event).await;
        }
        wait_for_mock_method(&client, "turn/steer").await;
        let recipient = runtime.reserve_prompt("pm").await.unwrap();
        let requests = client.mock_requests().await;
        assert_eq!(requests.len(), 5);
        let text = requests.last().unwrap().1["input"][0]["text"]
            .as_str()
            .unwrap();
        assert!(text.contains("failed") && !text.contains("private reason"));
        for status in ["interrupted", "failed"] {
            let job = deliveries.try_recv().unwrap();
            let notice: JsonValue = serde_json::from_slice(&job.payload).unwrap();
            assert_eq!(notice["status"], status);
        }

        // The automatic turn was muted until a human joined that same turn.
        let agent = runtime
            .prepare_prompt_agent(&recipient.managed)
            .await
            .unwrap();
        let (target, _) = runtime.prompt_target(&agent, &recipient).await.unwrap();
        runtime
            .submit_prompt(
                &recipient,
                &agent,
                target,
                PromptInput {
                    text: "Tell me too",
                    images: &[],
                    source: PromptSource::Composer {
                        options: Default::default(),
                        setup_only: false,
                    },
                },
            )
            .await
            .unwrap();
        drop(recipient);

        let event = codex_report(
            "turn/completed",
            json!({
                "threadId":"pm","turn":{"id":"auto","status":"completed"}
            }),
        )
        .await;
        runtime.handle_session_event(1, event).await;
        let job = deliveries.try_recv().unwrap();
        let notice: JsonValue = serde_json::from_slice(&job.payload).unwrap();
        assert_eq!(notice["botId"], id);
        assert_eq!(notice["status"], "completed");
        assert!(deliveries.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_muted_bot_can_notify_mid_turn_and_reply_without_muting_the_task() {
        let root = tempfile::tempdir().unwrap();
        let bot_id = Uuid::now_v7().to_string();
        let cwd = root.path().join(".caffold-test/bots").join(&bot_id);
        let started = json!({"turn":{"id":"same-id","status":"inProgress","items":[]}});
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("bot", &cwd)),
            MockCodexResponse::ok("turn/start", &started),
            MockCodexResponse::ok("turn/steer", json!({"turnId":"same-id"})),
            MockCodexResponse::ok("thread/resume", resumed_task("worker", root.path())),
            MockCodexResponse::ok("turn/start", started),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let path = state.lifecycle.new_workspace_directory(&bot_id).unwrap();
        let mut bot = ManagedTask::new("bot", RunBy::Codex, None, None, None);
        bot.codex_cwd = Some(path.to_string_lossy().into_owned());
        let store = state.task_store;
        store
            .transaction(|tables| {
                tables.insert_managed_task(&bot)?;
                tables.insert_bot(&bot_id, "bot")?;
                tables.insert_managed_task(&ManagedTask::new(
                    "worker",
                    RunBy::Codex,
                    None,
                    None,
                    None,
                ))
            })
            .unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store);
        let runtime = state.task_runtime.with_push_service(push);

        let request = runtime
            .execute_mcp_tool(
                "worker",
                "send_bot_prompt",
                json!({
                    "botId":bot_id, "prompt":"Check the build.", "muteCompletionPush":true
                }),
            )
            .await
            .unwrap();
        let request: JsonValue = serde_json::from_str(&request).unwrap();
        assert_eq!(request["steered"], false);
        runtime
            .handle_session_event(
                1,
                SessionEvent {
                    thread_id: "bot".into(),
                    kind: SessionEventKind::StatusChanged {
                        status: ThreadStatus::Active {
                            active_flags: vec![],
                        },
                    },
                },
            )
            .await;

        runtime
            .execute_mcp_tool("bot", "notify_user", json!({"message":"Build ready."}))
            .await
            .unwrap();
        let job = deliveries.try_recv().unwrap();
        let notice: JsonValue = serde_json::from_slice(&job.payload).unwrap();
        assert_eq!(notice["botId"], bot_id);
        assert_eq!(notice["message"], "Build ready.");

        let follow_up = runtime
            .execute_mcp_tool(
                "worker",
                "send_bot_prompt",
                json!({
                    "botId":bot_id, "prompt":"Also check CI.", "muteCompletionPush":false
                }),
            )
            .await
            .unwrap();
        let follow_up: JsonValue = serde_json::from_str(&follow_up).unwrap();
        assert_eq!(follow_up["steered"], true);
        assert_eq!(follow_up["turnId"], request["turnId"]);

        runtime
            .execute_mcp_tool(
                "bot",
                "send_task_prompt",
                json!({
                    "taskId":"worker", "prompt":"CI passed.", "replyTo":request["requestId"]
                }),
            )
            .await
            .unwrap();
        runtime
            .execute_mcp_tool("worker", "notify_user", json!({"message":"Verified."}))
            .await
            .unwrap();
        let job = deliveries.try_recv().unwrap();
        let notice: JsonValue = serde_json::from_slice(&job.payload).unwrap();
        assert_eq!(notice["taskId"], "worker");
        assert_eq!(notice["message"], "Verified.");

        for task in ["bot", "worker"] {
            let event = codex_report(
                "turn/completed",
                json!({
                    "threadId": task, "turn":{"id":"same-id","status":"completed"}
                }),
            )
            .await;
            runtime.handle_session_event(1, event).await;
        }
        let job = deliveries.try_recv().unwrap();
        let notice: JsonValue = serde_json::from_slice(&job.payload).unwrap();
        assert_eq!(notice["taskId"], "worker");
        assert_eq!(notice["status"], "completed");
        assert!(deliveries.try_recv().is_err());
        assert!(!runtime.completion_push_mutes.take("bot", "same-id"));
    }

    #[tokio::test]
    async fn a_turn_can_finish_before_the_muted_prompt_receipt_arrives() {
        let root = tempfile::tempdir().unwrap();
        let (receipt, release) = MockCodexResponse::gated_ok(
            "turn/start",
            json!({"turn":{"id":"fast","status":"inProgress","items":[]}}),
        );
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("worker", root.path())),
            receipt,
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let store = state.task_store;
        store
            .claim(
                ManagedTask::new("worker", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store);
        let runtime = state.task_runtime.with_push_service(push);

        let sender = runtime.clone();
        let submission = tokio::spawn(async move {
            sender
                .execute_mcp_tool(
                    "worker",
                    "send_task_prompt",
                    json!({
                        "taskId":"worker", "prompt":"Check.", "muteCompletionPush":true
                    }),
                )
                .await
        });
        wait_for_mock_method(&client, "turn/start").await;

        for (method, status) in [
            ("turn/started", "inProgress"),
            ("turn/completed", "completed"),
        ] {
            let event = codex_report(
                method,
                json!({
                    "threadId":"worker", "turn":{"id":"fast","status":status}
                }),
            )
            .await;
            runtime.handle_session_event(1, event).await;
        }

        release.send(()).unwrap();
        submission.await.unwrap().unwrap();
        let mutes = runtime.completion_push_mutes.clone();
        drop(runtime);
        // Channel closure also waits for any deferred delivery to finish.
        assert!(deliveries.recv().await.is_none());
        assert!(!mutes.take("worker", "fast"));
    }

    #[tokio::test]
    async fn only_successful_completion_skips_delivery_for_a_muted_turn() {
        let store = TaskStore::memory().unwrap();
        let task = "managed";
        store
            .claim(
                ManagedTask::new(task, RunBy::Codex, None, None, None),
                1_000,
            )
            .unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1_000)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store.clone());
        let runtime = test_runtime_with_store(TaskEvents::default(), store).with_push_service(push);

        let completed = codex_report(
            "turn/completed",
            json!({"threadId": task, "turn": {"id": "quiet", "status": "completed"}}),
        )
        .await;
        runtime.completion_push_mutes.mute(task, "quiet");
        runtime
            .handle_terminal_push(&completed, true, Some("Done"))
            .await;
        assert!(deliveries.try_recv().is_err());
        assert!(!runtime.completion_push_mutes.take(task, "quiet"));

        let failed = codex_report(
            "turn/completed",
            json!({"threadId": task, "turn": {"id": "error", "status": "failed"}}),
        )
        .await;
        runtime.completion_push_mutes.mute(task, "error");
        runtime.handle_terminal_push(&failed, true, None).await;
        let delivery = deliveries.try_recv().unwrap();
        let payload: JsonValue = serde_json::from_slice(&delivery.payload).unwrap();
        assert_eq!(payload["status"], "failed");
        assert!(!runtime.completion_push_mutes.take(task, "error"));

        let interrupted = codex_report(
            "turn/completed",
            json!({"threadId": task, "turn": {"id": "stopped", "status": "interrupted"}}),
        )
        .await;
        runtime.completion_push_mutes.mute(task, "stopped");
        runtime.handle_terminal_push(&interrupted, true, None).await;
        let delivery = deliveries.try_recv().unwrap();
        let payload: JsonValue = serde_json::from_slice(&delivery.payload).unwrap();
        assert_eq!(payload["status"], "interrupted");
        assert!(!runtime.completion_push_mutes.take(task, "stopped"));
        assert!(deliveries.try_recv().is_err());
    }

    #[tokio::test]
    async fn only_an_exact_acknowledgement_mutes_a_successful_task_completion() {
        let store = TaskStore::memory().unwrap();
        let task = ManagedTask::new("worker", RunBy::Codex, None, None, None);
        store.claim(task, 1).unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1)
            .unwrap();

        let (push, mut deliveries) = PushService::test_channel(store.clone());
        let runtime = test_runtime_with_store(TaskEvents::default(), store).with_push_service(push);

        for (status, answer, expect_push) in [
            ("completed", Some(" \n[ACK]\t"), false),
            ("completed", Some("**[ACK]**"), true),
            ("completed", Some("Done [ACK]"), true),
            ("completed", Some("[ack]"), true),
            ("completed", None, true),
            ("failed", Some("[ACK]"), true),
            ("interrupted", Some("[ACK]"), true),
        ] {
            let ended = codex_report(
                "turn/completed",
                json!({"threadId": "worker", "turn": {"id": "turn", "status": status}}),
            )
            .await;

            runtime.handle_terminal_push(&ended, true, answer).await;

            assert_eq!(
                deliveries.try_recv().is_ok(),
                expect_push,
                "{status} {answer:?}"
            );
        }
    }

    #[tokio::test]
    async fn a_bot_skips_a_final_acknowledgement_even_when_a_person_wrote() {
        for (phase, expect_push) in [("final_answer", false), ("commentary", true)] {
            let store = TaskStore::memory().unwrap();
            let bot = ManagedTask::new("pm", RunBy::Codex, None, None, None);
            store.claim(bot, 1).unwrap();
            store
                .transaction(|tables| tables.insert_bot("coordinator", "pm"))
                .unwrap();
            store
                .upsert_push_installation(subscribed_installation(), 1)
                .unwrap();

            let (push, mut deliveries) = PushService::test_channel(store.clone());
            let runtime =
                test_runtime_with_store(TaskEvents::default(), store).with_push_service(push);

            let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
                "thread/resume",
                active_codex_resume("pm"),
            )]);
            let _viewer = runtime
                .sessions
                .acquire_viewer(&client.driver(), 1, "pm")
                .await
                .unwrap();

            for item in [
                json!({
                    "id": "question", "type": "userMessage",
                    "content": [{"type": "text", "text": "Did you get this?"}]
                }),
                json!({"id": "reply", "type": "agentMessage", "phase": phase, "text": "[ACK]"}),
            ] {
                let event = codex_report(
                    "item/completed",
                    json!({"threadId": "pm", "turnId": "turn-active", "item": item}),
                )
                .await;
                runtime.handle_session_event(1, event).await;
            }

            let ended = codex_report(
                "turn/completed",
                json!({"threadId": "pm", "turn": {"id": "turn-active", "status": "completed"}}),
            )
            .await;
            runtime.handle_session_event(1, ended).await;

            assert_eq!(deliveries.try_recv().is_ok(), expect_push, "{phase}");

            let history = runtime.events.for_thread("pm");
            let reply = history
                .iter()
                .find(|event| event.event_type == "assistant_message")
                .unwrap();
            assert_eq!(reply.payload.as_ref().unwrap()["text"], "[ACK]");
        }
    }

    #[tokio::test]
    async fn terminal_push_includes_only_the_completed_turns_final_answer() {
        let store = TaskStore::memory().unwrap();
        let thread_id = "thread-with-answer";
        store
            .claim(
                ManagedTask::new(thread_id, RunBy::Codex, None, None, None),
                1_000,
            )
            .unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1_000)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store.clone());
        let runtime = test_runtime_with_store(TaskEvents::default(), store).with_push_service(push);
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            active_codex_resume(thread_id),
        )]);
        let _viewer = runtime
            .sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();

        runtime
            .handle_session_event(
                1,
                codex_report(
                    "turn/started",
                    json!({
                        "threadId": thread_id,
                        "turn": { "id": "current", "status": "inProgress" }
                    }),
                )
                .await,
            )
            .await;
        runtime
            .handle_session_event(
                1,
                codex_report(
                    "item/completed",
                    json!({
                        "threadId": thread_id, "turnId": "turn-active",
                        "item": {
                            "id": "previous", "type": "agentMessage", "phase": "final_answer",
                            "text": "An older turn's answer"
                        }
                    }),
                )
                .await,
            )
            .await;
        runtime
            .handle_session_event(
                1,
                codex_report(
                    "item/completed",
                    json!({
                        "threadId": thread_id, "turnId": "current",
                        "item": {
                            "id": "progress", "type": "agentMessage", "phase": "commentary",
                            "text": "A progress update"
                        }
                    }),
                )
                .await,
            )
            .await;
        let ended = codex::decode_notification(
            "turn/completed",
            json!({
                "threadId": thread_id,
                "turn": {
                    "id": "current", "status": "completed", "itemsView": "summary",
                    "items": [{
                        "id": "answer", "type": "agentMessage", "phase": "final_answer",
                        "text": "**Checks passed.**\n[Review](https://example.test/hidden)"
                    }]
                }
            }),
        )
        .unwrap();

        for event in session_events(&ended, &client).await {
            runtime.handle_session_event(1, event).await;
        }

        let delivery = deliveries.try_recv().unwrap();
        let payload: JsonValue = serde_json::from_slice(&delivery.payload).unwrap();
        assert_eq!(payload["turnId"], "current");
        assert_eq!(payload["answerPreview"], "Checks passed. Review");
        assert!(deliveries.try_recv().is_err());
    }

    #[tokio::test]
    async fn terminal_push_includes_the_final_answer_received_after_resuming_a_running_turn() {
        let store = TaskStore::memory().unwrap();
        let thread_id = "thread-resumed-before-completion";
        store
            .claim(
                ManagedTask::new(thread_id, RunBy::Codex, None, None, None),
                1_000,
            )
            .unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1_000)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store.clone());
        let runtime = test_runtime_with_store(TaskEvents::default(), store).with_push_service(push);
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            active_codex_resume(thread_id),
        )]);
        assert!(
            runtime
                .sessions
                .recover_loaded_thread(&client.driver(), 2, thread_id)
                .await
                .unwrap()
                .is_some()
        );

        let answer = codex_report(
            "item/completed",
            json!({
                "threadId": thread_id, "turnId": "turn-active",
                "item": {
                    "id": "answer", "type": "agentMessage", "phase": "final_answer",
                    "text": "**The resumed turn finished.**"
                }
            }),
        )
        .await;
        runtime.handle_session_event(2, answer).await;
        let ended = codex_report(
            "turn/completed",
            json!({
                "threadId": thread_id, "turn": { "id": "turn-active", "status": "completed" }
            }),
        )
        .await;
        runtime.handle_session_event(2, ended.clone()).await;
        runtime.handle_session_event(2, ended).await;

        let delivery = deliveries.try_recv().unwrap();
        let payload: JsonValue = serde_json::from_slice(&delivery.payload).unwrap();
        assert_eq!(payload["turnId"], "turn-active");
        assert_eq!(payload["answerPreview"], "The resumed turn finished.");
        assert!(deliveries.try_recv().is_err());
    }

    #[tokio::test]
    async fn started_turn_notification_persists_recency_and_refreshes_the_list() {
        let store = TaskStore::memory().unwrap();
        let (runtime, list_events) = runtime_with_list_events(TaskEvents::default(), store.clone());
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, Some(1_000), None, None),
                1_000,
            )
            .unwrap();

        runtime.record_turn_recency(
            &codex_report(
                "turn/started",
                json!({
                    "threadId": "thread_1",
                    "turn": {
                        "id": "turn_1",
                        "status": "inProgress",
                        "startedAt": 1_750_000_000.25
                    }
                }),
            )
            .await,
            false,
        );

        let stored = store.get("thread_1").unwrap().unwrap();
        assert_eq!(stored.last_observed_recency_ms, Some(1_750_000_000_250));
        assert_eq!(list_events.refresh_count(), 1);
    }

    #[tokio::test]
    async fn completed_turn_notification_persists_projection_and_refreshes_the_list() {
        let store = TaskStore::memory().unwrap();
        let (runtime, list_events) = runtime_with_list_events(TaskEvents::default(), store.clone());
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, Some(1_000), None, None),
                1_000,
            )
            .unwrap();

        runtime.record_turn_recency(
            &codex_report(
                "turn/completed",
                json!({
                    "threadId": "thread_1",
                    "turn": {
                        "id": "turn_1",
                        "status": "completed",
                        "completedAt": 1_750_000_004.5
                    }
                }),
            )
            .await,
            false,
        );

        let stored = store.get("thread_1").unwrap().unwrap();
        assert_eq!(stored.last_completed_at_ms, Some(1_750_000_004_500));
        assert_eq!(stored.last_observed_recency_ms, Some(1_750_000_004_500));
        assert!(stored.unseen());
        assert_eq!(list_events.refresh_count(), 1);
    }

    #[tokio::test]
    async fn only_a_final_acknowledgement_keeps_a_task_or_bot_seen_or_unseen() {
        for (status, phase, answer, seen, expect_unseen) in [
            ("completed", "final_answer", " \n[ACK]\t", true, false),
            ("completed", "final_answer", "[ACK]", false, true),
            ("completed", "final_answer", "Done [ACK]", true, true),
            ("completed", "commentary", "[ACK]", true, true),
            ("failed", "final_answer", "[ACK]", true, true),
            ("interrupted", "final_answer", "[ACK]", true, true),
        ] {
            for is_bot in [false, true] {
                let store = TaskStore::memory().unwrap();
                store
                    .claim(ManagedTask::new("pm", RunBy::Codex, None, None, None), 1)
                    .unwrap();
                if is_bot {
                    store
                        .transaction(|tables| tables.insert_bot("coordinator", "pm"))
                        .unwrap();
                }
                store.record_completed_turn("pm", 3_000, false).unwrap();
                if seen {
                    store.mark_seen("pm", 3_000, Some(3_000), 3_500).unwrap();
                }

                let runtime = test_runtime_with_store(TaskEvents::default(), store.clone());
                let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
                    "thread/resume",
                    active_codex_resume("pm"),
                )]);
                let _viewer = runtime
                    .sessions
                    .acquire_viewer(&client.driver(), 1, "pm")
                    .await
                    .unwrap();

                let reply = codex_report(
                    "item/completed",
                    json!({
                        "threadId": "pm", "turnId": "turn-active",
                        "item": {
                            "id": "reply", "type": "agentMessage", "phase": phase, "text": answer
                        }
                    }),
                )
                .await;
                runtime.handle_session_event(1, reply).await;
                let ended = codex_report(
                    "turn/completed",
                    json!({
                        "threadId": "pm",
                        "turn": {"id": "turn-active", "status": status, "completedAt": 5.0}
                    }),
                )
                .await;
                runtime.handle_session_event(1, ended).await;

                assert_eq!(
                    store.get("pm").unwrap().unwrap().unseen(),
                    expect_unseen,
                    "{status} {phase} {answer:?} seen={seen} bot={is_bot}"
                );
            }
        }
    }

    #[tokio::test]
    async fn token_usage_notifications_are_retained_for_live_diagnostics() {
        let runtime = test_runtime_with_store(
            TaskEvents::default(),
            TaskStore::memory().expect("in-memory task store"),
        );

        // One count is reported twice over — what was spent, and how full
        // the context is — and only the first is a diagnostic.
        let notification = codex::decode_notification(
            "thread/tokenUsage/updated",
            json!({
                    "threadId": "thread_usage",
                    "turnId": "turn_2",
                    "tokenUsage": {
                        "total": {
                            "totalTokens": 1234,
                            "inputTokens": 1000,
                            "cachedInputTokens": 800,
                            "cacheWriteInputTokens": 0,
                            "outputTokens": 234,
                            "reasoningOutputTokens": 34
                        },
                        "last": {
                            "totalTokens": 345,
                            "inputTokens": 300,
                            "cachedInputTokens": 250,
                            "cacheWriteInputTokens": 0,
                            "outputTokens": 45,
                            "reasoningOutputTokens": 5
                        },
                        "modelContextWindow": 128000
                    }
            }),
        )
        .expect("Codex sends this");
        for event in session_events(&notification, &CodexThreadClient::mock(Vec::new())).await {
            runtime.record_reported_usage(&event);
        }

        let diagnostics = runtime.usage_diagnostics();
        let usage = diagnostics
            .threads
            .get("thread_usage")
            .expect("thread usage diagnostics");
        assert_eq!(usage.turn_id, "turn_2");
        assert_eq!(usage.token_usage.total.total_tokens, 1234);
        assert_eq!(usage.token_usage.last.cached_input_tokens, 250);
        assert_eq!(usage.token_usage.model_context_window, Some(128000));
    }

    #[tokio::test]
    async fn terminal_push_addresses_a_bot_by_its_bot_id() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("conversation", RunBy::Codex, None, None, None),
                1_000,
            )
            .unwrap();
        store
            .transaction(|tables| tables.insert_bot("coordinator", "conversation"))
            .unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1_000)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store.clone());
        let runtime = test_runtime_with_store(TaskEvents::default(), store).with_push_service(push);
        let ended = codex_report(
            "turn/completed",
            json!({ "threadId": "conversation", "turn": { "id": "turn", "status": "completed" } }),
        )
        .await;

        runtime
            .handle_terminal_push(&ended, true, Some("Done"))
            .await;

        let delivery = deliveries.try_recv().unwrap();
        let payload: JsonValue = serde_json::from_slice(&delivery.payload).unwrap();
        assert_eq!(payload["botId"], "coordinator");
        assert!(payload.get("taskId").is_none());
        assert_eq!(payload["answerPreview"], "Done");
    }

    #[tokio::test]
    async fn terminal_push_selects_only_managed_canonical_terminal_turns() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("managed", RunBy::Codex, None, None, None),
                1_000,
            )
            .unwrap();
        store
            .update_display_name("managed", "Current task name")
            .unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1_000)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store.clone());
        let runtime = test_runtime_with_store(TaskEvents::default(), store).with_push_service(push);

        let mut task_tag = None;
        for (status, expected) in [
            ("completed", "completed"),
            ("failed", "failed"),
            ("interrupted", "interrupted"),
        ] {
            let ended = codex_report(
                "turn/completed",
                json!({
                    "threadId": "managed",
                    "turn": { "id": format!("turn-{status}"), "status": status }
                }),
            )
            .await;
            runtime
                .handle_terminal_push(
                    &ended,
                    true,
                    (status != "completed").then_some("an answer that should not be sent"),
                )
                .await;
            let delivery = deliveries.try_recv().unwrap();
            let payload: JsonValue = serde_json::from_slice(&delivery.payload).unwrap();
            assert_eq!(payload["taskId"], "managed");
            assert!(payload.get("botId").is_none());
            assert_eq!(payload["status"], expected);
            assert_eq!(payload["taskName"], "Current task name");
            assert!(payload.get("answerPreview").is_none());
            let tag = task_tag.get_or_insert_with(|| payload["tag"].clone());
            assert_eq!(
                &payload["tag"], tag,
                "every turn of one Task takes its one notification"
            );
        }

        let outside = codex_report(
            "turn/completed",
            json!({
                "threadId": "outside-caffold",
                "turn": { "id": "turn-outside", "status": "completed" }
            }),
        )
        .await;
        runtime.handle_terminal_push(&outside, true, None).await;

        let nonterminal = codex_report(
            "turn/completed",
            json!({
                "threadId": "managed",
                "turn": { "id": "turn-running", "status": "inProgress" }
            }),
        )
        .await;
        runtime.handle_terminal_push(&nonterminal, true, None).await;

        let unsafe_turn = codex_report(
            "turn/completed",
            json!({
                "threadId": "managed",
                "turn": { "id": "../unsafe", "status": "completed" }
            }),
        )
        .await;
        runtime.handle_terminal_push(&unsafe_turn, true, None).await;

        let stale_completion = codex_report(
            "turn/completed",
            json!({
                "threadId": "managed",
                "turn": { "id": "turn-stale", "status": "completed" }
            }),
        )
        .await;
        runtime
            .handle_terminal_push(&stale_completion, false, None)
            .await;
        assert!(deliveries.try_recv().is_err());
    }

    #[tokio::test]
    async fn only_changes_beside_the_conversation_reach_viewers_as_task_state() {
        for kind in [
            SessionEventKind::StatusChanged {
                status: ThreadStatus::Idle,
            },
            SessionEventKind::ActivityChanged {
                status: ThreadStatus::Idle,
            },
            SessionEventKind::TitleChanged {
                title: Some("Renamed".to_string()),
            },
            SessionEventKind::SettingsChanged {
                settings: Default::default(),
            },
            SessionEventKind::ContextReported {
                context: agent::ContextUsage {
                    used_tokens: 10,
                    window_tokens: 100,
                },
            },
            SessionEventKind::CommandsReported {
                commands: vec![agent::AgentCommand {
                    name: "compact".to_string(),
                    description: "Free up context".to_string(),
                    argument_hint: None,
                }],
            },
        ] {
            assert!(changes_task_state_only(&kind), "{kind:?}");
        }

        for (method, status) in [
            ("turn/started", "inProgress"),
            ("turn/completed", "completed"),
        ] {
            let event = codex_report(
                method,
                json!({
                    "threadId": "thread_1",
                    "turn": { "id": "turn_1", "status": status }
                }),
            )
            .await;
            assert!(!changes_task_state_only(&event.kind), "{method}");
        }
    }
}
