use super::{NewPrompt, SubmissionError, TaskAgent, TaskRuntime};
use crate::agent::driver::{StartedTurn, TurnAdmission};
use crate::agent::{
    AgentError, Conversation, ConversationItem, PromptImage, ThreadStatus, TurnOptions,
    task_management_tools::TaskTurnSelection,
};
use crate::app::error::ApiError;
use crate::app::tasks::{
    bots, now_ms,
    presence::active_record,
    sessions::{PromptTarget, RequestLease, SessionSnapshot},
    worktrees::managed_prompt_cwd,
};
use crate::task_store::ManagedTask;
use std::path::Path;
use tokio::sync::OwnedMutexGuard;

/// Keep the recipient and its workspace stable through driver acceptance and publication.
pub(in crate::app::tasks) struct ReservedPrompt {
    pub managed: ManagedTask,
    pub cwd: Option<String>,
    _request: RequestLease,
    _mutation: OwnedMutexGuard<()>,
}

pub(in crate::app::tasks) enum PromptSource<'a> {
    Composer {
        options: TurnOptions,
        setup_only: bool,
    },
    Task(&'a TaskTurnSelection),
}

pub(in crate::app::tasks) struct PromptInput<'a> {
    pub text: &'a str,
    pub images: &'a [PromptImage],
    pub source: PromptSource<'a>,
}

pub(in crate::app::tasks) enum SubmittedPrompt {
    New(TurnAdmission),
    Steered {
        turn_id: String,
        user_message: Box<ConversationItem>,
    },
}

impl SubmittedPrompt {
    pub(in crate::app::tasks) fn turn_id(&self) -> &str {
        match self {
            Self::New(result) => result.turn_id(),
            Self::Steered { turn_id, .. } => turn_id,
        }
    }
}

pub(in crate::app::tasks) struct AcceptedPrompt {
    pub queued: bool,
    pub turn_id: String,
    pub user_message_id: String,
    pub applied: Option<TurnOptions>,
    pub revision: Option<u64>,
}

impl TaskRuntime {
    pub(in crate::app::tasks) async fn submit_agent_prompt(
        &self,
        task_id: &str,
        message: &str,
        selection: &TaskTurnSelection,
        mute_completion_push: bool,
    ) -> Result<AcceptedPrompt, SubmissionError> {
        let observed_ms = now_ms();
        let recipient = self.reserve_prompt(task_id).await?;
        self.submit_reserved_agent_prompt(
            recipient,
            message,
            selection,
            mute_completion_push,
            observed_ms,
        )
        .await
    }

    pub(in crate::app::tasks::runtime) async fn submit_reserved_agent_prompt(
        &self,
        recipient: ReservedPrompt,
        message: &str,
        selection: &TaskTurnSelection,
        mute_completion_push: bool,
        observed_ms: u64,
    ) -> Result<AcceptedPrompt, SubmissionError> {
        let task_id = &recipient.managed.task_id;
        let agent = self.prepare_prompt_agent(&recipient.managed).await?;
        let (target, _) = self.prompt_target(&agent, &recipient).await?;

        let submitted = self
            .submit_prompt(
                &recipient,
                &agent,
                target,
                PromptInput {
                    text: message,
                    images: &[],
                    source: PromptSource::Task(selection),
                },
            )
            .await;
        if let Err(SubmissionError::Driver(error)) = &submitted {
            self.recover_connection_error_for(&agent, error).await;
        }

        let submitted = submitted?;
        if mute_completion_push && let SubmittedPrompt::New(admission) = &submitted {
            // A queued input already has its own turn ID, distinct from the running turn.
            self.completion_push_mutes
                .mute(task_id, admission.turn_id());
        }

        Ok(self
            .record_submitted_prompt(&recipient, agent.generation(), submitted, observed_ms)
            .await)
    }

    /// This input is meaningful only to the turn that accepted the original prompt.
    pub(in crate::app::tasks::runtime) async fn steer_agent_prompt(
        &self,
        task: &str,
        turn_id: String,
        text: &str,
    ) -> Result<(), SubmissionError> {
        let observed_ms = now_ms();
        let recipient = self.reserve_prompt(task).await?;
        let agent = self.agent_for(&recipient.managed).await?;
        let current = self
            .sessions
            .with_current_turn(task, |generation, turn| {
                generation == agent.generation() && turn == turn_id
            })
            .await;
        if current != Some(true) {
            return Ok(());
        }

        match steer_prompt(&agent, task, turn_id, text, &[]).await {
            Ok(submitted) => {
                self.record_submitted_prompt(
                    &recipient,
                    agent.generation(),
                    submitted,
                    observed_ms,
                )
                .await;
                Ok(())
            }
            Err(AgentError::TurnGone(_)) => Ok(()),
            Err(error) => {
                self.recover_connection_error_for(&agent, &error).await;
                Err(error.into())
            }
        }
    }

    pub(in crate::app::tasks) async fn reserve_prompt(
        &self,
        task: &str,
    ) -> Result<ReservedPrompt, ApiError> {
        active_record(&self.task_store, task).await?;
        let mutation = self.sessions.reserve_mutation(task).await;
        let request = self.sessions.reserve_request(task).await;
        let managed = active_record(&self.task_store, task).await?;

        let store = self.task_store.clone();
        let id = task.to_owned();
        let worktree = tokio::task::spawn_blocking(move || store.worktree_for_task(&id))
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?
            .map_err(|e| ApiError::Internal(e.to_string()))?;
        let cwd = match bots::fixed_cwd(&self.task_store, self.lifecycle.as_ref(), &managed).await?
        {
            Some(cwd) => Some(cwd),
            None => managed_prompt_cwd(worktree.as_ref())?,
        };

        self.require_workspace_write(&managed).await?;
        Ok(ReservedPrompt {
            managed,
            cwd,
            _request: request,
            _mutation: mutation,
        })
    }

    pub(in crate::app::tasks) async fn prepare_prompt_agent(
        &self,
        managed: &ManagedTask,
    ) -> Result<TaskAgent, ApiError> {
        let agent = if self.prepare_bot_session(managed).await? {
            self.task_agent(&managed.task_id).await?
        } else {
            self.agent_for(managed).await?
        };

        self.sessions
            .restore_managed_composer_settings(
                &managed.task_id,
                &managed.speed,
                managed.permission_mode.as_deref(),
            )
            .await;

        Ok(agent)
    }

    /// Called under the conversation mutation lease, on first access, never at migration.
    pub(in crate::app::tasks) async fn prepare_bot_session(
        &self,
        managed: &ManagedTask,
    ) -> Result<bool, ApiError> {
        let Some(destination) =
            bots::fixed_cwd(&self.task_store, self.lifecycle.as_ref(), managed).await?
        else {
            return Ok(false);
        };

        if managed.run_by.cwd().or(managed.codex_cwd.as_deref()) == Some(&destination) {
            return Ok(false);
        }

        let id = &managed.task_id;
        if self
            .sessions
            .snapshot(id)
            .await
            .is_some_and(|s| s.active_turn_id.is_some())
        {
            return Err(reconnection_conflict());
        }

        let agent = self.agent_for(managed).await?;
        let driver = agent.driver();
        let current = driver
            .prepare_directory_reconnection(id, &destination)
            .await?;

        let busy = |c: &Conversation| {
            matches!(c.status, ThreadStatus::Active { .. }) || c.background_work.is_active()
        };
        if current.as_ref().is_some_and(busy) {
            return Err(reconnection_conflict());
        }

        let confirmed = match current {
            Some(c) if c.cwd == destination && c.status != ThreadStatus::NotLoaded => c,
            _ => {
                driver
                    .move_working_directory(id, &destination, &managed.speed)
                    .await?
            }
        };

        if confirmed.id != *id
            || confirmed.cwd != destination
            || confirmed.status == ThreadStatus::NotLoaded
            || busy(&confirmed)
        {
            return Err(reconnection_conflict());
        }

        let store = self.task_store.clone();
        let expected = managed.clone();
        tokio::task::spawn_blocking(move || {
            store.transaction(|t| t.reconnect_managed_task(&expected, &destination))
        })
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?
        .map_err(|e| ApiError::Internal(e.to_string()))?;

        self.sessions.observe_thread_metadata(confirmed).await;
        Ok(true)
    }

    pub(in crate::app::tasks) async fn prompt_target(
        &self,
        agent: &TaskAgent,
        recipient: &ReservedPrompt,
    ) -> Result<(PromptTarget, Option<SessionSnapshot>), ApiError> {
        let task = &recipient.managed.task_id;
        let target = match self
            .sessions
            .prepare_prompt(&agent.driver(), agent.generation(), task)
            .await
        {
            Ok(target) => target,
            Err(error) => {
                self.recover_connection_error_for(agent, &error).await;
                return Err(error.into());
            }
        };
        let snapshot = self.sessions.snapshot(task).await;
        Ok((
            recipient.workspace_target(target, snapshot.as_ref())?,
            snapshot,
        ))
    }

    pub(in crate::app::tasks) async fn submit_prompt(
        &self,
        recipient: &ReservedPrompt,
        agent: &TaskAgent,
        mut target: PromptTarget,
        input: PromptInput<'_>,
    ) -> Result<SubmittedPrompt, SubmissionError> {
        let task = &recipient.managed.task_id;
        let mut refreshed = false;
        loop {
            let steering = matches!(target, PromptTarget::Steer { .. });
            let result = match target {
                PromptTarget::Steer { turn_id } => {
                    steer_prompt(agent, task, turn_id, input.text, input.images).await
                }
                PromptTarget::Start { cwd } => {
                    let (options, setup_only) = match &input.source {
                        PromptSource::Composer {
                            options,
                            setup_only,
                        } => (options.clone(), *setup_only),
                        PromptSource::Task(selection) => (
                            selection
                                .turn_options(recipient.managed.composer_settings(), agent)
                                .await?,
                            false,
                        ),
                    };

                    let origin =
                        self.observe_continuation_origin(task, agent.generation(), setup_only);
                    let started = self
                        .start_prompt_turn(
                            agent,
                            NewPrompt {
                                task,
                                cwd: &cwd,
                                text: input.text,
                                images: input.images,
                                options: &options,
                            },
                        )
                        .await;
                    self.settle_continuation_origin(
                        task,
                        origin,
                        started.as_ref().ok().map(TurnAdmission::turn_id),
                    );
                    match started {
                        Ok(turn) => Ok(SubmittedPrompt::New(turn)),
                        Err(SubmissionError::Rejected(error)) => return Err(error.into()),
                        Err(SubmissionError::Driver(error)) => Err(error),
                    }
                }
            };

            match result {
                Ok(accepted) => {
                    if steering && matches!(input.source, PromptSource::Composer { .. }) {
                        self.completion_push_mutes.take(task, accepted.turn_id());
                    }
                    return Ok(accepted);
                }
                Err(error)
                    if !refreshed
                        && matches!(
                            (&error, steering),
                            (AgentError::TurnGone(_), true) | (AgentError::TurnRunning(_), false)
                        ) =>
                {
                    self.refresh_prompt_session(agent, task)
                        .await
                        .map_err(ApiError::from)?;
                    (target, _) = self.prompt_target(agent, recipient).await?;
                    refreshed = true;
                }
                Err(error) => return Err(SubmissionError::Driver(error)),
            }
        }
    }

    async fn refresh_prompt_session(
        &self,
        agent: &TaskAgent,
        task: &str,
    ) -> Result<SessionSnapshot, AgentError> {
        let refreshed = self
            .sessions
            .refresh_subscription(&agent.driver(), agent.generation(), task)
            .await;
        if let Err(error) = &refreshed {
            self.recover_connection_error_for(agent, error).await;
        }
        refreshed
    }

    pub(in crate::app::tasks) async fn record_submitted_prompt(
        &self,
        recipient: &ReservedPrompt,
        generation: u64,
        submitted: SubmittedPrompt,
        observed_ms: u64,
    ) -> AcceptedPrompt {
        let task = &recipient.managed.task_id;
        let (turn_id, user_message, applied, revision) = match submitted {
            SubmittedPrompt::New(TurnAdmission::Queued {
                turn_id,
                user_message_id,
                applied,
            }) => {
                return AcceptedPrompt {
                    queued: true,
                    turn_id,
                    user_message_id,
                    applied: Some(applied),
                    revision: None,
                };
            }
            SubmittedPrompt::New(TurnAdmission::Started(started)) => {
                let StartedTurn {
                    turn,
                    user_message,
                    applied,
                } = *started;
                let turn_id = turn.id.clone();
                let revision = self
                    .record_started_prompt(
                        generation,
                        task,
                        recipient.cwd.as_deref(),
                        turn,
                        applied.clone(),
                    )
                    .await;
                (turn_id, user_message, Some(applied), revision)
            }
            SubmittedPrompt::Steered {
                turn_id,
                user_message,
            } => {
                let revision = self
                    .sessions
                    .record_prompt_accepted(generation, task, &turn_id)
                    .await;
                (turn_id, *user_message, None, revision)
            }
        };

        self.publish_prompt(task, &turn_id, &user_message, observed_ms, revision);
        AcceptedPrompt {
            queued: false,
            turn_id,
            user_message_id: user_message.id,
            applied,
            revision,
        }
    }
}

async fn steer_prompt(
    agent: &TaskAgent,
    task: &str,
    turn_id: String,
    text: &str,
    images: &[PromptImage],
) -> Result<SubmittedPrompt, AgentError> {
    let message = agent
        .driver()
        .steer_turn(task, &turn_id, text, images)
        .await?;
    Ok(SubmittedPrompt::Steered {
        turn_id,
        user_message: Box::new(message),
    })
}

impl ReservedPrompt {
    fn workspace_target(
        &self,
        target: PromptTarget,
        snapshot: Option<&SessionSnapshot>,
    ) -> Result<PromptTarget, ApiError> {
        let Some(cwd) = self.cwd.as_deref() else {
            return Ok(target);
        };

        match target {
            PromptTarget::Start { .. } => Ok(PromptTarget::Start { cwd: cwd.to_owned() }),
            PromptTarget::Steer { turn_id }
                if snapshot
                    .and_then(|s| s.active_turn_cwd.as_deref())
                    .is_some_and(|active| same_directory(active, cwd)) =>
            {
                Ok(PromptTarget::Steer { turn_id })
            }
            PromptTarget::Steer { .. } => Err(ApiError::BadRequest {
                code: "worktree_transfer_finishing",
                message: "the isolation turn is still finishing in the original checkout; retry after it completes".into(),
            }),
        }
    }
}

fn reconnection_conflict() -> ApiError {
    ApiError::Conflict {
        code: "bot_workspace_reconnect",
        message: "Could not confirm the bot's idle conversation in this workspace. Try again when the bot is idle.".into(),
    }
}

fn same_directory(left: &str, right: &str) -> bool {
    match (
        Path::new(left).canonicalize().ok(),
        Path::new(right).canonicalize().ok(),
    ) {
        (Some(left), Some(right)) => left == right,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use crate::agent::codex::{CodexThreadClient, CodexThreadError, MockCodexResponse};
    use crate::app::tasks::test_support::{resumed_task, task_state_with_codex_client};
    use crate::fs::RootedFs;
    use crate::task_store::{ManagedTask, RunBy};
    use serde_json::json;

    #[tokio::test]
    async fn a_turn_scoped_prompt_never_follows_a_different_or_finished_turn() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("bot", root.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"current","status":"inProgress","items":[]}}),
            ),
            MockCodexResponse::error(
                "turn/steer",
                CodexThreadError::TurnUnavailable("Turn completed.".into()),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(ManagedTask::new("bot", RunBy::Codex, None, None, None), 1)
            .unwrap();
        let runtime = &state.task_runtime;
        let accepted = runtime
            .submit_agent_prompt("bot", "Prepare", &Default::default(), true)
            .await
            .unwrap();

        runtime
            .steer_agent_prompt("bot", "previous".into(), "Old update")
            .await
            .unwrap();
        runtime
            .steer_agent_prompt("bot", accepted.turn_id, "Current update")
            .await
            .unwrap();

        let requests = client.mock_requests().await;
        assert_eq!(
            requests.iter().map(|(m, _)| m.as_str()).collect::<Vec<_>>(),
            ["thread/resume", "turn/start", "turn/steer"]
        );
        assert_eq!(requests[2].1["expectedTurnId"], "current");
        assert_eq!(requests[2].1["input"][0]["text"], "Current update");
    }
}
