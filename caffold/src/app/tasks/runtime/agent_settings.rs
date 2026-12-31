//! An idle conversation shares its mutation reservation with prompts until the
//! agent confirms the choice, the Task row is saved and viewers are notified.

use super::{TaskRuntime, managed_or_session_cwd, prompt::ReservedPrompt};
use crate::{
    agent::{ThreadStatus, TurnOptions, driver::SettingsChange},
    app::{
        error::ApiError,
        tasks::{
            bots,
            sessions::{SessionLifecycle, SessionSnapshot},
        },
    },
    task_store::{ComposerSettings, TaskStore},
};
use tokio::task::spawn_blocking;

impl TaskRuntime {
    pub(in crate::app::tasks) async fn reserve_setting(
        &self,
        task: &str,
        bot_id: Option<&str>,
    ) -> Result<ReservedPrompt, ApiError> {
        let recipient = self.reserve_prompt(task).await?;
        if bots::bot_id(&self.task_store, task).await?.as_deref() != bot_id {
            return Err(settings_conflict());
        }
        Ok(recipient)
    }

    pub(in crate::app::tasks) async fn apply_setting(
        &self,
        recipient: ReservedPrompt,
        change: SettingsChange,
    ) -> Result<(u64, TurnOptions), ApiError> {
        let task = &recipient.managed.task_id;
        let agent = self.agent_for(&recipient.managed).await?;
        let snapshot = self
            .sessions
            .snapshot(task)
            .await
            .ok_or_else(settings_conflict)?;
        let cwd = managed_or_session_cwd(recipient.cwd.as_deref(), Some(&snapshot))?;

        if !idle_session(&snapshot, task, &cwd, agent.generation()) || self.has_approval(task).await
        {
            return Err(ApiError::Conflict {
                code: "task_not_idle",
                message: "Open the conversation and wait for it to become idle.".into(),
            });
        }

        if change.needs_reviewer() && !self.reviewer_offer().available {
            return Err(ApiError::BadRequest {
                code: "reviewer_unavailable",
                message: "Configure the approval model first.".into(),
            });
        }

        let mut settings = snapshot.composer_settings(&recipient.managed);
        let change = agent
            .driver()
            .update_settings(task, &cwd, &settings, change)
            .await?;

        change.apply_to(&mut settings);
        save_settings(self.task_store.clone(), task, &settings).await?;

        let updated = self
            .sessions
            .record_setting(task, snapshot.generation, settings.clone())
            .await
            .ok_or_else(settings_conflict)?;

        let revision = updated.revision;
        self.announce_task_state(task, updated);

        Ok((revision, settings))
    }
}

fn idle_session(snapshot: &SessionSnapshot, task: &str, cwd: &str, generation: u64) -> bool {
    let Some(conversation) = &snapshot.conversation else {
        return false;
    };

    snapshot.lifecycle == SessionLifecycle::Subscribed
        && snapshot.generation == generation
        && snapshot.active_turn_id.is_none()
        && conversation.id == task
        && conversation.cwd == cwd
        && conversation.status == ThreadStatus::Idle
        && !conversation.background_work.is_active()
}

async fn save_settings(
    store: TaskStore,
    task: &str,
    settings: &TurnOptions,
) -> Result<(), ApiError> {
    let id = task.to_owned();
    let selected = ComposerSettings {
        model: settings.model.clone(),
        reasoning_effort: settings.effort.clone(),
        speed: settings.speed.clone(),
        permission_mode: settings.permission_mode.clone(),
    };

    spawn_blocking(move || {
        store.transaction(|tables| tables.update_managed_task_composer_settings(&id, &selected))
    })
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?
    .map_err(|e| ApiError::Internal(e.to_string()))?
    .ok_or_else(settings_conflict)?;

    Ok(())
}

pub(in crate::app::tasks) fn settings_conflict() -> ApiError {
    ApiError::Conflict {
        code: "task_settings_changed",
        message: "The conversation settings changed. Check the latest settings before continuing."
            .into(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{
        agent::codex::{CodexThreadClient, MockCodexResponse, decode_server_request},
        app::tasks::test_support::{
            manage_test_thread, resumed_task, task_state_with_agents, task_state_with_codex_client,
        },
        fs::RootedFs,
    };
    use serde_json::{Value, from_str, json};

    #[tokio::test]
    async fn changing_settings_never_opens_a_closed_session() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, "worker", root.path()).await;
        let error = state
            .task_runtime
            .execute_mcp_tool(
                "worker",
                "update_task_agent_settings",
                json!({"taskId":"worker", "speed":"priority"}),
            )
            .await
            .unwrap_err();
        assert!(error.contains("task_directory_unavailable"), "{error}");
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn pending_approval_blocks_settings_even_on_an_idle_session() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task("worker", root.path()),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, "worker", root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, "worker")
            .await
            .unwrap();
        let request = decode_server_request(
            json!(1),
            "item/commandExecution/requestApproval",
            json!({
                "threadId":"worker","turnId":"turn","command":"cargo test","cwd":root.path(),
                "reason":"Run tests","availableDecisions":["accept","decline"]
            }),
        )
        .unwrap();
        state
            .task_runtime
            .handle_codex_request(&client, 1, request)
            .await;
        assert!(state.task_runtime.has_approval("worker").await);

        let error = state
            .task_runtime
            .execute_mcp_tool(
                "worker",
                "update_task_agent_settings",
                json!({"taskId":"worker", "permissionMode":"approveForMe"}),
            )
            .await
            .unwrap_err();
        assert!(error.contains("task_not_idle"), "{error}");
        assert_eq!(client.mock_requests().await.len(), 1);
    }

    #[tokio::test]
    async fn permission_change_reaches_the_agent_without_a_turn() {
        let root = tempfile::tempdir().unwrap();
        let (state, runner) = task_state_with_agents(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        manage_test_thread(&state, "caller", root.path()).await;
        let runtime = &state.task_runtime;
        let created = runtime.execute_mcp_tool("caller", "create_task", json!({
            "cwd":root.path(), "title":"Review", "provider":"claude", "permissionMode":"default"
        })).await.unwrap();
        let created: Value = from_str(&created).unwrap();
        let id = created["taskId"].as_str().unwrap();

        let reply = runtime
            .execute_mcp_tool(
                "caller",
                "update_task_agent_settings",
                json!({"taskId":id, "permissionMode":"acceptEdits"}),
            )
            .await
            .unwrap();
        let reply: Value = from_str(&reply).unwrap();
        assert_eq!(reply["appliedSettings"]["permissionMode"], "acceptEdits");
        assert_eq!(
            state
                .task_store
                .get(id)
                .unwrap()
                .unwrap()
                .permission_mode
                .as_deref(),
            Some("acceptEdits")
        );
        assert!(runner.heard(id).await.iter().any(|frame| frame["request"]
            == json!({
                "subtype":"set_permission_mode","mode":"acceptEdits",
            })));
        assert!(runner.prompts(id).await.is_empty());
    }
}
