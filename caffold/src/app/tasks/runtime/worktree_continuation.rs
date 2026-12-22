use std::{collections::HashMap, path::PathBuf};

use serde::Serialize;
use tokio::sync::OwnedMutexGuard;
use uuid::Uuid;

use super::TaskRuntime;
use super::prompt::{NewPrompt, SubmissionError};
use crate::agent::driver::{StartedTurn, TurnAdmission};
use crate::agent::http_mcp::IsolateCurrentTaskArguments;
use crate::agent::{AgentError, TurnOptions, TurnState, TurnStatus};
use crate::app::error::ApiError;
use crate::app::tasks::events::now_ms;
use crate::app::tasks::lifecycle::TaskLifecycle;
use crate::app::tasks::presence::active_record;
use crate::app::tasks::sent_by_agent::SentByAgent;
use crate::app::tasks::sessions::PromptTarget;
use crate::app::tasks::worktrees::{IsolateOutcome, managed_prompt_cwd};

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(in crate::app::tasks) enum WorktreeContinuationStatus {
    Pending,
    Failed { message: String },
}

/// A follow-up keeps the Task reserved until the driver reports its preparation outcome.
pub(super) struct WorktreeIsolation<'a> {
    runtime: &'a TaskRuntime,
    task: &'a str,
    reservation: Option<(Uuid, OwnedMutexGuard<()>)>,
}

#[derive(Default)]
pub(super) struct WorktreeContinuations {
    origins: HashMap<String, ContinuationOrigin>,
    pending: HashMap<String, Continuation>,
    failures: HashMap<String, String>,
}

struct ContinuationOrigin {
    id: Uuid,
    generation: u64,
    setup_only: bool,
    accepted_turn: Option<String>,
}

struct Continuation {
    id: Uuid,
    generation: u64,
    turn_id: String,
    prompt: String,
    phase: ContinuationPhase,
}

enum ContinuationPhase {
    Isolating { turn_completed: bool },
    WaitingForTurn { worktree_id: String },
    Ready { worktree_id: String },
    Starting,
}

enum ContinuationEvent<'a> {
    WorktreePrepared(&'a str),
    TurnCompleted,
    Claim,
}

enum ContinuationTransition {
    Unchanged,
    Prepared,
    Ready,
    Claimed { prompt: String },
}

impl TaskRuntime {
    pub(super) async fn reserve_worktree_isolation<'a>(
        &'a self,
        task: &'a str,
        origin: Option<Uuid>,
        prompt: Option<String>,
    ) -> Result<WorktreeIsolation<'a>, String> {
        let reservation = if let Some(prompt) = prompt {
            let mutation = self.sessions.reserve_mutation(task).await;
            let registration = self.register_continuation(task, origin, prompt).await?;
            Some((registration, mutation))
        } else {
            None
        };
        Ok(WorktreeIsolation {
            runtime: self,
            task,
            reservation,
        })
    }

    /// A tool can reach Caffold before the agent has acknowledged its input.
    /// Both orders name the same submission, reserved under the Task mutation.
    pub(super) fn observe_continuation_origin(
        &self,
        task: &str,
        generation: u64,
        setup_only: bool,
    ) -> Uuid {
        let id = Uuid::new_v4();
        self.continuations.lock().unwrap().origins.insert(
            task.to_owned(),
            ContinuationOrigin {
                id,
                generation,
                setup_only,
                accepted_turn: None,
            },
        );
        id
    }

    pub(super) fn settle_continuation_origin(&self, task: &str, id: Uuid, turn: Option<&str>) {
        let mut continuations = self.continuations.lock().unwrap();
        if let Some(origin) = continuations
            .origins
            .get_mut(task)
            .filter(|origin| origin.id == id)
        {
            if let Some(turn) = turn {
                origin.accepted_turn = Some(turn.to_owned());
            } else {
                continuations.origins.remove(task);
            }
        }
    }

    pub(super) fn continuation_origin(&self, task: &str) -> Option<Uuid> {
        self.continuations
            .lock()
            .unwrap()
            .origins
            .get(task)
            .map(|origin| origin.id)
    }

    async fn register_continuation(
        &self,
        task: &str,
        submitted: Option<Uuid>,
        prompt: String,
    ) -> Result<Uuid, String> {
        let submitted = submitted.ok_or_else(wrong_turn)?;
        self.sessions
            .with_current_turn(task, |generation, turn_id| {
                let mut continuations = self.continuations.lock().unwrap();
                let origin = continuations
                    .origins
                    .get(task)
                    .filter(|origin| {
                        origin.id == submitted
                            && origin.generation == generation
                            && origin.accepted_turn.as_deref() == Some(turn_id)
                    })
                    .ok_or_else(wrong_turn)?;
                if origin.setup_only {
                    return Err(
                        "This turn is setup only. Omit continueWith to prepare the worktree."
                            .into(),
                    );
                }
                if continuations.pending.contains_key(task) {
                    return Err(
                        "This Task already has a follow-up waiting for its worktree.".into(),
                    );
                }

                let id = Uuid::new_v4();
                continuations.failures.remove(task);
                continuations.pending.insert(
                    task.to_owned(),
                    Continuation {
                        id,
                        generation,
                        turn_id: turn_id.to_owned(),
                        prompt,
                        phase: ContinuationPhase::Isolating {
                            turn_completed: false,
                        },
                    },
                );
                self.completion_push_mutes.mute(task, turn_id);
                Ok(id)
            })
            .await
            .ok_or_else(wrong_turn)?
    }

    fn worktree_prepared(&self, task: &str, id: Uuid, worktree_id: &str) -> bool {
        let transition = self
            .continuations
            .lock()
            .unwrap()
            .pending
            .get_mut(task)
            .filter(|waiting| waiting.id == id)
            .map(|waiting| waiting.transition(ContinuationEvent::WorktreePrepared(worktree_id)));
        match transition {
            Some(ContinuationTransition::Prepared) => self.announce_worktree_continuation(task),
            Some(ContinuationTransition::Ready) => {
                self.announce_worktree_continuation(task);
                self.dispatch_worktree_continuation(task, id);
            }
            _ => return false,
        };
        true
    }

    fn isolation_failed(&self, task: &str, id: Uuid) {
        let mut continuations = self.continuations.lock().unwrap();
        if continuations
            .pending
            .get(task)
            .is_some_and(|waiting| waiting.id == id)
        {
            continuations.pending.remove(task);
        }
    }

    pub(super) fn continuation_turn_started(&self, task: &str, generation: u64, turn: &TurnState) {
        let mut continuations = self.continuations.lock().unwrap();
        let superseded = continuations.pending.get(task).is_some_and(|waiting| {
            waiting.generation == generation
                && waiting.turn_id != turn.id
                && !matches!(waiting.phase, ContinuationPhase::Starting)
        });
        if superseded {
            continuations.pending.remove(task);
            drop(continuations);
            self.announce_worktree_continuation(task);
        }
    }

    /// True only for a successful preparation with a reserved follow-up.
    pub(super) fn continuation_turn_ended(
        &self,
        task: &str,
        generation: u64,
        turn: &TurnState,
    ) -> bool {
        let mut continuations = self.continuations.lock().unwrap();
        if continuations.origins.get(task).is_some_and(|origin| {
            origin.generation == generation && origin.accepted_turn.as_deref() == Some(&turn.id)
        }) {
            continuations.origins.remove(task);
        }

        let Some(waiting) = continuations
            .pending
            .get_mut(task)
            .filter(|waiting| waiting.generation == generation && waiting.turn_id == turn.id)
        else {
            return false;
        };
        if turn.status != TurnStatus::Completed {
            continuations.pending.remove(task);
            drop(continuations);
            self.announce_worktree_continuation(task);
            return false;
        }
        let id = waiting.id;
        let transition = waiting.transition(ContinuationEvent::TurnCompleted);
        drop(continuations);
        if matches!(transition, ContinuationTransition::Ready) {
            self.dispatch_worktree_continuation(task, id);
        }
        true
    }

    pub(in crate::app::tasks) fn stop_worktree_continuation(&self, task: &str) -> bool {
        self.continuations.lock().unwrap().origins.remove(task);
        self.cancel_worktree_continuation(task)
    }

    pub(in crate::app::tasks) fn cancel_worktree_continuation(&self, task: &str) -> bool {
        let mut continuations = self.continuations.lock().unwrap();
        let cancelled = continuations.pending.remove(task).is_some();
        let dismissed = continuations.failures.remove(task).is_some();
        drop(continuations);
        if cancelled || dismissed {
            self.announce_worktree_continuation(task);
        }
        cancelled
    }

    pub(in crate::app::tasks) fn forget_worktree_continuation(&self, task: &str) {
        let mut continuations = self.continuations.lock().unwrap();
        continuations.origins.remove(task);
        continuations.pending.remove(task);
        continuations.failures.remove(task);
    }

    pub(super) fn worktree_session_closed(&self, task: &str, generation: u64) {
        self.invalidate_worktree_observation(
            task,
            generation,
            "The agent session closed before its turn finished.",
            true,
        );
    }

    pub(super) fn lose_worktree_continuation(&self, task: &str, generation: u64, message: &str) {
        self.invalidate_worktree_observation(task, generation, message, false);
    }

    fn invalidate_worktree_observation(
        &self,
        task: &str,
        generation: u64,
        message: &str,
        closed: bool,
    ) {
        let mut continuations = self.continuations.lock().unwrap();
        if continuations
            .origins
            .get(task)
            .is_some_and(|origin| origin.generation == generation)
        {
            continuations.origins.remove(task);
        }

        let cancel = continuations
            .pending
            .get(task)
            .filter(|waiting| waiting.generation == generation)
            .is_some_and(|waiting| match waiting.phase {
                ContinuationPhase::Isolating { turn_completed } => !closed || !turn_completed,
                ContinuationPhase::WaitingForTurn { .. } => true,
                // A driver can close its old session while opening the destination.
                ContinuationPhase::Ready { .. } => !closed,
                ContinuationPhase::Starting => false,
            });
        if cancel {
            continuations.pending.remove(task);
            continuations
                .failures
                .insert(task.to_owned(), message.to_owned());
            drop(continuations);
            self.announce_worktree_continuation(task);
        }
    }

    pub(in crate::app::tasks) fn worktree_continuation_status(
        &self,
        task: &str,
    ) -> Option<WorktreeContinuationStatus> {
        let continuations = self.continuations.lock().unwrap();
        if continuations
            .pending
            .get(task)
            .is_some_and(|waiting| !matches!(waiting.phase, ContinuationPhase::Isolating { .. }))
        {
            Some(WorktreeContinuationStatus::Pending)
        } else {
            continuations
                .failures
                .get(task)
                .map(|message| WorktreeContinuationStatus::Failed {
                    message: message.clone(),
                })
        }
    }

    fn dispatch_worktree_continuation(&self, task: &str, id: Uuid) {
        let runtime = self.clone();
        let task = task.to_owned();
        let mut shutdown = self.shutdown.subscribe();
        tokio::spawn(async move {
            let _mutation = tokio::select! {
                biased;
                _ = shutdown.recv() => return,
                mutation = runtime.sessions.reserve_mutation(&task) => mutation,
            };
            let Some(worktree_id) = runtime.ready_worktree(&task, id) else {
                return;
            };
            let result = runtime
                .start_worktree_continuation(&task, id, &worktree_id)
                .await;

            let mut continuations = runtime.continuations.lock().unwrap();
            if continuations
                .pending
                .get(&task)
                .is_some_and(|waiting| waiting.id == id)
            {
                continuations.pending.remove(&task);
                if let Err(message) = result {
                    eprintln!("worktree continuation of Task {task} stopped: {message}");
                    continuations.failures.insert(task.clone(), message);
                }
            }
            drop(continuations);
            runtime.announce_worktree_continuation(&task);
        });
    }

    fn ready_worktree(&self, task: &str, id: Uuid) -> Option<String> {
        let continuations = self.continuations.lock().unwrap();
        let waiting = continuations
            .pending
            .get(task)
            .filter(|waiting| waiting.id == id)?;
        match &waiting.phase {
            ContinuationPhase::Ready { worktree_id } => Some(worktree_id.clone()),
            _ => None,
        }
    }

    fn claim_worktree_continuation(&self, task: &str, id: Uuid, generation: u64) -> Option<String> {
        let mut continuations = self.continuations.lock().unwrap();
        let waiting = continuations
            .pending
            .get_mut(task)
            .filter(|waiting| waiting.id == id && waiting.generation == generation)?;
        match waiting.transition(ContinuationEvent::Claim) {
            ContinuationTransition::Claimed { prompt } => Some(prompt),
            _ => None,
        }
    }

    async fn start_worktree_continuation(
        &self,
        task: &str,
        id: Uuid,
        worktree_id: &str,
    ) -> Result<(), String> {
        let _request = self.sessions.reserve_request(task).await;
        let managed = active_record(&self.task_store, task)
            .await
            .map_err(|error| error.to_string())?;

        let worktree = {
            let store = self.task_store.clone();
            let task = task.to_owned();
            tokio::task::spawn_blocking(move || store.worktree_for_task(&task))
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| error.to_string())?
        };
        let worktree = worktree
            .filter(|worktree| worktree.worktree_id == worktree_id)
            .ok_or_else(|| "This Task no longer owns the prepared worktree.".to_owned())?;
        let cwd = managed_prompt_cwd(Some(&worktree))
            .map_err(|error| error.to_string())?
            .expect("a verified worktree has a working directory");

        let agent = self
            .agent_for(&managed)
            .await
            .map_err(|error| error.to_string())?;
        self.sessions
            .restore_managed_composer_settings(
                task,
                &managed.speed,
                managed.permission_mode.as_deref(),
            )
            .await;

        if matches!(
            self.sessions
                .prepare_prompt(&agent.driver(), agent.generation(), task)
                .await
                .map_err(|error| error.to_string())?,
            PromptTarget::Steer { .. }
        ) {
            return Err("Another turn is already running in this Task.".into());
        }

        let prompt = self
            .claim_worktree_continuation(task, id, agent.generation())
            .ok_or_else(|| {
                "The agent connection changed before the follow-up could start.".to_owned()
            })?;
        let prompt = SentByAgent::worktree_continuation().prompt(&prompt);
        let options = TurnOptions {
            model: managed.model,
            effort: managed.reasoning_effort,
            speed: managed.speed,
            permission_mode: managed.permission_mode,
        };
        let observed_ms = now_ms();
        let admission = self.start_prompt_turn(&agent, NewPrompt {
            task, cwd: &cwd, text: &prompt, images: &[], options: &options,
        }).await.map_err(|error| match error {
            SubmissionError::Driver(AgentError::TimedOut(_) | AgentError::Unreachable(_) | AgentError::Failed(_)) => {
                format!("Caffold could not confirm the follow-up. Check the conversation before sending it again. {error}")
            }
            _ => error.to_string(),
        })?;
        let TurnAdmission::Started(started) = admission else {
            return Ok(());
        };

        let StartedTurn {
            turn,
            user_message,
            applied,
        } = *started;
        let turn_id = turn.id.clone();
        let revision = self
            .record_started_prompt(agent.generation(), task, Some(&cwd), turn, applied)
            .await;
        self.publish_prompt(task, &turn_id, &user_message, observed_ms, revision);
        Ok(())
    }

    fn announce_worktree_continuation(&self, task: &str) {
        let _ = self
            .signals
            .send(super::TaskRuntimeSignal::WorktreeContinuationChanged {
                thread_id: task.to_owned(),
            });
    }
}

impl WorktreeIsolation<'_> {
    pub(super) async fn prepare_worktree(
        &self,
        lifecycle: &TaskLifecycle,
        source: PathBuf,
        task_name: String,
        arguments: IsolateCurrentTaskArguments,
    ) -> Result<IsolateOutcome, ApiError> {
        let task = self.task.to_owned();
        if self.reservation.is_some() {
            lifecycle
                .isolate_reserved_task(
                    source,
                    task,
                    task_name,
                    arguments.branch_name,
                    arguments.base_ref,
                    arguments.include_changes,
                )
                .await
        } else {
            lifecycle
                .isolate_current_task(
                    source,
                    task,
                    task_name,
                    arguments.branch_name,
                    arguments.base_ref,
                    arguments.include_changes,
                )
                .await
        }
    }

    pub(super) fn prepared(mut self, isolated: &IsolateOutcome) -> bool {
        let Some((id, _mutation)) = self.reservation.take() else {
            return false;
        };
        self.runtime
            .worktree_prepared(self.task, id, &isolated.worktree().worktree_id)
    }
}

impl Drop for WorktreeIsolation<'_> {
    fn drop(&mut self) {
        if let Some((id, _)) = self.reservation.as_ref() {
            self.runtime.isolation_failed(self.task, *id);
        }
    }
}

impl Continuation {
    fn transition(&mut self, event: ContinuationEvent<'_>) -> ContinuationTransition {
        use ContinuationPhase::{Isolating, Ready, Starting, WaitingForTurn};

        let (phase, transition) = match (&mut self.phase, event) {
            (Isolating { turn_completed }, ContinuationEvent::WorktreePrepared(worktree_id)) => {
                let worktree_id = worktree_id.to_owned();
                if *turn_completed {
                    (Ready { worktree_id }, ContinuationTransition::Ready)
                } else {
                    (
                        WaitingForTurn { worktree_id },
                        ContinuationTransition::Prepared,
                    )
                }
            }
            (
                Isolating {
                    turn_completed: false,
                },
                ContinuationEvent::TurnCompleted,
            ) => (
                Isolating {
                    turn_completed: true,
                },
                ContinuationTransition::Unchanged,
            ),
            (WaitingForTurn { worktree_id }, ContinuationEvent::TurnCompleted) => (
                Ready {
                    worktree_id: std::mem::take(worktree_id),
                },
                ContinuationTransition::Ready,
            ),
            (Ready { .. }, ContinuationEvent::Claim) => (
                Starting,
                ContinuationTransition::Claimed {
                    prompt: std::mem::take(&mut self.prompt),
                },
            ),
            _ => return ContinuationTransition::Unchanged,
        };
        self.phase = phase;
        transition
    }
}

fn wrong_turn() -> String {
    "Caffold can only continue a prompt accepted in this Task's current turn.".into()
}

#[cfg(test)]
mod tests {
    use super::super::test_runtime;
    use super::*;
    use crate::agent::TurnOrigin;
    use crate::task_store::TaskStore;

    fn pending(runtime: &TaskRuntime, phase: ContinuationPhase) -> Uuid {
        let id = Uuid::new_v4();
        runtime.continuations.lock().unwrap().pending.insert(
            "task".into(),
            Continuation {
                id,
                generation: 2,
                turn_id: "prepare".into(),
                prompt: "Write the plan.".into(),
                phase,
            },
        );
        id
    }

    #[tokio::test]
    async fn cancelling_a_reserved_follow_up_keeps_the_preparation_turn_muted() {
        use crate::agent::codex::{CodexThreadClient, MockCodexResponse};
        use crate::app::tasks::test_support::active_codex_resume;

        let runtime = test_runtime(TaskStore::memory().unwrap());
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            active_codex_resume("task"),
        )]);
        runtime
            .sessions
            .ensure_subscribed(&client.driver(), 1, "task")
            .await
            .unwrap();

        let origin = runtime.observe_continuation_origin("task", 1, false);
        runtime.settle_continuation_origin("task", origin, Some("turn-active"));
        let isolation = runtime
            .reserve_worktree_isolation("task", Some(origin), Some("Write the plan.".into()))
            .await
            .unwrap();

        assert!(runtime.stop_worktree_continuation("task"));
        drop(isolation);
        assert!(runtime.completion_push_mutes.take("task", "turn-active"));
    }

    #[test]
    fn an_old_connection_or_turn_cannot_complete_the_waiting_request() {
        let runtime = test_runtime(TaskStore::memory().unwrap());
        let id = pending(
            &runtime,
            ContinuationPhase::WaitingForTurn {
                worktree_id: "wt".into(),
            },
        );
        let mut turn = TurnState {
            id: "prepare".into(),
            origin: TurnOrigin::User,
            status: TurnStatus::Completed,
            started_at_ms: None,
            completed_at_ms: None,
        };

        assert!(!runtime.continuation_turn_ended("task", 1, &turn));
        assert!(runtime.claim_worktree_continuation("task", id, 2).is_none());

        turn.id = "other-turn".into();
        assert!(!runtime.continuation_turn_ended("task", 2, &turn));
        assert!(runtime.claim_worktree_continuation("task", id, 2).is_none());
        assert!(matches!(
            runtime.worktree_continuation_status("task"),
            Some(WorktreeContinuationStatus::Pending)
        ));
    }

    #[test]
    fn only_the_reserved_success_is_a_preparation_completion() {
        for status in [TurnStatus::Completed, TurnStatus::Failed] {
            let runtime = test_runtime(TaskStore::memory().unwrap());
            pending(
                &runtime,
                ContinuationPhase::Isolating {
                    turn_completed: false,
                },
            );
            let turn = TurnState {
                id: "prepare".into(),
                origin: TurnOrigin::User,
                status,
                started_at_ms: None,
                completed_at_ms: None,
            };
            assert_eq!(
                runtime.continuation_turn_ended("task", 2, &turn),
                status == TurnStatus::Completed
            );
        }
    }

    #[test]
    fn an_interrupted_turn_discards_the_registration_before_preparation_finishes() {
        let runtime = test_runtime(TaskStore::memory().unwrap());
        let id = pending(
            &runtime,
            ContinuationPhase::Isolating {
                turn_completed: false,
            },
        );
        let turn = TurnState {
            id: "prepare".into(),
            origin: TurnOrigin::User,
            status: TurnStatus::Interrupted,
            started_at_ms: None,
            completed_at_ms: None,
        };

        assert!(!runtime.continuation_turn_ended("task", 2, &turn));
        assert!(!runtime.worktree_prepared("task", id, "wt"));
        assert!(runtime.worktree_continuation_status("task").is_none());
    }

    #[test]
    fn a_ready_follow_up_can_be_claimed_once() {
        let runtime = test_runtime(TaskStore::memory().unwrap());
        let id = pending(
            &runtime,
            ContinuationPhase::Ready {
                worktree_id: "wt".into(),
            },
        );

        assert_eq!(
            runtime
                .claim_worktree_continuation("task", id, 2)
                .as_deref(),
            Some("Write the plan.")
        );
        assert!(runtime.claim_worktree_continuation("task", id, 2).is_none());
    }

    #[test]
    fn stop_invalidates_the_origin_and_discards_a_ready_follow_up() {
        let runtime = test_runtime(TaskStore::memory().unwrap());
        runtime.observe_continuation_origin("task", 2, false);
        let id = pending(
            &runtime,
            ContinuationPhase::Ready {
                worktree_id: "wt".into(),
            },
        );

        assert!(runtime.stop_worktree_continuation("task"));
        assert!(runtime.continuation_origin("task").is_none());
        assert!(runtime.claim_worktree_continuation("task", id, 2).is_none());
    }

    #[test]
    fn losing_the_current_connection_cancels_a_checked_worktree_before_submission() {
        let runtime = test_runtime(TaskStore::memory().unwrap());
        let id = pending(
            &runtime,
            ContinuationPhase::Ready {
                worktree_id: "wt".into(),
            },
        );

        runtime.lose_worktree_continuation("task", 1, "Old connection ended");
        assert_eq!(runtime.ready_worktree("task", id).as_deref(), Some("wt"));

        runtime.lose_worktree_continuation("task", 2, "Connection ended during preparation");
        assert!(runtime.claim_worktree_continuation("task", id, 2).is_none());
        let Some(WorktreeContinuationStatus::Failed { message }) =
            runtime.worktree_continuation_status("task")
        else {
            panic!("the failure is visible in Task Detail");
        };
        assert_eq!(message, "Connection ended during preparation");
    }
}
