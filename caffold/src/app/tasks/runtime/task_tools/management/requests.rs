use crate::agent::AgentError;
use crate::agent::task_management_tools::{ConversationTarget, TaskPrompt};
use crate::app::error::ApiError;
use crate::app::tasks::{bot_path, bots, task_path};
use crate::app::tasks::{
    runtime::{SubmissionError, TaskRuntime},
    sent_by_agent::{Sender, SentByAgent},
};
use serde_json::{Value, json};
use uuid::Uuid;

impl TaskRuntime {
    pub(super) async fn submit_task_request(
        &self,
        caller: String,
        prompt: TaskPrompt,
    ) -> Result<Value, String> {
        let TaskPrompt {
            target,
            prompt,
            reply_to,
            mute_completion_push,
            selection,
        } = prompt;
        let sender = match bots::bot_id(&self.task_store, &caller)
            .await
            .map_err(|e| e.to_string())?
        {
            Some(id) => Sender::Bot(id),
            None => Sender::Task(caller),
        };

        let (task_id, mut response) = match target {
            ConversationTarget::Task(id) => {
                bots::require_regular(&self.task_store, &id)
                    .await
                    .map_err(|e| e.to_string())?;
                let response = json!({"taskId": id, "taskPath": task_path(&id)});
                (id, response)
            }
            ConversationTarget::Bot(id) => {
                let task_id = bots::task_id(&self.task_store, &id)
                    .await
                    .map_err(|e| e.to_string())?;
                (task_id, json!({"botId": id, "botPath": bot_path(&id)}))
            }
        };

        let request_id = Uuid::new_v4().to_string();
        response["requestId"] = json!(request_id);
        let (field, id) = sender.field();
        response[field] = json!(id);
        let message = SentByAgent::TaskPrompt {
            sender,
            request_id,
            reply_to: reply_to.clone(),
        }
        .prompt(&prompt);

        let result = self
            .submit_agent_prompt(&task_id, &message, &selection, mute_completion_push)
            .await;
        if let Some(parent) = reply_to {
            response["replyTo"] = json!(parent);
        }
        match result {
            Ok(accepted) => {
                response["turnId"] = json!(accepted.turn_id);
                response["userMessageId"] = json!(accepted.user_message_id);
                response["steered"] = json!(accepted.applied.is_none());
                if accepted.queued {
                    response["queued"] = json!(true);
                } else if let Some(settings) = accepted.applied {
                    response["appliedSettings"] = json!(settings);
                }
                return Ok(response);
            }
            Err(SubmissionError::Driver(
                error @ (AgentError::Unreachable(_) | AgentError::TimedOut(_)),
            )) => {
                response["code"] = json!("submission_unconfirmed");
                response["message"] = json!(error.to_string());
            }
            Err(error) => {
                let error = ApiError::from(error).into_error_body();
                response["code"] = json!(error.code);
                response["message"] = json!(error.message);
            }
        }
        Err(response.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::codex::{CodexThreadClient, CodexThreadError, MockCodexResponse};
    use crate::agent::{SessionEvent, SessionEventKind, ThreadStatus};
    use crate::app::tasks::test_support::{resumed_task, task_state_with_codex_client};
    use crate::fs::RootedFs;
    use crate::task_store::{ManagedTask, RunBy};

    #[tokio::test]
    async fn task_messages_return_native_ids_and_keep_the_authenticated_sender() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("worker", root.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"work-turn","status":"inProgress","items":[]}}),
            ),
            MockCodexResponse::ok("turn/steer", json!({"turnId":"work-turn"})),
            MockCodexResponse::ok("turn/steer", json!({"turnId":"work-turn"})),
            MockCodexResponse::ok("thread/resume", resumed_task("requester", root.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"report-turn","status":"inProgress","items":[]}}),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new("requester", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        state
            .task_store
            .claim(
                ManagedTask::new("worker", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_section_at_top("project", "")?;
                tables.place_managed_task_at_top("worker", "project")
            })
            .unwrap();

        let sent = state
            .task_runtime
            .execute_mcp_tool(
                "requester",
                "send_task_prompt",
                json!({"taskId":"worker","prompt":"Report the version.", "permissionMode":"askForApproval"}),
            )
            .await
            .unwrap();
        let sent: Value = serde_json::from_str(&sent).unwrap();
        assert_eq!(sent["turnId"], "work-turn");
        assert_eq!(sent["fromTaskId"], "requester");
        assert_eq!(sent["steered"], false);
        let mutes = &state.task_runtime.completion_push_mutes;
        assert!(!mutes.take("worker", "work-turn"));
        assert_eq!(sent["appliedSettings"]["permissionMode"], "askForApproval");
        let section = state
            .task_store
            .read(|tables| tables.managed_section("project"))
            .unwrap()
            .unwrap();
        assert_eq!(
            section
                .last_composer_settings
                .unwrap()
                .settings
                .permission_mode
                .as_deref(),
            Some("askForApproval")
        );
        let id = sent["requestId"].as_str().unwrap();
        assert!(sent["userMessageId"].is_string());
        assert!(
            state
                .task_store
                .recent_prompts("worker")
                .unwrap()
                .is_empty()
        );
        let calls = client.mock_requests().await;
        let input = &calls
            .iter()
            .find(|(method, _)| method == "turn/start")
            .unwrap()
            .1["input"][0]["text"];
        assert_eq!(
            input.as_str().unwrap(),
            format!(
                r#"```caffold
type = "task-prompt"
fromTaskId = "requester"
requestId = "{id}"
```

Report the version."#
            )
        );

        let worker = state
            .task_runtime
            .execute_mcp_tool("requester", "get_task", json!({"taskId":"worker"}))
            .await
            .unwrap();
        let worker: Value = serde_json::from_str(&worker).unwrap();
        assert_eq!(worker["activeTurn"]["id"], "work-turn");

        state
            .task_sessions
            .apply_session_event_with_outcome(
                1,
                &SessionEvent {
                    thread_id: "worker".into(),
                    kind: SessionEventKind::StatusChanged {
                        status: ThreadStatus::Active {
                            active_flags: vec![],
                        },
                    },
                },
            )
            .await;
        let automatic = state
            .task_runtime
            .execute_mcp_tool(
                "requester",
                "send_task_prompt",
                json!({
                    "taskId": "worker", "prompt": "Include compatibility details.",
                    "muteCompletionPush": true,
                    "model": "not-a-model", "effort": "other", "speed": "other", "permissionMode":"also-ignored"
                }),
            )
            .await
            .unwrap();
        let automatic: Value = serde_json::from_str(&automatic).unwrap();
        assert_eq!(automatic["steered"], true);
        assert_eq!(automatic["turnId"], "work-turn");
        assert!(!mutes.take("worker", "work-turn"));
        assert!(automatic.get("appliedSettings").is_none());
        let unchanged = state
            .task_store
            .read(|tables| tables.managed_task("worker"))
            .unwrap()
            .unwrap();
        let applied = &sent["appliedSettings"];
        assert_eq!(json!(unchanged.model), applied["model"]);
        assert_eq!(json!(unchanged.reasoning_effort), applied["effort"]);
        assert_eq!(json!(unchanged.speed), applied["speed"]);
        assert_eq!(unchanged.permission_mode.as_deref(), Some("askForApproval"));

        let steered = state
            .task_runtime
            .execute_mcp_tool(
                "requester",
                "send_task_prompt",
                json!({
                    "taskId": "worker", "prompt": "Include the version date.",
                    "model": "also-ignored"
                }),
            )
            .await
            .unwrap();
        let steered: Value = serde_json::from_str(&steered).unwrap();
        assert_eq!(steered["steered"], true);
        assert_eq!(steered["turnId"], "work-turn");
        assert!(steered.get("appliedSettings").is_none());

        let reply = state
            .task_runtime
            .execute_mcp_tool(
                "worker",
                "send_task_prompt",
                json!({"taskId":"requester","prompt":"Version 4.7","replyTo":id,"muteCompletionPush":false}),
            )
            .await
            .unwrap();
        let reply: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(reply["replyTo"], id);
        assert_eq!(reply["turnId"], "report-turn");
        assert!(!mutes.take("requester", "report-turn"));
        assert!(
            state
                .task_store
                .recent_prompts("requester")
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn a_reply_uses_the_original_bot_id_and_only_resumes_its_conversation() {
        let root = tempfile::tempdir().unwrap();
        let bot_id = Uuid::now_v7().to_string();
        let cwd = root.path().join(".caffold-test/bots").join(&bot_id);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("original", &cwd)),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"report","status":"inProgress","items":[]}}),
            ),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let path = state.lifecycle.new_workspace_directory(&bot_id).unwrap();
        let mut original = ManagedTask::new("original", RunBy::Codex, None, None, None);
        original.codex_cwd = Some(path.to_string_lossy().into_owned());
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_task(&ManagedTask::new(
                    "worker",
                    RunBy::Codex,
                    None,
                    None,
                    None,
                ))?;
                tables.insert_managed_task(&original)?;
                tables.insert_bot(&bot_id, "original")
            })
            .unwrap();

        let result = state
            .task_runtime
            .execute_mcp_tool(
                "worker",
                "send_bot_prompt",
                json!({"botId":bot_id,"prompt":"Version checked.","replyTo":"release-request","muteCompletionPush":false}),
            )
            .await
            .unwrap();
        let receipt: Value = serde_json::from_str(&result).unwrap();
        assert_eq!(receipt["fromTaskId"], "worker");
        assert_eq!(receipt["botId"], bot_id);
        assert_eq!(receipt["botPath"], format!("/bots/{bot_id}"));
        assert_eq!(receipt["turnId"], "report");
        assert!(
            !state
                .task_runtime
                .completion_push_mutes
                .take("original", "report")
        );
        assert_eq!(receipt["replyTo"], "release-request");
        assert!(receipt.get("taskId").is_none());
        assert!(receipt.get("fromBotId").is_none());
    }

    #[tokio::test]
    async fn a_bot_addresses_another_bot_and_a_late_reply_fails_after_the_sender_is_deleted() {
        let root = tempfile::tempdir().unwrap();
        let sender = Uuid::now_v7().to_string();
        let receiver = Uuid::now_v7().to_string();
        let cwd = root.path().join(".caffold-test/bots").join(&receiver);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("reviewer", &cwd)),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"review","status":"inProgress","items":[]}}),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let mut coordinator = ManagedTask::new("coordinator", RunBy::Codex, None, None, None);
        let mut reviewer = ManagedTask::new("reviewer", RunBy::Codex, None, None, None);
        let first = state.lifecycle.new_workspace_directory(&sender).unwrap();
        let second = state.lifecycle.new_workspace_directory(&receiver).unwrap();
        coordinator.codex_cwd = Some(first.to_string_lossy().into_owned());
        reviewer.codex_cwd = Some(second.to_string_lossy().into_owned());
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&coordinator)?;
                t.insert_bot(&sender, "coordinator")?;
                t.insert_managed_task(&reviewer)?;
                t.insert_bot(&receiver, "reviewer")
            })
            .unwrap();

        let sent = state
            .task_runtime
            .execute_mcp_tool(
                "coordinator",
                "send_bot_prompt",
                json!({"botId":receiver,"prompt":"Review the release."}),
            )
            .await
            .unwrap();
        let receipt: Value = serde_json::from_str(&sent).unwrap();
        assert_eq!(receipt["fromBotId"], sender);
        assert!(
            !state
                .task_runtime
                .completion_push_mutes
                .take("reviewer", "review")
        );
        assert_eq!(receipt["botId"], receiver);
        assert!(receipt.get("fromTaskId").is_none());
        assert!(receipt.get("taskId").is_none());
        let request = receipt["requestId"].as_str().unwrap();
        let calls = client.mock_requests().await;
        let started = &calls
            .iter()
            .find(|(method, _)| method == "turn/start")
            .unwrap()
            .1;
        assert_eq!(started["threadId"], "reviewer");
        let input = started["input"][0]["text"].as_str().unwrap();
        assert!(input.contains(&format!(r#"fromBotId = "{sender}""#)));
        assert!(input.contains(&format!(r#"requestId = "{request}""#)));
        assert!(!input.contains("fromTaskId"));

        state
            .task_store
            .transaction(|t| {
                assert!(t.delete_bot(&sender)?);
                assert!(t.delete_active_managed_task("coordinator")?);
                Ok(())
            })
            .unwrap();
        let late = state
            .task_runtime
            .execute_mcp_tool(
                "reviewer",
                "send_bot_prompt",
                json!({"botId":sender,"prompt":"Done.","replyTo":request}),
            )
            .await
            .unwrap_err();
        assert!(late.contains("Bot not found"), "{late}");
        assert_eq!(client.mock_requests().await, calls);
    }

    #[tokio::test]
    async fn a_task_can_address_itself_with_a_reference_from_its_conversation() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("caller", root.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"report","status":"inProgress"}}),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new("caller", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();

        let reply = state
            .task_runtime
            .execute_mcp_tool(
                "caller",
                "send_task_prompt",
                json!({
                    "taskId":"caller", "prompt":"The build passed.", "replyTo":"earlier-request"
                }),
            )
            .await
            .unwrap();
        let reply: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(reply["fromTaskId"], "caller");
        assert_eq!(reply["taskId"], "caller");
        assert_eq!(reply["replyTo"], "earlier-request");
        let calls = client.mock_requests().await;
        let message = calls.last().unwrap().1["input"][0]["text"]
            .as_str()
            .unwrap();
        let request = reply["requestId"].as_str().unwrap();
        assert_eq!(
            message,
            format!(
                r#"```caffold
type = "task-prompt"
fromTaskId = "caller"
requestId = "{request}"
replyTo = "earlier-request"
```

The build passed."#
            )
        );
    }

    #[tokio::test]
    async fn a_steer_rejected_after_completion_delivers_the_prompt_once_in_a_new_turn() {
        let root = tempfile::tempdir().unwrap();
        let mut running = resumed_task("worker", root.path());
        running["thread"]["status"] = json!({"type":"active","activeFlags":[]});
        running["initialTurnsPage"]["data"] =
            json!([{"id":"ending","items":[],"status":"inProgress"}]);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", running),
            MockCodexResponse::error(
                "turn/steer",
                CodexThreadError::TurnUnavailable("Turn completed.".into()),
            ),
            MockCodexResponse::ok("thread/resume", resumed_task("worker", root.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"next","status":"inProgress"}}),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new("worker", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();

        let answer = state
            .task_runtime
            .execute_mcp_tool(
                "worker",
                "send_task_prompt",
                json!({
                    "taskId": "worker",
                    "prompt": "Include the release date.",
                    "muteCompletionPush": true
                }),
            )
            .await
            .unwrap();
        let response: Value = serde_json::from_str(&answer).unwrap();
        assert_eq!(response["turnId"], "next");
        let mutes = &state.task_runtime.completion_push_mutes;
        assert!(!mutes.take("worker", "ending"));
        assert!(mutes.take("worker", "next"));
        assert_eq!(response["steered"], false);
        let calls = client.mock_requests().await;
        assert_eq!(
            calls
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume", "turn/steer", "thread/resume", "turn/start"]
        );
    }

    #[tokio::test]
    async fn a_lost_native_acknowledgement_returns_the_message_reference_without_resending() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("worker", root.path())),
            MockCodexResponse::error(
                "turn/start",
                CodexThreadError::RequestTimeout {
                    method: "turn/start",
                    request_id: 1,
                    timeout_ms: 1000,
                },
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new("caller", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        state
            .task_store
            .claim(
                ManagedTask::new("worker", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();

        let error = state
            .task_runtime
            .execute_mcp_tool(
                "caller",
                "send_task_prompt",
                json!({"taskId":"worker", "prompt":"Report the version."}),
            )
            .await
            .unwrap_err();
        let response: Value = serde_json::from_str(&error).unwrap();
        assert_eq!(response["code"], "submission_unconfirmed");
        let id = response["requestId"].as_str().unwrap();
        assert_eq!(response["fromTaskId"], "caller");
        assert_eq!(response["taskId"], "worker");
        let attempts = client.mock_requests().await;
        let mut starts = attempts.iter().filter(|(method, _)| method == "turn/start");
        let input = &starts.next().unwrap().1["input"][0]["text"];
        assert!(input.as_str().unwrap().contains(id));
        assert!(starts.next().is_none());
    }

    #[tokio::test]
    async fn a_disconnect_during_steer_leaves_delivery_unconfirmed() {
        let root = tempfile::tempdir().unwrap();
        let mut running = resumed_task("worker", root.path());
        running["thread"]["status"] = json!({"type":"active","activeFlags":[]});
        running["initialTurnsPage"]["data"] =
            json!([{"id":"current","items":[],"status":"inProgress"}]);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", running),
            MockCodexResponse::error("turn/steer", CodexThreadError::ProcessUnavailable),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new("worker", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();

        let error = state
            .task_runtime
            .execute_mcp_tool(
                "worker",
                "send_task_prompt",
                json!({"taskId":"worker","prompt":"Include the release date."}),
            )
            .await
            .unwrap_err();
        let response: Value = serde_json::from_str(&error).unwrap();
        assert_eq!(response["code"], "submission_unconfirmed");
        assert_eq!(response["message"], "Codex app-server is unavailable.");
        let requests = client.mock_requests().await;
        let methods: Vec<_> = requests.iter().map(|(method, _)| method.as_str()).collect();
        assert_eq!(methods, ["thread/resume", "turn/steer"]);
    }
}
