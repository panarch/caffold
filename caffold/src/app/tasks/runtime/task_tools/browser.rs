use super::TaskRuntime;
use crate::{
    agent::{AgentError, browser_tools::BrowserCall},
    app::{
        browser_use::{Delivery, Outcome},
        tasks::{bots, runtime::SubmissionError, sent_by_agent::SentByAgent},
    },
};
use uuid::Uuid;

impl TaskRuntime {
    pub(in crate::app::tasks::runtime) async fn execute_browser_tool(
        &self,
        task: &str,
        call: BrowserCall,
    ) -> Result<String, String> {
        // Keep profile attachment and input-request registration paired with
        // their cleanup and result notification if the MCP client disconnects.
        let runtime = self.clone();
        let task = task.to_owned();
        tokio::spawn(async move { runtime.run_browser_tool(&task, call).await })
            .await
            .map_err(|_| "Browser operation interrupted.".to_owned())?
    }

    async fn run_browser_tool(&self, task: &str, call: BrowserCall) -> Result<String, String> {
        let managed = self
            .managed_task(task)
            .await?
            .ok_or("Caffold does not manage this Task.")?;
        if managed.archived_at_ms.is_some() {
            return Err("This Task is archived.".into());
        }

        let browser = self
            .browser
            .as_ref()
            .ok_or("Browser tools are unavailable.")?;
        let first_setup =
            matches!(call, BrowserCall::Setup | BrowserCall::Prepare(_)) && !browser.prepared(task);
        let bot_id = bots::bot_id(&self.task_store, task)
            .await
            .map_err(|error| error.to_string())?;
        let outcome = browser.execute(task, bot_id.as_deref(), call).await;

        if self
            .managed_task(task)
            .await?
            .is_none_or(|task| task.archived_at_ms.is_some())
        {
            browser.retire(task).await;
            return Err("This Task is no longer active.".into());
        }

        // The session can be prepared even if attaching its profile fails.
        if first_setup
            && browser.prepared(task)
            && let Some(snapshot) = self.sessions.record_local_state_change(task).await
        {
            self.announce_task_state(task, snapshot);
        }

        let (result, notice) = outcome.map_err(|e| e.to_string())?;
        if let Some(request) = notice {
            let runtime = self.clone();
            tokio::spawn(async move {
                let status = request.result().await;
                let receipt = runtime
                    .send_browser_result(&request.task, request.id, status)
                    .await;
                request.delivered(receipt);
            });
        }

        Ok(result)
    }

    async fn send_browser_result(&self, task: &str, id: Uuid, status: Outcome) -> Delivery {
        let sender = SentByAgent::BrowserSecretResult {
            request_id: id.to_string(),
            status,
        };
        let message = sender.prompt(status.message());

        match self
            .submit_agent_prompt(task, &message, &Default::default(), false)
            .await
        {
            Ok(accepted) => Delivery::Accepted {
                turn_id: accepted.turn_id,
                message_id: accepted.user_message_id,
            },
            Err(SubmissionError::Driver(
                AgentError::TimedOut(_) | AgentError::Unreachable(_) | AgentError::Failed(_),
            )) => Delivery::Unconfirmed,
            Err(_) => Delivery::Rejected,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        agent::{
            SessionEvent, SessionEventKind, ThreadStatus,
            codex::{CodexThreadClient, CodexThreadError, MockCodexResponse},
        },
        app::tasks::{
            sent_by_agent::SentPrompt,
            test_support::{resumed_task, task_state_with_codex_client},
        },
        fs::RootedFs,
        task_store::{ManagedTask, RunBy},
    };
    use serde_json::json;

    #[tokio::test]
    async fn browser_results_start_and_steer_the_same_task_without_recording_a_human_order() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("browser-task", root.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({
                    "turn": { "id": "browser-turn", "status": "inProgress", "items": [] }
                }),
            ),
            MockCodexResponse::ok("turn/steer", json!({ "turnId": "browser-turn" })),
        ]);

        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new("browser-task", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();

        let id = Uuid::new_v4();
        let received = state
            .task_runtime
            .send_browser_result("browser-task", id, Outcome::Applied)
            .await;
        assert!(
            matches!(received, Delivery::Accepted { turn_id, .. } if turn_id == "browser-turn")
        );

        let calls = client.mock_requests().await;
        let sent = calls.iter().find(|(m, _)| m == "turn/start").unwrap().1["input"][0]["text"]
            .as_str()
            .unwrap();
        let original = SentPrompt::read(sent).unwrap();
        assert_eq!(original.body, Outcome::Applied.message());
        assert_eq!(json!(original)["requestId"], id.to_string());
        assert_eq!(json!(original)["status"], "applied");

        state
            .task_sessions
            .apply_session_event_with_outcome(
                1,
                &SessionEvent {
                    thread_id: "browser-task".into(),
                    kind: SessionEventKind::StatusChanged {
                        status: ThreadStatus::Active {
                            active_flags: vec![],
                        },
                    },
                },
            )
            .await;

        let steered = state
            .task_runtime
            .send_browser_result("browser-task", Uuid::new_v4(), Outcome::Incomplete)
            .await;
        assert!(matches!(steered, Delivery::Accepted { turn_id, .. } if turn_id == "browser-turn"));

        let calls = client.mock_requests().await;
        assert_eq!(calls.iter().filter(|(m, _)| m == "turn/steer").count(), 1);
        assert!(
            state
                .task_store
                .recent_prompts("browser-task")
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn browser_result_lost_ack_stays_unconfirmed_without_retry_or_history_lookup() {
        let root = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("browser-task", root.path())),
            MockCodexResponse::error(
                "turn/start",
                CodexThreadError::RequestTimeout {
                    method: "turn/start",
                    request_id: 1,
                    timeout_ms: 1,
                },
            ),
        ]);

        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new("browser-task", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();

        let receipt = state
            .task_runtime
            .send_browser_result("browser-task", id, Outcome::Expired)
            .await;
        assert!(matches!(receipt, Delivery::Unconfirmed));

        let calls = client.mock_requests().await;
        assert_eq!(calls.iter().filter(|(m, _)| m == "turn/start").count(), 1);
        assert!(!calls.iter().any(|(m, _)| m == "thread/turns/list"));
    }
}
