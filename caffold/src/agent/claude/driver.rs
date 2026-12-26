//! Adapt Claude operations to the conversation lifecycle.

use super::{
    ClaudeClient, ClaudeError, ClaudeTurnOptions, WorkingDirectoryMove, claude_runs_fast,
    claude_speed, claude_turn_options,
};
use crate::agent::approval::ApprovalSource;
use crate::agent::role::ConversationRole;
use crate::agent::{
    AgentError, ApprovalDecision, Conversation, ConversationItem, ItemKind, OpenedConversation,
    PromptImage, ThreadStatus, TurnOptions, TurnRejected, TurnState,
    approval::ApprovalResolveError,
    driver::{
        AcceptedTurnOptions, AgreedTurnOptions, INITIAL_TURNS_PAGE, StartedConversation,
        StartedTurn, image_data_urls, loaded_handoff_source, unknown_writer,
    },
};
use serde_json::Value;
use std::collections::BTreeMap;

/// Claude, and where the Task being asked about works.
///
/// Codex holds a thread's working directory and answers for it. Claude does
/// not: a session is a process, resuming one starts a new process, and the new
/// process works wherever it was started. So a driver for a Claude Task carries
/// where that Task works, which is why the store keeps it — and the config
/// directory its conversation is kept in, `None` for Claude's default.
#[derive(Clone)]
pub(crate) struct ClaudeConversation {
    pub(in crate::agent) client: ClaudeClient,
    pub(in crate::agent) cwd: String,
    pub(in crate::agent) config_dir: Option<String>,
}

impl ClaudeConversation {
    pub(in crate::agent) async fn answer_approval(
        &self,
        task: &str,
        id: &str,
        decision: ApprovalDecision,
        source: ApprovalSource,
    ) -> Result<(), ApprovalResolveError> {
        self.client
            .resolve_approval_from(task, id, decision, source)
            .await
            .map_err(|e| match e {
                ClaudeError::NoSuchApproval(_) => ApprovalResolveError::NotFound,
                ClaudeError::Busy => ApprovalResolveError::Unconfirmed(e.into()),
                error => ApprovalResolveError::Agent(error.into()),
            })
    }

    pub(in crate::agent) async fn handoff_source(
        &self,
        task: &str,
    ) -> Result<Option<Conversation>, AgentError> {
        match self.client.watched_conversation(task).await {
            Some(source) => loaded_handoff_source(source),
            None if self.client.has_unobserved_writer(task).await? => Err(unknown_writer()),
            None => Ok(None),
        }
    }

    pub(in crate::agent) async fn accept_options(
        &self,
        options: &TurnOptions,
    ) -> Result<AcceptedTurnOptions, TurnRejected> {
        let accepted = claude_turn_options(&self.client, options).await?;

        Ok(AcceptedTurnOptions {
            applied: TurnOptions {
                model: accepted.model.clone(),
                effort: accepted.effort.clone(),
                speed: claude_speed(accepted.fast_mode),
                // What was applied is the mode that was chosen. A
                // driver running [`REVIEWED_PERMISSION_MODE`] under one
                // of its own is doing that privately, and a composer
                // told the agent's name for it would show a mode nobody
                // picked.
                permission_mode: options.permission_mode.clone(),
            },
            agreed: AgreedTurnOptions::Claude(accepted),
        })
    }

    pub(in crate::agent) async fn begin_conversation(
        &self,
        role: ConversationRole,
        cwd: &str,
        agreed: &ClaudeTurnOptions,
        applied: &TurnOptions,
    ) -> Result<StartedConversation, AgentError> {
        let conversation = self
            .client
            .start_conversation_for(role, cwd, self.config_dir.as_deref(), agreed)
            .await?;

        Ok(StartedConversation {
            conversation,
            settings: applied.clone(),
        })
    }

    pub(in crate::agent) async fn begin_turn(
        &self,
        conversation_id: &str,
        cwd: &str,
        prompt: &str,
        images: &[PromptImage],
        agreed: &ClaudeTurnOptions,
        applied: &TurnOptions,
    ) -> Result<StartedTurn, AgentError> {
        self.client
            .ensure_prompt_directory(conversation_id, cwd)
            .await?;

        let urls = image_data_urls(images).await?;
        let turn = self
            .client
            .start_turn(conversation_id, prompt, &urls, agreed)
            .await?;

        let user_message = turn
            .items
            .first()
            .filter(|item| matches!(item.kind, ItemKind::UserMessage { .. }))
            .cloned()
            .ok_or_else(|| {
                AgentError::Failed(format!(
                    "Claude began turn {} without identifying its user message",
                    turn.id
                ))
            })?;

        Ok(StartedTurn {
            turn: TurnState::from(&turn),
            user_message,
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
        let urls = image_data_urls(images).await?;

        Ok(self
            .client
            .steer_turn(conversation_id, turn_id, prompt, &urls)
            .await?)
    }

    pub(in crate::agent) async fn open_for_task(
        &self,
        conversation_id: &str,
        with_turns: bool,
        speed: &str,
    ) -> Result<OpenedConversation, AgentError> {
        let options = ClaudeTurnOptions {
            fast_mode: claude_runs_fast(speed),
            ..ClaudeTurnOptions::default()
        };

        let conversation = self
            .client
            .open_conversation(
                conversation_id,
                &self.cwd,
                self.config_dir.as_deref(),
                &options,
            )
            .await?;

        let turns_page = match with_turns {
            true => Some(
                self.client
                    .read_turns(
                        conversation_id,
                        &self.cwd,
                        self.config_dir.as_deref(),
                        None,
                        INITIAL_TURNS_PAGE,
                    )
                    .await?,
            ),
            false => None,
        };

        Ok(OpenedConversation {
            settings: read_settings(&self.client.settings_of(conversation_id).await),
            cwd: conversation.cwd.clone(),
            conversation,
            turns_page,
        })
    }

    pub(in crate::agent) async fn move_directory(
        &self,
        conversation_id: &str,
        destination: &str,
    ) -> Result<Conversation, AgentError> {
        match self
            .client
            .move_working_directory(conversation_id, destination)
            .await?
        {
            WorkingDirectoryMove::Moved => {}
            WorkingDirectoryMove::TurnRunning => {
                return Err(AgentError::TurnRunning(
                    "Finish the running Task before reconnecting its folder.".to_string(),
                ));
            }
        }

        self.client
            .watched_conversation(conversation_id)
            .await
            .ok_or_else(|| {
                AgentError::Failed(
                    "Claude's conversation disappeared during reconnection.".to_string(),
                )
            })
    }

    pub(in crate::agent) async fn reconnect_archived_directory(
        &self,
        conversation_id: &str,
        destination: &str,
    ) -> Result<Conversation, AgentError> {
        let prepared = self
            .client
            .prepare_directory_reconnection(
                conversation_id,
                &self.cwd,
                self.config_dir.as_deref(),
                destination,
            )
            .await?;

        if matches!(prepared.status, ThreadStatus::Active { .. }) {
            return Err(AgentError::TurnRunning(
                "Finish the running Task before reconnecting its folder.".into(),
            ));
        }

        let conversation = self.move_directory(conversation_id, destination).await?;
        self.client.close_conversation(conversation_id).await?;
        Ok(conversation)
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
        speed: claude_speed(
            settings
                .get("fastMode")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        ),
        permission_mode: settings
            .get("permissionMode")
            .and_then(Value::as_str)
            .map(str::to_string),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_speed_from_native_settings() {
        let settings = BTreeMap::from([("fastMode".into(), Value::from(true))]);

        assert_eq!(read_settings(&settings).speed, "fast");

        let settings = BTreeMap::from([("fastMode".into(), Value::from(false))]);
        assert_eq!(read_settings(&settings).speed, crate::agent::NORMAL_SPEED);
    }
}
