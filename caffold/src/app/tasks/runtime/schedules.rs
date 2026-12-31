//! Drive due prompts from server time, independently of live views and push subscriptions.
use super::{SubmissionError, TaskRuntime};
use crate::{
    agent::AgentError,
    app::{
        error::ApiError,
        tasks::{
            schedules::{Schedules, instant},
            sent_by_agent::SentByAgent,
        },
    },
    task_store::{BotSchedule, BotScheduleRun},
};
use chrono::Utc;
use std::{collections::HashSet, time::Duration};
use tokio::task::JoinSet;
use uuid::Uuid;

impl TaskRuntime {
    pub(super) fn start_schedules(&self) {
        let Some(lifecycle) = &self.lifecycle else {
            return;
        };
        let schedules = lifecycle.schedules();
        let mut shutdown = self.shutdown.subscribe();
        let runtime = self.clone();
        tokio::spawn(async move {
            let mut pending = HashSet::new();
            let mut deliveries = JoinSet::new();
            loop {
                let reader = schedules.clone();
                let due = tokio::task::spawn_blocking(move || reader.due(now()));
                let result = tokio::select! {
                    _ = shutdown.recv() => return,
                    result = due => result,
                };
                match result {
                    Ok(Ok(rows)) => {
                        for (row, task) in rows {
                            let key = (row.schedule_id.clone(), row.next_run_at);
                            if !pending.insert(key.clone()) {
                                continue;
                            }
                            let driver = runtime.clone();
                            let schedules = schedules.clone();
                            deliveries.spawn(async move {
                                if let Err(e) =
                                    driver.deliver_schedule(schedules, row, task, now).await
                                {
                                    eprintln!("Could not process schedule {}: {e}", key.0);
                                }
                                key
                            });
                        }
                    }
                    _ => eprintln!("Unable to read due schedules."),
                }

                // Re-align after sleep or suspension instead of replaying missed timer ticks.
                let delay = Duration::from_millis((60_000 - now().rem_euclid(60_000)) as u64);
                let sleep = tokio::time::sleep(delay);
                tokio::pin!(sleep);
                loop {
                    tokio::select! {
                        _ = shutdown.recv() => return,
                        _ = &mut sleep => break,
                        result = deliveries.join_next(), if !deliveries.is_empty() => {
                            if let Some(Ok(key)) = result {
                                pending.remove(&key);
                            }
                        }
                    }
                }
            }
        });
    }

    async fn deliver_schedule(
        &self,
        schedules: Schedules,
        row: BotSchedule,
        task: String,
        clock: fn() -> i64,
    ) -> Result<(), String> {
        let recipient = self.reserve_prompt(&task).await;
        let writer = schedules.clone();
        let (row, claim) = tokio::task::spawn_blocking(move || {
            let claim = writer.claim(&row, &task, clock);
            (row, claim)
        })
        .await
        .map_err(|e| e.to_string())?;
        let Some((attempted_at, time_zone)) = claim? else {
            return Ok(());
        };
        let scheduled_at = row.next_run_at.expect("claimed occurrence");

        let submitted = match recipient {
            Err(error) => Err(SubmissionError::Rejected(error)),
            Ok(recipient) => {
                let prompt = SentByAgent::SchedulePrompt {
                    schedule_id: row.schedule_id.clone(),
                    name: row.name,
                    scheduled_at: instant(scheduled_at),
                    attempted_at: instant(attempted_at),
                    time_zone,
                }
                .prompt(&row.prompt);
                self.submit_reserved_agent_prompt(
                    recipient,
                    &prompt,
                    &Default::default(),
                    true,
                    attempted_at as u64,
                )
                .await
            }
        };

        let (result, reason) = match submitted {
            Ok(_) => ("accepted", None),
            Err(error) => {
                let result = match &error {
                    SubmissionError::Driver(
                        AgentError::TimedOut(_)
                        | AgentError::Unreachable(_)
                        | AgentError::Failed(_),
                    ) => "unconfirmed",
                    _ => "rejected",
                };
                let message = ApiError::from(error).into_error_body().message;
                (result, (!message.trim().is_empty()).then_some(message))
            }
        };

        let run = BotScheduleRun {
            run_id: Uuid::now_v7().to_string(),
            schedule_id: row.schedule_id,
            scheduled_at,
            attempted_at,
            result: result.into(),
            reason,
        };
        tokio::task::spawn_blocking(move || schedules.record(&run))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }
}

fn now() -> i64 {
    Utc::now().timestamp_millis()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{
        claude::ClaudeClient,
        codex::{CodexThreadClient, CodexThreadError, MockCodexResponse},
        grok::GrokClient,
    };
    use crate::app::tasks::TaskState;
    use crate::app::tasks::{
        bots,
        live::TaskLiveSource,
        sent_by_agent::SentPrompt,
        test_support::{resumed_task, task_state_with_codex_client},
    };
    use crate::fs::RootedFs;
    use crate::task_store::{ManagedTask, RunBy, TaskStore};
    use futures_util::StreamExt;
    use serde_json::{Value, json};
    use std::sync::Arc;
    use tokio::{runtime::Builder, sync::broadcast};

    #[test]
    fn reopened_store_submits_without_windows_and_checks_again_on_the_next_minute() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("tasks.redb");
        let bot = Uuid::now_v7().to_string();
        let other = Uuid::now_v7().to_string();
        let cwd = root
            .path()
            .canonicalize()
            .unwrap()
            .join("workspaces")
            .join(&bot);
        std::fs::create_dir_all(&cwd).unwrap();
        let mut pm = ManagedTask::new("pm", RunBy::Codex, None, None, None);
        pm.codex_cwd = Some(cwd.display().to_string());
        let first = BotSchedule {
            previous_schedule_id: None,
            issue_id: None,
            bot_id: bot.clone(),
            schedule_id: Uuid::now_v7().to_string(),
            name: "Daily".into(),
            prompt: "Check builds".into(),
            dtstart: "20000101T000000Z".into(),
            rrule: None,
            next_run_at: Some(946684800000),
        };
        let second = BotSchedule {
            bot_id: other.clone(),
            schedule_id: Uuid::now_v7().to_string(),
            ..first.clone()
        };
        TaskStore::redb(&path)
            .unwrap()
            .transaction(|t| {
                t.insert_managed_task(&pm)?;
                t.insert_bot(&bot, "pm")?;
                let mut offline = ManagedTask::new("offline", RunBy::Codex, None, None, None);
                offline.codex_cwd = Some(cwd.with_file_name(&other).display().to_string());
                t.insert_managed_task(&offline)?;
                t.insert_bot(&other, "offline")?;
                t.insert_schedule(&first)?;
                t.insert_schedule(&second)
            })
            .unwrap();

        let runtime = Builder::new_current_thread()
            .enable_all()
            .start_paused(true)
            .build()
            .unwrap();

        let (third, run) = runtime.block_on(async {
            let state = TaskState::new(
                Arc::new(RootedFs::new(root.path()).unwrap()),
                String::new(),
                broadcast::channel(16).0,
                TaskStore::redb(&path).unwrap(),
                root.path().join("worktrees"),
                ClaudeClient::mock().0,
                GrokClient::unreachable(),
            )
            .unwrap();
            let client = CodexThreadClient::mock(vec![
                MockCodexResponse::ok("thread/resume", resumed_task("pm", &cwd)),
                MockCodexResponse::error(
                    "turn/start",
                    CodexThreadError::Protocol(
                        "Missing turn ID.\nCannot verify acceptance.".into(),
                    ),
                ),
            ]);
            state
                .task_runtime
                .install_test_client(1, client.clone())
                .await;

            // Keep one recipient busy across the next tick. The other bot's two
            // receipts signal the initial scan and the scan after the minute boundary.
            let busy = state.task_sessions.reserve_mutation("pm").await;
            state.task_runtime.start_schedules();
            let run = wait_for_run(&state.task_store, &second).await;
            assert_eq!(run.result, "rejected");
            assert_eq!(
                run.reason.as_deref(),
                Some("The workspace directory is unavailable.")
            );

            let third = BotSchedule {
                schedule_id: Uuid::now_v7().to_string(),
                ..second.clone()
            };
            state
                .task_store
                .transaction(|t| t.insert_schedule(&third))
                .unwrap();
            tokio::time::advance(Duration::from_secs(61)).await;
            assert_eq!(
                wait_for_run(&state.task_store, &third).await.result,
                "rejected"
            );
            assert_eq!(
                state
                    .task_store
                    .read(|t| t.current_schedules(&bot))
                    .unwrap(),
                std::slice::from_ref(&first)
            );

            drop(busy);
            let run = wait_for_run(&state.task_store, &first).await;
            assert_eq!(run.result, "unconfirmed", "{run:?}");
            assert_eq!(
                run.reason.as_deref(),
                Some(
                    "Codex app-server protocol error: Missing turn ID.\nCannot verify acceptance."
                )
            );
            assert_eq!(run.scheduled_at, 946684800000);
            assert!(run.attempted_at > run.scheduled_at);
            assert!(state.lifecycle.schedules().due(now()).unwrap().is_empty());

            state.shutdown.send(()).unwrap();
            tokio::time::timeout(Duration::from_secs(5), state.shutdown.closed())
                .await
                .unwrap();
            assert_eq!(
                client
                    .mock_requests()
                    .await
                    .iter()
                    .filter(|(method, _)| method == "turn/start")
                    .count(),
                1
            );

            (third, run)
        });

        // A receipt can be visible while its blocking writer still holds the store.
        // Shut down the runtime to wait for that writer before reopening the file.
        drop(runtime);

        let reopened = TaskStore::redb(&path).unwrap();
        assert!(
            reopened
                .read(|t| t.due_schedules(now()))
                .unwrap()
                .is_empty()
        );
        let runs = reopened
            .read(|t| {
                t.schedule_runs(
                    &[first.schedule_id, second.schedule_id, third.schedule_id],
                    None,
                    4,
                )
            })
            .unwrap();
        assert_eq!(runs.len(), 3);
        let saved = runs.iter().find(|r| r.run_id == run.run_id).unwrap();
        assert_eq!(saved.reason, run.reason);
    }

    #[tokio::test]
    async fn steering_a_user_turn_keeps_its_alerts_and_a_refused_submission_stays_ended() {
        let root = tempfile::tempdir().unwrap();
        let bot = Uuid::now_v7().to_string();
        let cwd = root.path().join(".caffold-test/workspaces").join(&bot);
        let mut running = resumed_task("pm", &cwd);
        running["thread"]["status"] = json!({"type":"active","activeFlags":[]});
        running["initialTurnsPage"]["data"] =
            json!([{"id":"user","items":[],"status":"inProgress"}]);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", running),
            MockCodexResponse::ok("turn/steer", json!({"turnId":"user"})),
            MockCodexResponse::error(
                "turn/steer",
                CodexThreadError::ThreadUnavailable("removed".into()),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let mut pm = ManagedTask::new("pm", RunBy::Codex, None, None, None);
        pm.codex_cwd = Some(
            state
                .lifecycle
                .new_workspace_directory(&bot)
                .unwrap()
                .display()
                .to_string(),
        );
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&pm)?;
                t.insert_bot(&bot, "pm")
            })
            .unwrap();

        let service = state.lifecycle.schedules();
        let runtime = &state.task_runtime;
        for (result, reason) in [
            ("accepted", None),
            (
                "rejected",
                Some("Codex app-server thread is unavailable: removed"),
            ),
        ] {
            let row = BotSchedule {
                previous_schedule_id: None,
                issue_id: None,
                bot_id: bot.clone(),
                schedule_id: Uuid::now_v7().to_string(),
                name: "Morning".into(),
                prompt: "Read the report".into(),
                dtstart: "20000101T000000Z".into(),
                rrule: None,
                next_run_at: Some(946684800000),
            };
            state
                .task_store
                .transaction(|t| t.insert_schedule(&row))
                .unwrap();

            runtime
                .deliver_schedule(service.clone(), row.clone(), "pm".into(), now)
                .await
                .unwrap();
            let attempt = wait_for_run(&state.task_store, &row).await;
            assert_eq!(attempt.result, result);
            assert_eq!(attempt.reason.as_deref(), reason);

            let history: Value = serde_json::from_str(
                &runtime
                    .execute_mcp_tool("pm", "list_schedule_runs", json!({}))
                    .await
                    .unwrap(),
            )
            .unwrap();
            let receipt = history["runs"]
                .as_array()
                .unwrap()
                .iter()
                .find(|run| run["runId"] == attempt.run_id)
                .unwrap();
            assert!(receipt["schedule"].get("prompt").is_none());
            assert_eq!(receipt["result"], result);
            assert_eq!(receipt["reason"], json!(reason));
            assert!(!runtime.completion_push_mutes.take("pm", "user"));
            assert!(service.due(now()).unwrap().is_empty());
        }
        let requests = client.mock_requests().await;
        assert_eq!(
            requests
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume", "turn/steer", "turn/steer"]
        );
    }

    #[tokio::test]
    async fn a_lost_submission_response_keeps_the_driver_message_without_resubmitting() {
        for failure in [
            CodexThreadError::RequestTimeout {
                method: "turn/start",
                request_id: 15,
                timeout_ms: 30000,
            },
            CodexThreadError::ProcessUnavailable,
        ] {
            let root = tempfile::tempdir().unwrap();
            let bot = Uuid::now_v7().to_string();
            let cwd = root.path().join(".caffold-test/workspaces").join(&bot);
            let message = failure.to_string();
            let client = CodexThreadClient::mock(vec![
                MockCodexResponse::ok("thread/resume", resumed_task("pm", &cwd)),
                MockCodexResponse::error("turn/start", failure),
            ]);
            let state =
                task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone())
                    .await;

            let mut pm = ManagedTask::new("pm", RunBy::Codex, None, None, None);
            pm.codex_cwd = Some(
                state
                    .lifecycle
                    .new_workspace_directory(&bot)
                    .unwrap()
                    .display()
                    .to_string(),
            );
            let row = BotSchedule {
                previous_schedule_id: None,
                issue_id: None,
                bot_id: bot.clone(),
                schedule_id: Uuid::now_v7().to_string(),
                name: "Morning".into(),
                prompt: "Check builds".into(),
                dtstart: "20000101T000000Z".into(),
                rrule: None,
                next_run_at: Some(946684800000),
            };
            state
                .task_store
                .transaction(|t| {
                    t.insert_managed_task(&pm)?;
                    t.insert_bot(&bot, "pm")?;
                    t.insert_schedule(&row)
                })
                .unwrap();

            let schedules = state.lifecycle.schedules();
            state
                .task_runtime
                .deliver_schedule(schedules.clone(), row.clone(), "pm".into(), now)
                .await
                .unwrap();
            let run = wait_for_run(&state.task_store, &row).await;
            assert_eq!(run.result, "unconfirmed");
            assert_eq!(run.reason, Some(message));
            assert!(schedules.due(now()).unwrap().is_empty());
            assert_eq!(
                client
                    .mock_requests()
                    .await
                    .iter()
                    .filter(|(method, _)| method == "turn/start")
                    .count(),
                1
            );
        }
    }

    #[tokio::test]
    async fn a_schedule_can_be_the_first_request_after_offline_migration() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().canonicalize().unwrap().join(".caffold-test");
        let bot = Uuid::now_v7().to_string();
        let workspace = Uuid::now_v7().to_string();
        let old = data.join("bots").join(&bot);
        let target = data.join("workspaces").join(&workspace);

        let previous = resumed_task("pm", &old);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({"thread": previous["thread"]})),
            MockCodexResponse::ok("thread/resume", previous),
            MockCodexResponse::ok("thread/settings/update", json!({})),
            MockCodexResponse::ok("thread/resume", resumed_task("pm", &target)),
            MockCodexResponse::ok("thread/resume", resumed_task("pm", &target)),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"scheduled","status":"inProgress","items":[]}}),
            ),
        ]);

        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("plan"), "morning").unwrap();

        let mut pm = ManagedTask::new("pm", RunBy::Codex, None, None, None);
        pm.codex_cwd = Some(old.display().to_string());
        let schedule = BotSchedule {
            previous_schedule_id: None,
            issue_id: None,
            bot_id: bot.clone(),
            schedule_id: Uuid::now_v7().to_string(),
            name: "Morning".into(),
            prompt: "Check builds".into(),
            dtstart: "20000101T000000Z".into(),
            rrule: None,
            next_run_at: Some(946684800000),
        };

        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&pm)?;
                t.insert_workspace(&workspace, "Shared")?;
                t.register_bot(&bot, "pm", &workspace)?;
                t.insert_schedule(&schedule)
            })
            .unwrap();

        bots::move_legacy_directories(&state.task_store, &data).unwrap();
        assert!(client.mock_requests().await.is_empty());
        assert_eq!(
            std::fs::read_to_string(target.join("plan")).unwrap(),
            "morning"
        );
        assert_eq!(
            state.task_store.get("pm").unwrap().unwrap().codex_cwd,
            pm.codex_cwd
        );

        let service = state.lifecycle.schedules();
        let (row, task) = service.due(now()).unwrap().pop().unwrap();
        for _ in 0..2 {
            state
                .task_runtime
                .deliver_schedule(service.clone(), row.clone(), task.clone(), now)
                .await
                .unwrap();
        }

        let receipt = wait_for_run(&state.task_store, &row).await;
        assert_eq!(receipt.result, "accepted", "{receipt:?}");

        let requests = client.mock_requests().await;
        assert_eq!(
            requests
                .iter()
                .filter(|(method, _)| method == "thread/settings/update")
                .count(),
            1
        );
        assert_eq!(
            requests
                .iter()
                .filter(|(method, _)| method == "turn/start")
                .count(),
            1
        );
        assert_eq!(requests.last().unwrap().1["threadId"], "pm");

        assert_eq!(
            state
                .task_store
                .get("pm")
                .unwrap()
                .unwrap()
                .codex_cwd
                .as_deref(),
            target.to_str()
        );
        assert!(std::fs::read_dir(old).unwrap().next().is_none());
    }

    #[tokio::test]
    async fn scheduled_input_preserves_prompt_and_times_through_mcp_live_and_history() {
        let root = tempfile::tempdir().unwrap();
        let bot = Uuid::now_v7().to_string();
        let cwd = root.path().join(".caffold-test/workspaces").join(&bot);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("pm", &cwd)),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"scheduled","status":"inProgress","items":[]}}),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let mut pm = ManagedTask::new("pm", RunBy::Codex, None, None, None);
        pm.codex_cwd = Some(
            state
                .lifecycle
                .new_workspace_directory(&bot)
                .unwrap()
                .display()
                .to_string(),
        );
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&pm)?;
                t.insert_bot(&bot, "pm")?;
                t.insert_managed_task(&ManagedTask::new("regular", RunBy::Codex, None, None, None))
            })
            .unwrap();

        let source = TaskLiveSource::new(&state);
        let mut live = Box::pin(source.workspace_schedule_list(bot.clone()));
        let mut other = Box::pin(source.workspace_schedule_list(bot.clone()));
        let mut calendar = Box::pin(source.schedule_calendar());
        let empty = live.next().await.unwrap();
        assert_eq!(empty["payload"]["schedules"], json!([]));
        assert_eq!(other.next().await.unwrap(), empty);
        let runtime = &state.task_runtime;
        // A refresh with unchanged data must not queue another empty snapshot.
        state.task_list_events.refresh_bot_schedules();

        for name in [
            "create_schedule",
            "list_schedules",
            "read_schedule",
            "replace_schedule",
            "cancel_schedule",
            "list_schedule_runs",
        ] {
            assert!(
                runtime
                    .execute_mcp_tool("regular", name, json!({}))
                    .await
                    .unwrap_err()
                    .contains("Only bots")
            );
        }

        let body = "  Check this\n\n  keep whitespace  ";
        let input = json!({"name":"CLI \"check\"","prompt":body,"dtstart":"TZID=Asia/Seoul:20991216T090000"});
        let saved: Value = serde_json::from_str(
            &runtime
                .execute_mcp_tool("pm", "create_schedule", input)
                .await
                .unwrap(),
        )
        .unwrap();
        let list = live.next().await.unwrap();
        assert_eq!(list["type"], "workspace-schedule-list-snapshot");
        assert!(list["payload"]["schedules"][0].get("prompt").is_none());
        assert_eq!(other.next().await.unwrap(), list);
        assert_eq!(
            Box::pin(source.workspace_schedule_list(bot.clone()))
                .next()
                .await
                .unwrap(),
            list
        );
        assert_eq!(saved["nextRunAt"], "2099-12-16T00:00:00Z");
        let invalidated = calendar.next().await.unwrap();
        assert_eq!(invalidated["type"], "schedule-calendar-invalidated");

        let service = state.lifecycle.schedules();
        fn clock() -> i64 {
            chrono::DateTime::parse_from_rfc3339("2099-12-16T00:03:00Z")
                .unwrap()
                .timestamp_millis()
        }

        let (row, task) = service.due(clock()).unwrap().pop().unwrap();
        runtime
            .deliver_schedule(service.clone(), row.clone(), task.clone(), clock)
            .await
            .unwrap();
        runtime
            .deliver_schedule(service.clone(), row, task, clock)
            .await
            .unwrap();
        assert!(service.due(clock()).unwrap().is_empty());
        assert_eq!(live.next().await.unwrap(), empty);
        assert_eq!(other.next().await.unwrap(), empty);

        assert_eq!(calendar.next().await.unwrap(), invalidated);

        let requests = client.mock_requests().await;
        let calls = requests
            .iter()
            .filter(|(method, _)| method == "turn/start")
            .collect::<Vec<_>>();
        assert_eq!(calls.len(), 1);
        let prompt = SentPrompt::read(calls[0].1["input"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(prompt.body, body);
        let header = serde_json::to_value(prompt.sender).unwrap();
        assert_eq!(
            header,
            json!({"type":"schedule-prompt","scheduleId":saved["scheduleId"],"name":"CLI \"check\"","timeZone":"Asia/Seoul","scheduledAt":saved["nextRunAt"],"attemptedAt":"2099-12-16T00:03:00Z"})
        );

        assert!(runtime.completion_push_mutes.take("pm", "scheduled"));
        let history: Value = serde_json::from_str(
            &runtime
                .execute_mcp_tool("pm", "list_schedule_runs", json!({}))
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(history["runs"].as_array().unwrap().len(), 1);
        let receipt = &history["runs"][0];
        assert_eq!(receipt["result"], "accepted");
        assert_eq!(receipt["scheduledAt"], header["scheduledAt"]);
        assert_eq!(receipt["attemptedAt"], header["attemptedAt"]);
        assert!(receipt["schedule"].get("prompt").is_none());

        // A receipt can be saved well after its claim was announced.
        let late = BotScheduleRun {
            run_id: Uuid::now_v7().to_string(),
            schedule_id: saved["scheduleId"].as_str().unwrap().into(),
            scheduled_at: clock(),
            attempted_at: clock(),
            result: "accepted".into(),
            reason: None,
        };
        service.record(&late).unwrap();
        assert_eq!(calendar.next().await.unwrap(), invalidated);

        state.shutdown.send(()).unwrap();
        assert!(live.next().await.is_none());
        assert!(other.next().await.is_none());
        assert!(calendar.next().await.is_none());
    }

    async fn wait_for_run(store: &TaskStore, row: &BotSchedule) -> BotScheduleRun {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            tokio::task::yield_now().await;
            let mut runs = store
                .read(|t| t.schedule_runs(std::slice::from_ref(&row.schedule_id), None, 2))
                .unwrap();
            if let Some(run) = runs.pop() {
                assert!(runs.is_empty());
                return run;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "missing receipt for {}",
                row.schedule_id
            );
        }
    }
}
