mod submission;

use crate::agent::driver::TurnAdmission;
use crate::agent::{AgentError, ConversationItem, PromptImage, TurnOptions, TurnState};
use crate::app::error::ApiError;
use crate::app::tasks::{composer_settings, events::accepted_user_message_event};
use crate::task_store::{ComposerSettings, ManagedTask};
pub(super) use submission::ReservedPrompt;
pub(in crate::app::tasks) use submission::{PromptInput, PromptSource};

use super::{TaskAgent, TaskRuntime};

pub(in crate::app::tasks) struct NewPrompt<'a> {
    pub task: &'a str,
    pub cwd: &'a str,
    pub text: &'a str,
    pub images: &'a [PromptImage],
    pub options: &'a TurnOptions,
}

#[derive(Debug, thiserror::Error)]
pub(in crate::app::tasks) enum SubmissionError {
    #[error(transparent)]
    Rejected(#[from] ApiError),
    #[error(transparent)]
    Driver(#[from] AgentError),
}

impl From<SubmissionError> for ApiError {
    fn from(error: SubmissionError) -> Self {
        match error {
            SubmissionError::Rejected(error) => error,
            SubmissionError::Driver(error) => error.into(),
        }
    }
}

impl TaskRuntime {
    pub(in crate::app::tasks) async fn start_prompt_turn(
        &self,
        agent: &TaskAgent,
        prompt: NewPrompt<'_>,
    ) -> Result<TurnAdmission, SubmissionError> {
        let lifecycle = self
            .lifecycle
            .as_ref()
            .ok_or_else(|| ApiError::Internal("Caffold task lifecycle is unavailable.".into()))?;
        lifecycle
            .workspace_access(prompt.task, prompt.cwd)
            .await
            .require_write()
            .map_err(|message| ApiError::Conflict {
                code: "task_workspace_read_only",
                message,
            })?;

        let driver = agent.driver();
        let accepted = driver
            .accept_turn_options(prompt.options)
            .await
            .map_err(ApiError::from)?;
        Ok(driver
            .start_turn(
                prompt.task,
                prompt.cwd,
                prompt.text,
                prompt.images,
                &accepted,
            )
            .await?)
    }

    pub(in crate::app::tasks) async fn record_started_prompt(
        &self,
        generation: u64,
        task: &str,
        cwd: Option<&str>,
        turn: TurnState,
        applied: TurnOptions,
    ) -> Option<u64> {
        let revision = self
            .sessions
            .record_turn_started(generation, task, cwd, turn, applied)
            .await;
        if let Some(snapshot) = self.sessions.snapshot(task).await {
            if let Err(error) = self
                .persist_composer_settings(
                    task,
                    ComposerSettings {
                        model: snapshot.model.clone(),
                        reasoning_effort: snapshot.reasoning_effort.clone(),
                        speed: snapshot.speed.clone(),
                        permission_mode: snapshot.permission_mode.clone(),
                    },
                )
                .await
            {
                eprintln!(
                    "failed to persist composer settings for started turn on thread {task}: {error:?}"
                );
            }
            // The provider may have reported the turn's end before its receipt.
            if revision.is_some() {
                self.announce_task_state(task, snapshot);
            }
        }
        revision
    }

    pub(in crate::app::tasks) async fn persist_composer_settings(
        &self,
        task: &str,
        settings: ComposerSettings,
    ) -> Result<Option<ManagedTask>, ApiError> {
        let persisted = composer_settings::persist_started_turn_composer_settings(
            self.task_store.clone(),
            task,
            settings,
        )
        .await?;
        if let (Some(lifecycle), Some(section)) = (
            &self.lifecycle,
            persisted.as_ref().and_then(|saved| saved.section.as_ref()),
        ) {
            lifecycle.announce_section_composer_settings(section);
        }
        Ok(persisted.map(|saved| saved.thread))
    }

    pub(in crate::app::tasks) fn publish_prompt(
        &self,
        task: &str,
        turn_id: &str,
        message: &ConversationItem,
        observed_ms: u64,
        revision: Option<u64>,
    ) {
        self.events.publish_accepted_submission(
            accepted_user_message_event(task, turn_id, message, observed_ms),
            revision,
        );
    }
}
