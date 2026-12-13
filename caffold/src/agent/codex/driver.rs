//! Adapt Codex operations to the conversation lifecycle.

use super::{
    CodexApprovalError, CodexThreadClient, CodexTurnOptions, codex_mode_id,
    codex_permission_mode_name, codex_permission_modes, codex_turn_options, service_tier_for_speed,
    speed_from_service_tier,
};
use crate::agent::role::ConversationRole;
use crate::agent::{
    AgentError, ApprovalDecision, Conversation, ConversationItem, Driver, NORMAL_SPEED,
    OpenedConversation, PermissionModes, PromptImage, TurnOptions, TurnPage, TurnRejected,
    TurnState,
    approval::ApprovalResolveError,
    driver::{
        AcceptedTurnOptions, AgreedTurnOptions, StartedConversation, StartedTurn, image_paths,
        submitted_user_message,
    },
};
use serde_json::Value;
use std::collections::BTreeMap;

impl CodexThreadClient {
    pub(crate) fn driver(&self) -> Driver {
        Driver::Codex(self.clone())
    }

    pub(in crate::agent) async fn isolation_source(
        &self,
        task: &str,
    ) -> Result<(String, String), String> {
        let thread = self
            .read_thread(task)
            .await
            .map_err(|error| format!("Caffold could not read the current task: {error}"))?;

        let title = thread
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let preview = thread.preview.trim();
                (!preview.is_empty()).then_some(preview)
            })
            .unwrap_or("task");

        Ok((thread.cwd, title.to_owned()))
    }

    pub(in crate::agent) async fn rename_failed(
        &self,
        task: &str,
        previous: &str,
        error: String,
    ) -> String {
        if let Err(rollback_error) = self.set_thread_name(task, previous).await {
            eprintln!(
                "failed to roll back Codex Task rename after local projection failure: {rollback_error}"
            );
        }
        format!("Caffold renamed Codex but could not persist the Task name: {error}")
    }

    pub(in crate::agent) async fn answer_approval(
        &self,
        id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), ApprovalResolveError> {
        self.resolve_approval(id, decision)
            .await
            .map_err(|e| match e {
                CodexApprovalError::NotFound => ApprovalResolveError::NotFound,
                CodexApprovalError::InvalidDecision => ApprovalResolveError::ResolutionMismatch,
                CodexApprovalError::Transport(error) => ApprovalResolveError::Agent(error.into()),
            })
    }

    pub(in crate::agent) async fn initialize_conversation(
        &self,
        conversation: &mut Conversation,
        name: &str,
        speed: &str,
    ) -> Result<Option<TurnPage>, AgentError> {
        let initialized = self
            .initialize_created_thread(&conversation.id, name, speed)
            .await?;
        *conversation = Conversation::from(&initialized.thread);

        Ok(initialized.initial_turns_page.as_ref().map(TurnPage::from))
    }

    pub(in crate::agent) async fn handoff_source(
        &self,
        task: &str,
    ) -> Result<Option<Conversation>, AgentError> {
        let source = Conversation::from(&self.read_thread(task).await?);

        // An unloaded thread cannot be writing to the checkout.
        Ok(Some(source))
    }

    pub(in crate::agent) async fn accept_options(
        &self,
        options: &TurnOptions,
    ) -> Result<AcceptedTurnOptions, TurnRejected> {
        let codex = codex_turn_options(self, options).await?;

        Ok(AcceptedTurnOptions {
            applied: TurnOptions {
                model: codex.model.clone(),
                effort: codex.effort.clone(),
                speed: speed_from_service_tier(codex.service_tier.as_deref()),
                permission_mode: options.permission_mode.clone(),
            },
            agreed: AgreedTurnOptions::Codex(codex),
        })
    }

    pub(in crate::agent) async fn begin_conversation(
        &self,
        role: ConversationRole,
        cwd: &str,
        agreed: &CodexTurnOptions,
    ) -> Result<StartedConversation, AgentError> {
        let started = self
            .start_thread_for(
                role,
                cwd,
                agreed.permission_mode,
                agreed
                    .service_tier
                    .as_deref()
                    .unwrap_or_else(|| service_tier_for_speed(NORMAL_SPEED)),
            )
            .await?;

        Ok(StartedConversation {
            settings: TurnOptions {
                model: started.model.clone(),
                effort: started.reasoning_effort.clone(),
                speed: started.speed,
                permission_mode: started.permission_mode.map(codex_mode_id),
            },
            conversation: Conversation::from(&started.thread),
        })
    }

    pub(in crate::agent) async fn begin_turn(
        &self,
        conversation_id: &str,
        cwd: &str,
        prompt: &str,
        images: &[PromptImage],
        agreed: &CodexTurnOptions,
        applied: &TurnOptions,
    ) -> Result<StartedTurn, AgentError> {
        let paths = image_paths(images);

        let started = self
            .start_turn(conversation_id, cwd, prompt, &paths, agreed.clone())
            .await?;
        Ok(StartedTurn {
            turn: TurnState::from(&started.turn),
            user_message: submitted_user_message(&started.user_message_id, prompt, &paths),
            applied: applied.clone(),
        })
    }

    pub(in crate::agent) async fn steer_prompt(
        &self,
        conversation_id: &str,
        turn_id: &str,
        prompt: &str,
        images: &[PromptImage],
    ) -> Result<ConversationItem, AgentError> {
        let paths = image_paths(images);

        let steered = self
            .steer_turn(conversation_id, turn_id, prompt, &paths)
            .await?;
        if steered.turn_id != turn_id {
            return Err(AgentError::Failed(format!(
                "Codex steered turn {} when Caffold asked for {turn_id}",
                steered.turn_id
            )));
        }

        Ok(submitted_user_message(
            &steered.user_message_id,
            prompt,
            &paths,
        ))
    }

    pub(in crate::agent) async fn open_for_task(
        &self,
        conversation_id: &str,
        with_turns: bool,
        speed: &str,
    ) -> Result<OpenedConversation, AgentError> {
        let response = self
            .resume_thread_with_page(conversation_id, with_turns, service_tier_for_speed(speed))
            .await?;

        Ok(OpenedConversation {
            conversation: Conversation::from(&response.thread),
            turns_page: response.initial_turns_page.as_ref().map(TurnPage::from),
            cwd: response.cwd,
            settings: read_settings(&response.extra),
        })
    }

    pub(in crate::agent) async fn workspace_modes(
        &self,
        cwd: &str,
    ) -> Result<PermissionModes, AgentError> {
        let (default_mode, options) = codex_permission_modes(self, cwd).await?;

        Ok(PermissionModes {
            default_mode,
            options,
            fixed_when_conversation_starts: false,
        })
    }

    pub(in crate::agent) async fn reconnect_archived_directory(
        &self,
        conversation_id: &str,
        destination: &str,
        speed: &str,
    ) -> Result<Conversation, AgentError> {
        self.unarchive_thread(conversation_id).await?;

        let moved = self
            .move_working_directory(conversation_id, destination, service_tier_for_speed(speed))
            .await;
        let archived = self.archive_thread(conversation_id).await;
        match (moved, archived) {
            (Ok(conversation), Ok(())) => Ok(conversation),
            (Err(error), archived) => {
                if let Err(archive_error) = archived {
                    eprintln!("could not rearchive Codex Task {conversation_id}: {archive_error}");
                }

                Err(error.into())
            }
            (Ok(_), Err(error)) => Err(error.into()),
        }
    }
}

pub(in crate::agent) fn read_settings(settings: &BTreeMap<String, Value>) -> TurnOptions {
    TurnOptions {
        model: settings
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string),
        effort: settings
            .get("reasoningEffort")
            .and_then(Value::as_str)
            .map(str::to_string),
        speed: speed_from_service_tier(settings.get("serviceTier").and_then(Value::as_str)),
        permission_mode: codex_permission_mode_name(settings),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::codex::MockCodexResponse;
    use serde_json::json;

    #[tokio::test]
    async fn an_unclaimed_codex_creation_is_archived() {
        let client =
            CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/archive", json!({}))]);
        client.driver().discard_unclaimed_conversation("new").await;

        let requests = client.mock_requests().await;
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].0, "thread/archive");
        assert_eq!(requests[0].1["threadId"], "new");
    }

    #[tokio::test]
    async fn handoff_reads_the_idle_source_without_loading_turns() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({
                "thread": {
                    "id": "source", "preview": "Source goal", "status": {"type": "idle", "activeFlags": []},
                    "cwd": "/workspace", "createdAt": 1.0, "updatedAt": 1.0, "turns": []
                }
            }),
        )]);

        let source = client
            .driver()
            .handoff_source("source")
            .await
            .unwrap()
            .unwrap();

        assert_eq!(source.id, "source");
        let requests = client.mock_requests().await;
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].0, "thread/read");
        assert_eq!(requests[0].1["includeTurns"], false);
    }

    #[tokio::test]
    async fn handoff_accepts_an_ended_error() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({
                "thread": {
                    "id": "source",
                    "preview": "Source goal",
                    "status": {"type": "systemError", "activeFlags": []},
                    "cwd": "/workspace",
                    "createdAt": 1.0,
                    "updatedAt": 1.0,
                    "turns": []
                }
            }),
        )]);

        let source = client
            .driver()
            .handoff_source("source")
            .await
            .unwrap()
            .unwrap();

        assert_eq!(source.id, "source");
    }

    #[tokio::test]
    async fn handoff_accepts_an_unloaded_codex_thread() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({
                "thread": {
                    "id": "source",
                    "preview": "Source goal",
                    "status": {"type": "notLoaded", "activeFlags": []},
                    "cwd": "/workspace",
                    "createdAt": 1.0,
                    "updatedAt": 1.0,
                    "turns": []
                }
            }),
        )]);

        let source = client
            .driver()
            .handoff_source("source")
            .await
            .unwrap()
            .unwrap();

        assert_eq!(source.id, "source");
    }

    #[tokio::test]
    async fn handoff_refuses_a_running_thread() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({
                "thread": {
                    "id": "source",
                    "preview": "Source goal",
                    "status": {"type": "active", "activeFlags": []},
                    "cwd": "/workspace",
                    "createdAt": 1.0,
                    "updatedAt": 1.0,
                    "turns": []
                }
            }),
        )]);

        let error = client.driver().handoff_source("source").await.unwrap_err();
        assert!(error.to_string().contains("Finish the source Task's work"));
    }

    #[tokio::test]
    async fn a_codex_handoff_releases_the_writer_and_keeps_the_source_thread() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/unsubscribe",
            json!({"status": "unsubscribed"}),
        )]);
        client
            .driver()
            .release_for_handoff("source", "/workspace")
            .await
            .unwrap();

        let requests = client.mock_requests().await;
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].0, "thread/unsubscribe");
        assert_eq!(requests[0].1["threadId"], "source");
    }

    #[test]
    fn reads_speed_from_native_settings() {
        let settings = BTreeMap::from([("serviceTier".into(), Value::from("ultrafast"))]);
        assert_eq!(read_settings(&settings).speed, "ultrafast");

        let settings = BTreeMap::from([("serviceTier".into(), Value::from("default"))]);
        assert_eq!(read_settings(&settings).speed, crate::agent::NORMAL_SPEED);
    }
}
