//! Adapt Grok operations to the conversation lifecycle.

use super::{GrokClient, GrokError, GrokTurnOptions, grok_turn_options};
use crate::agent::role::ConversationRole;
use crate::agent::{
    AgentError, ApprovalDecision, Conversation, ConversationItem, ItemKind, NORMAL_SPEED,
    OpenedConversation, PromptImage, TurnOptions, TurnRejected, TurnState,
    approval::ApprovalResolveError,
    driver::{
        AcceptedTurnOptions, AgreedTurnOptions, INITIAL_TURNS_PAGE, StartedConversation,
        StartedTurn, image_data_urls, loaded_handoff_source, unknown_writer,
    },
};
use serde_json::Value;
use std::collections::BTreeMap;

impl GrokClient {
    pub(in crate::agent) async fn isolation_source(
        &self,
        task: &str,
        title: &str,
    ) -> Result<(String, String), String> {
        let source = self
            .working_directory(task)
            .await
            .map_err(|error| format!("Caffold could not read the current task: {error}"))?;

        let name = title.trim();
        Ok((
            source,
            if name.is_empty() { "task" } else { name }.to_string(),
        ))
    }

    pub(in crate::agent) async fn finish_isolation(
        &self,
        task: &str,
        destination: Option<&str>,
    ) -> Result<(), String> {
        let Some(path) = destination else {
            return Ok(());
        };

        self.plan_switch(task, path).await.map_err(|error| {
            format!(
                "Caffold prepared the worktree at `{path}` but could not \
                 write down the move there: {error} Reopen the Task to continue in \
                 the worktree."
            )
        })
    }

    pub(in crate::agent) async fn rename_failed(
        &self,
        task: &str,
        previous: &str,
        error: String,
    ) -> String {
        if let Err(rollback_error) = self.rename_conversation(task, previous).await {
            eprintln!(
                "failed to roll back Grok Task rename after local projection failure: {rollback_error}"
            );
        }
        format!("Caffold renamed Grok but could not persist the Task name: {error}")
    }

    pub(in crate::agent) async fn answer_approval(
        &self,
        task: &str,
        id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), ApprovalResolveError> {
        self.resolve_approval(task, id, decision)
            .await
            .map_err(|e| match e {
                GrokError::NoSuchApproval(_) => ApprovalResolveError::NotFound,
                error => ApprovalResolveError::Agent(error.into()),
            })
    }

    pub(in crate::agent) async fn handoff_source(
        &self,
        task: &str,
    ) -> Result<Option<Conversation>, AgentError> {
        let source = self
            .watched_conversation(task)
            .await
            .ok_or_else(unknown_writer)?;
        loaded_handoff_source(source)
    }

    pub(in crate::agent) async fn accept_options(
        &self,
        options: &TurnOptions,
    ) -> Result<AcceptedTurnOptions, TurnRejected> {
        let accepted = grok_turn_options(self, options).await?;

        Ok(AcceptedTurnOptions {
            applied: TurnOptions {
                model: accepted.model.clone(),
                effort: accepted.effort.clone(),
                // Grok has no faster tier; a request for speed is
                // answered with the ordinary one, and the person is
                // told what they got.
                speed: NORMAL_SPEED.to_string(),
                permission_mode: options.permission_mode.clone(),
            },
            agreed: AgreedTurnOptions::Grok(accepted),
        })
    }

    pub(in crate::agent) async fn begin_conversation(
        &self,
        role: ConversationRole,
        cwd: &str,
        agreed: &GrokTurnOptions,
        applied: &TurnOptions,
    ) -> Result<StartedConversation, AgentError> {
        let conversation = self.start_conversation_for(role, cwd, agreed).await?;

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
        agreed: &GrokTurnOptions,
        applied: &TurnOptions,
    ) -> Result<StartedTurn, AgentError> {
        let urls = image_data_urls(images).await?;

        let turn = self
            .start_turn(conversation_id, cwd, prompt, &urls, agreed)
            .await?;
        let user_message = turn
            .items
            .first()
            .filter(|item| matches!(item.kind, ItemKind::UserMessage { .. }))
            .cloned()
            .ok_or_else(|| {
                AgentError::Failed(format!(
                    "Grok began turn {} without identifying its user message",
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
            .steer_turn(conversation_id, turn_id, prompt, &urls)
            .await?)
    }

    pub(in crate::agent) async fn open_for_task(
        &self,
        conversation_id: &str,
        with_turns: bool,
    ) -> Result<OpenedConversation, AgentError> {
        let conversation = self.open_conversation(conversation_id).await?;

        let turns_page = match with_turns {
            true => Some(
                self.read_turns(conversation_id, None, INITIAL_TURNS_PAGE)
                    .await?,
            ),
            false => None,
        };

        Ok(OpenedConversation {
            settings: read_settings(&self.settings_of(conversation_id).await),
            cwd: conversation.cwd.clone(),
            conversation,
            turns_page,
        })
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
        speed: NORMAL_SPEED.to_string(),
        permission_mode: settings
            .get("permissionMode")
            .and_then(Value::as_str)
            .map(str::to_string),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_missing_leader_observation_cannot_release_a_checkout() {
        let data = tempfile::tempdir().unwrap();
        let (client, _bridge) = GrokClient::mock(data.path());

        let error = client.driver().handoff_source("source").await.unwrap_err();

        assert!(error.to_string().contains("wait for its live status"));
    }
}
