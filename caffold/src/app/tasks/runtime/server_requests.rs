use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

use serde_json::{Value, json};

use super::{ApprovalResolveError, TaskAgent, TaskRuntime};
use crate::agent;
use crate::agent::approval::ApprovalSource;
use crate::agent::codex::{CodexApproval, CodexThreadClient};
use crate::agent::driver::REVIEWED_PERMISSION_MODE;
use crate::agent::{
    ApprovalDecision, ApprovalOutcome, ApprovalRequest, SessionEvent, SessionEventKind,
    ThreadActiveFlag, ThreadStatus, TurnStatus,
};
use crate::app::decision_model::{
    Judgement, RequestedAccess, ReviewedPrompt, ReviewedRequest, ReviewedTool,
};
use crate::app::tasks::active_list::{ActiveTask, ActiveTaskRuntimeSnapshot};
use crate::app::tasks::events::{
    TaskEventPosition, TaskEventRecord, approval_requested_event, approval_resolved_event, now_ms,
};
use crate::task_store::{RecentPrompt, TaskStoreError};

enum StagedAnswer<'a> {
    Allow(&'a Judgement),
    Call(&'a str),
}

fn call_refusal(request: &ApprovalRequest) -> Option<ApprovalDecision> {
    use ApprovalDecision::{Cancel, Deny, DenyAndStop};
    if request.requires_human {
        return None;
    }
    [Deny, Cancel, DenyAndStop]
        .into_iter()
        .find(|d| request.decisions.contains(d))
}

/// An approval waiting for an answer.
///
/// The request is Caffold's, because that is what the interface shows and what
/// a person answers. Which agent asked sits beside it, because answering is
/// still each agent's own: Codex replies on the app-server request that asked,
/// and Claude on the control request it is blocked on. Both drivers remember
/// how to reply; what is kept here is only enough to know which one to ask.
#[derive(Debug, Clone)]
pub(super) struct PendingApproval {
    thread_id: String,
    request: ApprovalRequest,
    asked_by: AskedBy,
    position: TaskEventPosition,
    instance: Arc<()>,
    phase: ApprovalPhase,
    /// Whether a person has been shown this request.
    ///
    /// A phase does not answer that on its own: a request the reviewer is
    /// answering is replying without ever having been shown. Nothing about a
    /// request nobody saw belongs in the conversation.
    shown: bool,
    /// What the reviewer answered, when it answered at all.
    reviewed: Option<Judgement>,
}

/// This owner coordinates requests, the reviewer, user replies, and provider
/// completion.
///
/// New requests enter Judging. Showing the card moves Judging to Pending.
/// A reviewer claims Judging and a person claims Pending by moving it to Replying.
/// A native completion during delivery moves Replying to EndedDuringReply so the
/// receipt can still attribute a successful decision to the person or reviewer.
/// A confirmed decision, withdrawal or expiry retires the instance. An unconfirmed
/// send restores Pending for a person, or Judging so a failed reviewer answer
/// can be shown to a person. Replacement instances ignore old completions.
/// The caller can disconnect while the runtime finishes the claimed reply.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ApprovalPhase {
    Judging,
    Pending,
    Replying,
    /// A native completion raced the receipt for the answer we sent.
    EndedDuringReply,
}

/// Which agent is blocked on this answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum AskedBy {
    Codex {
        generation: u64,
    },
    /// Claude keeps what it proposed itself, so nothing is needed here.
    Claude,
    /// Grok's driver keeps the request it must answer on, so nothing is
    /// needed here either.
    Grok,
    Antigravity,
    Goose,
    Copilot,
    Muse,
}

impl From<&TaskAgent> for AskedBy {
    fn from(agent: &TaskAgent) -> Self {
        match agent {
            TaskAgent::Codex(connection) => Self::Codex {
                generation: connection.generation,
            },
            TaskAgent::Claude { .. } => Self::Claude,
            TaskAgent::Grok { .. } => Self::Grok,
            TaskAgent::Antigravity { .. } => Self::Antigravity,
            TaskAgent::Goose { .. } => Self::Goose,
            TaskAgent::Copilot { .. } => Self::Copilot,
            TaskAgent::Muse { .. } => Self::Muse,
        }
    }
}

/// One request as its driver wrote it, in the shape the reviewer reads.
///
/// Nothing is reworded on the way: what reaches the reviewer is what a person
/// would have been shown. The agent's own title and reason travel under a name
/// that says the agent wrote them, because the reviewer is told to read them as
/// a claim rather than as grounds. The working directory is the one thing the
/// reviewer is told that the request did not carry, and it is Caffold's answer
/// rather than the agent's: only Caffold knows where it put the Task. Which
/// agent asked is left out, because a request gets the same answer whoever
/// asked it, and a model's answer can move with the agent's name alone.
///
/// Each of the person's recent prompts says whether it was sent in the turn
/// the request came out of, which only the request's own turn can answer: work
/// asked for in an earlier turn was done in that turn. A request that names no
/// turn marks none of them.
fn reviewed_request(
    request: &ApprovalRequest,
    recent_prompts: Vec<RecentPrompt>,
    working_directory: Option<String>,
) -> ReviewedRequest {
    let detail = &request.detail;
    ReviewedRequest {
        title: request.title.clone(),
        agent_claimed_reason: request.reason.clone(),
        command: detail.command.clone(),
        cwd: detail.cwd.clone(),
        network_endpoint: detail.network_endpoint.clone(),
        grant_root: detail.grant_root.clone(),
        environment: detail.environment.clone(),
        requested_access: detail
            .permissions
            .iter()
            .map(|row| RequestedAccess {
                label: row.label.clone(),
                value: row.value.clone(),
                verbatim: row.verbatim,
            })
            .collect(),
        tool: detail.tool.as_ref().map(|tool| ReviewedTool {
            server: tool.server_name.clone(),
            app: tool.app_name.clone(),
            description: tool.description.clone(),
            arguments: tool
                .arguments
                .iter()
                .map(|argument| (argument.name.clone(), argument.value.clone()))
                .collect(),
        }),
        recent_prompts: recent_prompts
            .into_iter()
            .map(|sent| ReviewedPrompt {
                this_turn: request.turn_id.as_deref() == Some(sent.turn_id.as_str()),
                prompt: sent.prompt,
            })
            .collect(),
        working_directory,
    }
}

impl TaskRuntime {
    /// The initial list comes directly from agents. Read approvals once for the batch.
    pub(in crate::app::tasks) async fn task_list_snapshot(
        &self,
        observed: ActiveTaskRuntimeSnapshot,
    ) -> ActiveTaskRuntimeSnapshot {
        if !observed
            .tasks
            .iter()
            .any(|task| waiting_on_approval(&task.thread_status))
        {
            return observed;
        }

        let approvals = self.approvals.lock().await;
        let tasks = observed
            .tasks
            .into_iter()
            .map(|task| ActiveTask {
                thread_status: display_status(task.thread_status, &task.task_id, &approvals),
                ..task
            })
            .collect();

        ActiveTaskRuntimeSnapshot { tasks }
    }

    pub(in crate::app::tasks) async fn has_approval(&self, task: &str) -> bool {
        self.approvals
            .lock()
            .await
            .values()
            .any(|pending| pending.thread_id == task)
    }

    pub(in crate::app::tasks) async fn task_status(
        &self,
        thread_id: &str,
        status: ThreadStatus,
    ) -> ThreadStatus {
        if !waiting_on_approval(&status) {
            return status;
        }

        let approvals = self.approvals.lock().await;
        display_status(status, thread_id, &approvals)
    }

    pub(in crate::app::tasks) async fn approval_detail(
        &self,
        thread_id: &str,
        status: ThreadStatus,
    ) -> (Vec<TaskEventRecord>, ThreadStatus) {
        let approvals = self.approvals.lock().await;
        let events = approvals
            .values()
            .filter(|pending| pending.thread_id == thread_id && pending.shown)
            .map(|pending| {
                let mut event = approval_requested_event(
                    &pending.thread_id,
                    &pending.request,
                    pending.position.anchor_ms,
                    pending.reviewed.as_ref(),
                );
                event.position = pending.position;
                event
            })
            .collect();

        (events, display_status(status, thread_id, &approvals))
    }

    pub(in crate::app::tasks) async fn resolve_approval(
        &self,
        agent: &TaskAgent,
        thread_id: &str,
        approval_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), ApprovalResolveError> {
        let pending = {
            let mut approvals = self.approvals.lock().await;
            let pending = approvals
                .get_mut(approval_id)
                .ok_or(ApprovalResolveError::NotFound)?;
            if pending.thread_id != thread_id {
                return Err(ApprovalResolveError::ThreadMismatch);
            }
            if !pending.request.decisions.contains(&decision) {
                return Err(ApprovalResolveError::ResolutionMismatch);
            }
            let owner = AskedBy::from(agent);
            if pending.asked_by != owner {
                return Err(
                    if matches!(
                        (pending.asked_by, owner),
                        (AskedBy::Codex { .. }, AskedBy::Codex { .. })
                    ) {
                        ApprovalResolveError::NotFound
                    } else {
                        ApprovalResolveError::ResolutionMismatch
                    },
                );
            }
            if pending.phase != ApprovalPhase::Pending {
                return Err(ApprovalResolveError::NotFound);
            }
            pending.phase = ApprovalPhase::Replying;
            pending.clone()
        };

        // Once claimed, the reply belongs to the runtime even if the HTTP
        // caller disconnects. Dropping that waiter must not strand Replying.
        let runtime = self.clone();
        let agent = agent.clone();
        tokio::spawn(async move { runtime.reply_to_approval(agent, pending, decision).await })
            .await
            .map_err(|error| {
                ApprovalResolveError::Agent(agent::AgentError::Failed(format!(
                    "approval reply task failed: {error}"
                )))
            })?
    }

    async fn reply_to_approval(
        &self,
        agent: TaskAgent,
        pending: PendingApproval,
        decision: ApprovalDecision,
    ) -> Result<(), ApprovalResolveError> {
        self.announce_local_change(&pending.thread_id).await;

        let approval_id = pending.request.id.clone();
        let mut result = self
            .send_decision(&agent, &pending, decision, ApprovalSource::Human)
            .await;

        // Only the instance that made this claim can publish its outcome.
        let mut approvals = self.approvals.lock().await;
        if let Some(current) = approvals.get_mut(&approval_id)
            && Arc::ptr_eq(&current.instance, &pending.instance)
        {
            let outcome = match (&result, current.phase) {
                (Ok(()), _) => ApprovalOutcome::Decided(decision),
                (Err(_), ApprovalPhase::EndedDuringReply) => {
                    result = Err(ApprovalResolveError::Withdrawn);
                    ApprovalOutcome::Unavailable
                }
                (Err(ApprovalResolveError::Unconfirmed(_)), _) => {
                    current.phase = ApprovalPhase::Pending;
                    drop(approvals);

                    self.announce_local_change(&pending.thread_id).await;
                    return result;
                }
                (Err(_), _) => ApprovalOutcome::Unavailable,
            };

            approvals.remove(&approval_id);
            self.events.publish_local(approval_resolved_event(
                &pending.thread_id,
                &pending.request,
                outcome,
                None,
            ));
        }
        result
    }

    /// Send one answer on the request the agent is blocked on.
    ///
    /// Answering is each agent's own: Codex replies on the app-server request
    /// that asked, and Claude and Grok on the control request their drivers
    /// hold. What differs is only where the answer goes, so a person's answer
    /// and the reviewer's take the same road.
    async fn send_decision(
        &self,
        agent: &TaskAgent,
        pending: &PendingApproval,
        decision: ApprovalDecision,
        source: ApprovalSource,
    ) -> Result<(), ApprovalResolveError> {
        if pending.request.requires_human && source != ApprovalSource::Human {
            return Err(ApprovalResolveError::ResolutionMismatch);
        }
        let approval_id = pending.request.id.as_str();
        let thread_id = pending.thread_id.as_str();
        if pending.asked_by != AskedBy::from(agent) {
            return Err(ApprovalResolveError::Withdrawn);
        }
        agent
            .driver()
            .answer_approval(thread_id, approval_id, decision, source)
            .await
    }

    pub(super) async fn record_codex_approval(
        &self,
        client: &CodexThreadClient,
        generation: u64,
        approval: CodexApproval,
    ) {
        let approval_id = approval.id().to_owned();
        let mut approvals = self.approvals.lock().await;
        if approvals.get(&approval_id).is_some_and(|pending| {
            matches!(
                pending.asked_by, AskedBy::Codex { generation: existing } if existing >= generation
            )
        }) {
            return;
        }

        // A replay can replace an older connection's request. Register the reply
        // on the admitted connection before either a reviewer or a person can answer.
        let (thread_id, request, started_at_ms) = approval.register(client).await;
        let staged = self.stage_approval(
            &mut approvals,
            &thread_id,
            request,
            started_at_ms.unwrap_or_else(now_ms),
            AskedBy::Codex { generation },
        );
        drop(approvals);
        self.settle_in_background(approval_id, staged);
    }

    /// Take in a question, answer it, or show it.
    ///
    /// Every agent's questions arrive here, and the same question can arrive
    /// more than once: app-server replays what is still pending whenever a
    /// connection is replaced. The waiting list answers to the identity the
    /// question was asked under, so a replay lands on the question it already
    /// is.
    pub(super) async fn record_pending_approval(
        &self,
        thread_id: &str,
        request: ApprovalRequest,
        anchor_ms: u64,
        asked_by: AskedBy,
    ) {
        let approval_id = request.id.clone();
        let staged = {
            let mut approvals = self.approvals.lock().await;
            if approvals.contains_key(&approval_id) {
                return;
            }
            self.stage_approval(&mut approvals, thread_id, request, anchor_ms, asked_by)
        };
        self.settle_in_background(approval_id, staged);
    }

    /// Judge and publish a staged question without holding up the reports
    /// still arriving.
    ///
    /// Every agent carries its whole installation's reports through one loop.
    /// Waiting there for a reviewer would hold up every other Task that agent
    /// runs, so the wait happens beside that loop rather than inside it.
    fn settle_in_background(&self, approval_id: String, staged: Arc<()>) {
        let runtime = self.clone();
        tokio::spawn(async move {
            runtime.settle_approval(&approval_id, &staged).await;
        });
    }

    /// Put a question on the waiting list while it is being judged.
    ///
    /// Nothing is shown and no phone is told yet. A question the person's rules
    /// cover is answered inside the time it would have taken to reach them, so
    /// showing it first would be showing something that was never theirs to
    /// answer.
    fn stage_approval(
        &self,
        approvals: &mut HashMap<String, PendingApproval>,
        thread_id: &str,
        request: ApprovalRequest,
        anchor_ms: u64,
        asked_by: AskedBy,
    ) -> Arc<()> {
        let instance = Arc::new(());
        approvals.insert(
            request.id.clone(),
            PendingApproval {
                thread_id: thread_id.to_owned(),
                request,
                asked_by,
                position: TaskEventPosition::at(anchor_ms),
                instance: instance.clone(),
                phase: ApprovalPhase::Judging,
                shown: false,
                reviewed: None,
            },
        );
        instance
    }

    pub(super) async fn pending_for_call(&self, task: &str) -> Vec<Value> {
        self.approvals
            .lock()
            .await
            .values()
            .filter(|p| p.thread_id != task && p.phase == ApprovalPhase::Pending)
            .filter_map(|p| {
                approval_requested_event(
                    &p.thread_id,
                    &p.request,
                    p.position.anchor_ms,
                    p.reviewed.as_ref(),
                )
                .payload
            })
            .collect()
    }

    /// Apply the reviewer first, then the calling Bot's policy before showing a card.
    async fn settle_approval(&self, approval_id: &str, staged: &Arc<()>) {
        let judgement = self.review_staged_approval(approval_id, staged).await;
        if let Some(allowance) = judgement.as_ref().filter(|judgement| judgement.allows)
            && self
                .answer_staged(approval_id, staged, StagedAnswer::Allow(allowance))
                .await
        {
            return;
        }
        let task = self
            .approvals
            .lock()
            .await
            .get(approval_id)
            .map(|p| p.thread_id.clone());
        if let Some(task) = task
            && let Some(id) = self.calls.call_id_for(&task).await
            && self
                .answer_staged(approval_id, staged, StagedAnswer::Call(&id))
                .await
        {
            return;
        }
        // An answer that did not clear the bar is shown with the question, so
        // a person reading it can tell rules that nearly covered a request
        // from rules that said nothing about it.
        self.show_staged_approval(approval_id, staged, judgement)
            .await;
    }

    /// What the reviewer says about a staged question, if it is asked at all.
    ///
    /// It is asked only for a Task whose composer chose the reviewed mode.
    /// Under any other mode nothing about the request leaves this host.
    async fn review_staged_approval(
        &self,
        approval_id: &str,
        staged: &Arc<()>,
    ) -> Option<Judgement> {
        let reviewer = self.permission_reviewer.clone()?;
        let (thread_id, request, asked_by) = {
            let approvals = self.approvals.lock().await;
            let pending = approvals.get(approval_id)?;
            if pending.request.requires_human
                || !Arc::ptr_eq(&pending.instance, staged)
                || pending.phase != ApprovalPhase::Judging
            {
                return None;
            }
            (
                pending.thread_id.clone(),
                pending.request.clone(),
                pending.asked_by,
            )
        };

        let store = self.task_store.clone();
        let wanted = thread_id.clone();
        let reviewed = tokio::task::spawn_blocking(move || {
            let managed = store.get(&wanted)?;
            let recent_prompts = store.recent_prompts(&wanted)?;
            Ok::<_, TaskStoreError>((managed, recent_prompts))
        })
        .await
        .ok()?
        .ok()?;
        let (managed, recent_prompts) = reviewed;
        let managed = managed?;

        if managed.permission_mode.as_deref() != Some(REVIEWED_PERMISSION_MODE) {
            return None;
        }

        let reviewed_mode = match &asked_by {
            AskedBy::Antigravity => self
                .antigravity
                .reviewed_permissions(&thread_id)
                .await
                .ok()?,
            AskedBy::Goose => self.goose.reviewed_permissions(&thread_id).await.ok()?,
            AskedBy::Codex { .. }
            | AskedBy::Claude
            | AskedBy::Grok
            | AskedBy::Copilot
            | AskedBy::Muse => true,
        };
        if !reviewed_mode {
            return None;
        }

        // Where the agent is working now, asked of the agent that is asking.
        // A Task that moved into a worktree works there while the row still
        // names the checkout it was claimed from, and only a live session knows
        // the difference — which an approval proves there is. Codex names its
        // directory on the request itself; the row answers for neither and is
        // the last word only when nothing else has one.
        let working_directory = if matches!(asked_by, AskedBy::Codex { .. }) {
            request.detail.cwd.clone()
        } else {
            self.agent_for(&managed)
                .await
                .ok()?
                .driver()
                .working_directory(&thread_id)
                .await
                .ok()
                .flatten()
        }
        .or_else(|| managed.run_by.cwd().map(str::to_string));

        reviewer
            .review(
                &thread_id,
                approval_id,
                &reviewed_request(&request, recent_prompts, working_directory),
            )
            .await
    }

    /// Record a policy decision and its request together. A withdrawn request
    /// is settled too, but it has no decision to announce.
    async fn answer_staged(
        &self,
        approval_id: &str,
        staged: &Arc<()>,
        answer: StagedAnswer<'_>,
    ) -> bool {
        let (pending, decision, source, judgement) = {
            let mut approvals = self.approvals.lock().await;
            let Some(pending) = approvals.get_mut(approval_id) else {
                return false;
            };
            if !Arc::ptr_eq(&pending.instance, staged) || pending.phase != ApprovalPhase::Judging {
                return false;
            }
            let (decision, source, judgement) = match answer {
                StagedAnswer::Allow(judgement) => {
                    if pending.request.requires_human
                        || !pending.request.decisions.contains(&ApprovalDecision::Allow)
                    {
                        return false;
                    }
                    (
                        ApprovalDecision::Allow,
                        ApprovalSource::HostPolicy,
                        Some(judgement),
                    )
                }
                StagedAnswer::Call(_) => {
                    let Some(decision) = call_refusal(&pending.request) else {
                        return false;
                    };
                    (decision, ApprovalSource::CallPolicy, None)
                }
            };
            pending.phase = ApprovalPhase::Replying;
            (pending.clone(), decision, source, judgement)
        };

        let result = match self.task_agent(&pending.thread_id).await {
            Ok(agent) => self.send_decision(&agent, &pending, decision, source).await,
            Err(error) => Err(ApprovalResolveError::Agent(error)),
        };

        let mut approvals = self.approvals.lock().await;
        let Some(current) = approvals.get_mut(approval_id) else {
            return result.is_ok();
        };
        if !Arc::ptr_eq(&current.instance, staged) {
            return result.is_ok();
        }
        if let Err(error) = result {
            if matches!(error, ApprovalResolveError::Withdrawn)
                || current.phase == ApprovalPhase::EndedDuringReply
            {
                approvals.remove(approval_id);
                return true;
            }
            current.phase = ApprovalPhase::Judging;
            return false;
        }

        approvals.remove(approval_id);
        let requested = self.events.record_local(approval_requested_event(
            &pending.thread_id,
            &pending.request,
            pending.position.anchor_ms,
            judgement,
        ));
        self.events.broadcast(requested);
        let mut answered = approval_resolved_event(
            &pending.thread_id,
            &pending.request,
            ApprovalOutcome::Decided(decision),
            judgement,
        );
        if source == ApprovalSource::CallPolicy {
            answered.summary = "Denied by Caffold during a voice call".into();
            if let Some(payload) = &mut answered.payload {
                payload["source"] = json!(source);
            }
        }
        self.events.publish_local(answered);
        drop(approvals);
        if let StagedAnswer::Call(id) = answer
            && decision == ApprovalDecision::DenyAndStop
        {
            self.calls.notify_turn_stopped(id).await;
        }
        true
    }

    /// Show a staged question and tell a phone the once.
    async fn show_staged_approval(
        &self,
        approval_id: &str,
        staged: &Arc<()>,
        reviewed: Option<Judgement>,
    ) {
        let mut approvals = self.approvals.lock().await;
        let Some(pending) = approvals.get_mut(approval_id) else {
            return;
        };
        if !Arc::ptr_eq(&pending.instance, staged) || pending.phase != ApprovalPhase::Judging {
            return;
        }
        pending.phase = ApprovalPhase::Pending;
        pending.shown = true;
        pending.reviewed = reviewed;

        let event = self.events.record_local(approval_requested_event(
            &pending.thread_id,
            &pending.request,
            pending.position.anchor_ms,
            pending.reviewed.as_ref(),
        ));
        pending.position = event.event.position;
        let thread_id = pending.thread_id.clone();
        self.events.broadcast(event);
        drop(approvals);

        // Handing off to a person need not change the provider's status.
        self.announce_local_change(&thread_id).await;

        if !self.calls.in_call(&thread_id).await {
            self.check_call_approvals().await;
        }

        if let Some(push) = &self.push {
            let queued = push.notify_action_required(&thread_id, approval_id);
            eprintln!("Web Push waiting delivery queued for {queued} active installation(s)");
        }
    }

    /// Retire a question nobody answered here.
    ///
    /// One a person never saw has nothing in the conversation for its ending
    /// to resolve — neither a question still being judged nor one the reviewer
    /// was answering when it went away.
    fn retire_without_asking(&self, pending: &PendingApproval, outcome: ApprovalOutcome) {
        if !pending.shown {
            return;
        }
        self.events.publish_local(approval_resolved_event(
            &pending.thread_id,
            &pending.request,
            outcome,
            None,
        ));
    }

    /// Retire the approvals this event left unanswerable.
    pub(super) async fn withdraw_unanswerable_approvals(
        &self,
        generation: u64,
        event: &SessionEvent,
    ) {
        let mut approvals = self.approvals.lock().await;
        let withdrawn = approvals
            .iter()
            .filter_map(|(id, pending)| {
                if matches!(pending.asked_by, AskedBy::Codex { generation: owner } if owner != generation) {
                    return None;
                }
                withdrawn_approval_outcome(pending, event).map(|outcome| (id.clone(), outcome))
            })
            .collect::<Vec<_>>();

        for (id, outcome) in withdrawn {
            if let Some(pending) = approvals.remove(&id) {
                if matches!(pending.asked_by, AskedBy::Codex { .. })
                    && outcome == ApprovalOutcome::Expired
                    && let Some(connection) = self.codex.existing_connection().await
                    && connection.generation == generation
                {
                    connection.client.forget_approval(&id).await;
                }

                self.retire_without_asking(&pending, outcome);

                // An external answer names one request and carries no thread status.
                if outcome == ApprovalOutcome::AnsweredElsewhere
                    && pending.phase == ApprovalPhase::Pending
                {
                    drop(approvals);
                    self.announce_local_change(&event.thread_id).await;
                    return;
                }
            }
        }
    }

    pub(super) async fn withdraw_grok_approvals(&self, thread_id: &str) {
        let mut approvals = self.approvals.lock().await;
        approvals.retain(|_, pending| {
            if pending.thread_id == thread_id && matches!(pending.asked_by, AskedBy::Grok) {
                self.retire_without_asking(pending, ApprovalOutcome::Unavailable);
                false
            } else {
                true
            }
        });
    }

    pub(super) async fn end_antigravity_approval(
        &self,
        thread_id: &str,
        id: &str,
        outcome: ApprovalOutcome,
    ) {
        let mut approvals = self.approvals.lock().await;
        if approvals.get(id).is_some_and(|pending| {
            pending.thread_id == thread_id && matches!(pending.asked_by, AskedBy::Antigravity)
        }) && let Some(pending) = approvals.remove(id)
        {
            self.retire_without_asking(&pending, outcome);
        }
    }

    pub(super) async fn withdraw_antigravity_approvals(&self, thread_id: &str) {
        let mut approvals = self.approvals.lock().await;
        approvals.retain(|_, pending| {
            if pending.thread_id == thread_id && matches!(pending.asked_by, AskedBy::Antigravity) {
                self.retire_without_asking(pending, ApprovalOutcome::Unavailable);
                false
            } else {
                true
            }
        });
    }

    pub(super) async fn end_provider_approval(
        &self,
        owner: AskedBy,
        thread_id: &str,
        id: &str,
        outcome: ApprovalOutcome,
    ) {
        let mut approvals = self.approvals.lock().await;
        let Some(pending) = approvals.get_mut(id) else {
            return;
        };
        if pending.thread_id != thread_id || pending.asked_by != owner {
            return;
        }

        // A provider can announce our answer before returning its receipt. Preserve that
        // evidence if the receipt is lost, and give a confirmed local reply its provenance.
        if outcome != ApprovalOutcome::Expired {
            match pending.phase {
                ApprovalPhase::Replying => {
                    pending.phase = ApprovalPhase::EndedDuringReply;
                    return;
                }
                ApprovalPhase::EndedDuringReply => return,
                _ => {}
            }
        }
        self.retire_without_asking(pending, outcome);
        approvals.remove(id);
    }

    pub(super) async fn restore_provider_approvals(
        &self,
        owner: AskedBy,
        thread_id: &str,
        requests: Vec<ApprovalRequest>,
    ) {
        let remaining: HashSet<_> = requests.iter().map(|request| &request.id).collect();
        let missing = self
            .approvals
            .lock()
            .await
            .iter()
            .filter(|(id, pending)| {
                pending.thread_id == thread_id
                    && pending.asked_by == owner
                    && !remaining.contains(*id)
            })
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>();
        for id in missing {
            self.end_provider_approval(owner, thread_id, &id, ApprovalOutcome::Unavailable)
                .await;
        }

        for request in requests {
            self.record_pending_approval(thread_id, request, now_ms(), owner)
                .await;
        }
    }

    pub(super) async fn withdraw_codex_approvals(&self, generation: u64) {
        let mut approvals = self.approvals.lock().await;
        approvals.retain(|_, pending| {
            if matches!(pending.asked_by, AskedBy::Codex { generation: owner } if owner == generation) {
                self.retire_without_asking(pending, ApprovalOutcome::Unavailable);
                false
            } else { true }
        });
    }
}

fn waiting_on_approval(status: &ThreadStatus) -> bool {
    matches!(status, ThreadStatus::Active { active_flags }
        if active_flags.contains(&ThreadActiveFlag::WaitingOnApproval))
}

/// An agent can be waiting on Caffold before a person has anything to answer.
fn display_status(
    status: ThreadStatus,
    thread_id: &str,
    approvals: &HashMap<String, PendingApproval>,
) -> ThreadStatus {
    let ThreadStatus::Active { active_flags } = status else {
        return status;
    };

    ThreadStatus::Active {
        active_flags: active_flags
            .into_iter()
            .filter(|flag| {
                *flag != ThreadActiveFlag::WaitingOnApproval
                    || approvals.values().any(|pending| {
                        pending.thread_id == thread_id && pending.phase == ApprovalPhase::Pending
                    })
            })
            .collect(),
    }
}

/// Why an approval stopped being answerable, when nobody answered it here.
///
/// The agent answering the request itself and the turn moving on are different
/// things to say: one means somebody else decided, the other means the question
/// no longer applies.
fn withdrawn_approval_outcome(
    pending: &PendingApproval,
    event: &SessionEvent,
) -> Option<ApprovalOutcome> {
    if pending.thread_id != event.thread_id || pending.phase == ApprovalPhase::EndedDuringReply {
        // A completed permission is awaiting its receipt. Subsequent turn status cannot expire it.
        return None;
    }
    let expired = Some(ApprovalOutcome::Expired);
    match &event.kind {
        SessionEventKind::ApprovalAnsweredElsewhere { approval_id }
            if pending.request.id == *approval_id =>
        {
            Some(ApprovalOutcome::AnsweredElsewhere)
        }
        SessionEventKind::TurnStarted { turn }
            if pending
                .request
                .turn_id
                .as_ref()
                .is_some_and(|turn_id| *turn_id != turn.id) =>
        {
            expired
        }
        SessionEventKind::TurnEnded { turn }
            if turn.status != TurnStatus::InProgress
                && pending
                    .request
                    .turn_id
                    .as_ref()
                    .is_none_or(|turn_id| *turn_id == turn.id) =>
        {
            expired
        }
        SessionEventKind::StatusChanged {
            status: ThreadStatus::Idle | ThreadStatus::SystemError,
        } => expired,
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex as StdMutex};

    use serde_json::{Value as JsonValue, json};

    use super::*;
    use crate::agent::codex::{
        self, CodexApprovalError, CodexConnection, CodexServerRequest, CodexThreadError,
        MockCodexResponse, session_events,
    };
    use crate::app::decision_model::{self, PermissionReviewer};
    use crate::app::tasks::{
        events::TaskEvents,
        push::PushService,
        runtime::{test_runtime, test_runtime_with_store},
    };
    use crate::fs::RootedFs;
    use crate::task_store::{ManagedTask, PushSubscriptionInput, RunBy, TaskStore};

    impl TaskRuntime {
        pub(in crate::app::tasks) async fn approval_events(
            &self,
            thread_id: &str,
        ) -> Vec<TaskEventRecord> {
            self.approval_detail(thread_id, ThreadStatus::NotLoaded)
                .await
                .0
        }
    }

    fn permission_approval_request(request_id: i64) -> CodexServerRequest {
        codex::decode_server_request(
            json!(request_id),
            "item/permissions/requestApproval",
            json!({
                "threadId": "thread_1",
                "turnId": "turn_1",
                "itemId": "item_1",
                "cwd": "/workspace/project",
                "permissions": {
                    "network": { "enabled": true },
                    "fileSystem": {
                        "entries": [{
                            "access": "write",
                            "path": { "type": "path", "path": "/workspace/shared" }
                        }]
                    }
                },
                "reason": "Download a fixture and update the shared cache",
                "startedAtMs": 1_750_000_000_000_i64
            }),
        )
        .unwrap()
    }

    fn command_approval_request(request_id: i64) -> CodexServerRequest {
        codex::decode_server_request(
            json!(request_id),
            "item/commandExecution/requestApproval",
            json!({
                "threadId": "thread_1",
                "turnId": "turn_1",
                "itemId": "exec-1",
                "command": "cargo test",
                "cwd": "/workspace/project",
                "reason": "Run the test suite",
                "availableDecisions": ["accept", "acceptForSession", "decline"]
            }),
        )
        .unwrap()
    }

    /// Hand a server request to the runtime and wait for what it becomes.
    ///
    /// A question is staged the moment it arrives and judged beside the
    /// agent's own event loop, so a test reads what it became rather than
    /// what it was on the way.
    async fn deliver(
        runtime: &TaskRuntime,
        client: &CodexThreadClient,
        generation: u64,
        request: CodexServerRequest,
    ) {
        runtime
            .handle_codex_request(client, generation, request)
            .await;
        settled(runtime).await;
    }

    /// Wait until no question is still being judged.
    async fn settled(runtime: &TaskRuntime) {
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            while runtime
                .approvals
                .lock()
                .await
                .values()
                .any(|pending| pending.phase == ApprovalPhase::Judging)
            {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("every staged question settled");
    }

    fn runtime_with_events(events: TaskEvents) -> TaskRuntime {
        test_runtime_with_store(events, TaskStore::memory().unwrap())
    }

    #[tokio::test]
    async fn clarification_requests_do_not_create_approval_or_user_events() {
        let events = TaskEvents::default();
        let runtime = runtime_with_events(events.clone());
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/inject_items",
            json!({}),
        )]);
        let request = codex::decode_server_request(
            json!(23),
            "item/tool/requestUserInput",
            json!({"threadId":"thread_1","turnId":"turn_1","itemId":"call_1","questions":[]}),
        )
        .unwrap();

        deliver(&runtime, &client, 1, request).await;
        assert_eq!(
            client.mock_server_responses().await,
            vec![(json!(23), json!({"answers":{}}))]
        );
        assert!(runtime.approval_events("thread_1").await.is_empty());
        assert!(events.for_thread("thread_1").is_empty());

        deliver(&runtime, &client, 1, command_approval_request(24)).await;
        assert_eq!(runtime.approval_events("thread_1").await.len(), 1);
        assert_eq!(
            events.for_thread("thread_1")[0].event_type,
            "approval_requested"
        );
    }

    #[tokio::test]
    async fn server_requests_store_live_pending_approvals_without_local_task_ledger() {
        let temp = tempfile::tempdir().unwrap();
        let project_root = temp.path().join("project");
        std::fs::create_dir(&project_root).unwrap();
        let events = TaskEvents::default();
        let mut receiver = events.subscribe();
        let runtime = runtime_with_events(events.clone());

        deliver(
            &runtime,
            &CodexThreadClient::mock(Vec::new()),
            1,
            codex::decode_server_request(
                json!(11),
                "item/commandExecution/requestApproval",
                json!({
                    "threadId": "thread_1",
                    "turnId": "turn_1",
                    "command": "cargo test",
                    "cwd": project_root.join("src").display().to_string(),
                    "reason": "Run tests",
                    "availableDecisions": ["accept", "decline"]
                }),
            )
            .unwrap(),
        )
        .await;

        let event = receiver.recv().await.unwrap().event;
        assert_eq!(event.task_id, "thread_1");
        assert_eq!(event.event_type, "approval_requested");
        assert_eq!(
            event.payload.as_ref().unwrap()["turnId"],
            "turn_1",
            "approval events must remain attached to their causal turn"
        );
        assert_eq!(event.payload.as_ref().unwrap()["command"], "cargo test");
        let approvals = runtime.approval_events("thread_1").await;
        assert_eq!(approvals.len(), 1);
        assert_eq!(approvals[0].id, event.id);
        assert_eq!(approvals[0].position.anchor_ms, event.position.anchor_ms);
        assert_eq!(approvals[0].position.index, event.position.index);
        assert_eq!(
            approvals[0].payload.as_ref().unwrap()["command"],
            "cargo test"
        );
        assert_eq!(events.for_thread("thread_1"), vec![event]);
    }

    #[tokio::test]
    async fn waiting_push_addresses_a_bot_without_sending_the_question() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1_000,
            )
            .unwrap();
        store
            .transaction(|tables| tables.insert_bot("coordinator", "thread_1"))
            .unwrap();
        store
            .update_display_name("thread_1", "Coordinator")
            .unwrap();
        store
            .upsert_push_installation(
                PushSubscriptionInput {
                    client_id: "00000000-0000-4000-8000-000000000001".to_owned(),
                    installation_label: "Chrome on macOS · 00000000".to_owned(),
                    endpoint: "https://push.example.test/subscription".to_owned(),
                    p256dh: "test-public-key".to_owned(),
                    auth: "test-auth".to_owned(),
                    expiration_time_ms: None,
                },
                1_000,
            )
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store.clone());
        let runtime = test_runtime_with_store(TaskEvents::default(), store).with_push_service(push);
        let client = CodexThreadClient::mock(Vec::new());

        runtime.completion_push_mutes.mute("thread_1", "turn_1");
        deliver(&runtime, &client, 1, command_approval_request(11)).await;

        let delivery = deliveries.try_recv().unwrap();
        assert!(runtime.completion_push_mutes.take("thread_1", "turn_1"));
        let payload: JsonValue = serde_json::from_slice(&delivery.payload).unwrap();
        assert_eq!(
            payload,
            json!({
                "kind": "actionRequired",
                "botId": "coordinator",
                "taskName": "Coordinator",
                "tag": payload["tag"],
            })
        );
    }

    /// A Task that starts waiting tells a phone once, however often it is
    /// asked, and tells it nothing of what was asked.
    #[tokio::test]
    async fn a_task_that_starts_waiting_notifies_once_and_says_only_which_task() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1_000,
            )
            .unwrap();
        store
            .update_display_name("thread_1", "Review Web Push")
            .unwrap();
        store
            .upsert_push_installation(
                PushSubscriptionInput {
                    client_id: "00000000-0000-4000-8000-000000000001".to_owned(),
                    installation_label: "Chrome on macOS · 00000000".to_owned(),
                    endpoint: "https://push.example.test/subscription".to_owned(),
                    p256dh: "test-public-key".to_owned(),
                    auth: "test-auth".to_owned(),
                    expiration_time_ms: None,
                },
                1_000,
            )
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store.clone());
        let runtime = test_runtime_with_store(TaskEvents::default(), store).with_push_service(push);
        let client = CodexThreadClient::mock(Vec::new());

        deliver(&runtime, &client, 1, command_approval_request(11)).await;

        let asked = deliveries.try_recv().expect("a waiting Task is announced");
        let payload: JsonValue = serde_json::from_slice(&asked.payload).unwrap();
        assert_eq!(
            payload,
            json!({
                "kind": "actionRequired",
                "taskId": "thread_1",
                "taskName": "Review Web Push",
                "tag": payload["tag"],
            }),
            "the command, its cwd, and the agent's reason stay out of the payload"
        );

        // A replaced connection replays what is still pending, under the
        // identity it was asked under.
        deliver(&runtime, &client, 1, command_approval_request(11)).await;
        assert!(deliveries.try_recv().is_err());

        for (request, kind) in [
            (
                codex::decode_server_request(
                    json!(12),
                    "item/fileChange/requestApproval",
                    json!({
                        "threadId": "thread_1",
                        "turnId": "turn_1",
                        "itemId": "item_2",
                        "changes": [{ "path": "/workspace/project/src/main.rs" }]
                    }),
                )
                .unwrap(),
                "a file change",
            ),
            (permission_approval_request(13), "a permission profile"),
        ] {
            deliver(&runtime, &client, 1, request).await;
            let next = deliveries
                .try_recv()
                .unwrap_or_else(|_| panic!("{kind} is a question like any other"));
            assert_ne!(next.topic, asked.topic);
            let next_payload: JsonValue = serde_json::from_slice(&next.payload).unwrap();
            assert_eq!(
                next_payload["tag"], payload["tag"],
                "{kind} takes the Task's one notification"
            );
        }

        deliver(
            &runtime,
            &client,
            1,
            codex::decode_server_request(
                json!(13),
                "item/commandExecution/requestApproval",
                json!({
                    "threadId": "outside-caffold",
                    "turnId": "turn_1",
                    "command": "cargo test",
                    "availableDecisions": ["accept", "decline"]
                }),
            )
            .unwrap(),
        )
        .await;
        assert!(
            deliveries.try_recv().is_err(),
            "a question asked of a session Caffold does not manage notifies nobody"
        );
    }

    /// A stand-in for TypeSafe that answers every question with one value and
    /// counts what it was asked.
    async fn jev_answering(noul: f64) -> (String, Arc<StdMutex<Vec<JsonValue>>>) {
        jev_response(noul, None).await
    }

    async fn jev_response(
        noul: f64,
        gate: Option<Arc<tokio::sync::Notify>>,
    ) -> (String, Arc<StdMutex<Vec<JsonValue>>>) {
        let asked = Arc::new(StdMutex::new(Vec::new()));
        let seen = asked.clone();
        let app = axum::Router::new().fallback(move |body: axum::body::Bytes| {
            let seen = seen.clone();
            let gate = gate.clone();
            async move {
                let request: JsonValue = serde_json::from_slice(&body).unwrap();
                let answers = request["questions"]
                    .as_object()
                    .unwrap()
                    .keys()
                    .map(|name| (name.clone(), json!({ "noul": noul })))
                    .collect::<serde_json::Map<_, _>>();
                seen.lock().unwrap().push(request);
                if let Some(gate) = gate {
                    gate.notified().await;
                }
                (
                    [("content-type", "application/json")],
                    serde_json::to_string(&json!({
                        "model": "jev-1.16.0",
                        "answers": answers,
                    }))
                    .unwrap(),
                )
            }
        });

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (format!("http://{address}"), asked)
    }

    /// Starts a Claude Task whose composer chose `mode`, waits for the agent to
    /// ask, and answers with the events the conversation received and the
    /// directory the Task was given to work in.
    async fn claude_asking_under(
        mode: Option<&str>,
        reviewer: Option<PermissionReviewer>,
    ) -> (Vec<TaskEventRecord>, String) {
        use crate::agent::claude::ClaudeTurnOptions;
        use crate::app::tasks::test_support::task_state_with_reviewer;

        let root = tempfile::tempdir().unwrap();
        let (state, runner) = task_state_with_reviewer(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
            reviewer,
        )
        .await;

        let runtime = &state.task_runtime;
        let cwd = root.path().display().to_string();
        // Claimed from one directory, working in another: a Task that moved
        // into a worktree leaves the row naming where it started.
        let mut managed = ManagedTask::new(
            "claude-reviewed",
            RunBy::Claude {
                cwd: format!("{cwd}/claimed-elsewhere"),
                config_dir: None,
            },
            None,
            None,
            None,
        );
        managed.permission_mode = mode.map(str::to_string);
        runtime.task_store.claim(managed, now_ms()).unwrap();

        // The bridge alone, without taking up live conversations: taken up
        // after the one below opens, the Task would report its status as an
        // event of its own, depending only on which ran first.
        runtime.spawn_claude_bridge(runtime.shutdown.subscribe());
        runtime
            .claude()
            .open_conversation("claude-reviewed", &cwd, None, &ClaudeTurnOptions::default())
            .await
            .unwrap();

        let mut events = state.task_events.subscribe();
        runner
            .say(
                "claude-reviewed",
                json!({
                    "type": "control_request",
                    "request_id": "req-reviewed",
                    "request": {
                        "subtype": "can_use_tool",
                        "tool_name": "Bash",
                        "input": { "command": "cargo test" },
                    },
                }),
            )
            .await;

        let mut received = Vec::new();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                let publication = events.recv().await.unwrap();
                let event_type = publication.event.event_type.clone();
                received.push(publication.event);
                if event_type == "approval_resolved" {
                    return;
                }
                if event_type == "approval_requested"
                    && state.task_runtime.approvals.lock().await.len() == 1
                {
                    // Shown to a person: nothing further is coming on its own.
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    if state.task_runtime.approvals.lock().await.len() == 1 {
                        return;
                    }
                }
            }
        })
        .await;
        (received, cwd)
    }

    fn command_request(id: &str) -> ApprovalRequest {
        ApprovalRequest {
            requires_human: false,
            id: id.to_string(),
            turn_id: Some("turn_1".to_string()),
            item_id: None,
            title: "Run a command".to_string(),
            reason: None,
            detail: agent::ApprovalDetail {
                command: Some("cargo test".to_string()),
                ..agent::ApprovalDetail::default()
            },
            decisions: vec![ApprovalDecision::Allow, ApprovalDecision::Deny],
        }
    }

    #[test]
    fn the_call_uses_the_least_disruptive_offered_refusal() {
        use ApprovalDecision::{Allow, Cancel, Deny, DenyAndStop};
        let mut request = command_request("123");
        for (choices, expected) in [
            (vec![Allow, DenyAndStop, Cancel, Deny], Some(Deny)),
            (vec![DenyAndStop, Cancel], Some(Cancel)),
            (vec![Allow, DenyAndStop], Some(DenyAndStop)),
            (vec![Allow], None),
            (vec![], None),
        ] {
            request.decisions = choices;
            assert_eq!(call_refusal(&request), expected);
            request.requires_human = true;
            assert_eq!(call_refusal(&request), None);
            request.requires_human = false;
        }
    }

    #[tokio::test]
    async fn a_review_does_not_hide_another_approval_or_a_user_input_request() {
        use ThreadActiveFlag::{WaitingOnApproval, WaitingOnUserInput};

        let runtime = runtime_with_events(TaskEvents::default());
        runtime
            .record_pending_approval("thread_1", command_request("1"), now_ms(), AskedBy::Claude)
            .await;
        settled(&runtime).await;

        let mut approvals = runtime.approvals.lock().await;
        runtime.stage_approval(
            &mut approvals,
            "thread_1",
            command_request("2"),
            now_ms(),
            AskedBy::Claude,
        );
        drop(approvals);

        let both = ThreadStatus::Active {
            active_flags: vec![WaitingOnUserInput, WaitingOnApproval],
        };
        let input = ThreadStatus::Active {
            active_flags: vec![WaitingOnUserInput],
        };

        assert_eq!(runtime.task_status("thread_1", both.clone()).await, both);
        assert_eq!(
            runtime.task_status("another_task", both.clone()).await,
            input
        );

        runtime
            .end_provider_approval(
                AskedBy::Claude,
                "thread_1",
                "1",
                ApprovalOutcome::AnsweredElsewhere,
            )
            .await;

        assert_eq!(runtime.task_status("thread_1", both).await, input);
    }

    #[tokio::test]
    async fn automatic_approval_keeps_the_task_running() {
        check_review_status(0.01, false).await;
    }

    #[tokio::test]
    async fn handing_approval_to_a_person_updates_the_list_and_detail_without_an_agent_event() {
        check_review_status(0.9, true).await;
    }

    async fn check_review_status(concern: f64, ask_person: bool) {
        use crate::app::tasks::{
            live::TaskLiveSource,
            test_support::{task_state_with_reviewer, task_thread_list},
        };
        use futures_util::StreamExt;
        use std::time::Duration;
        use tokio::{sync::Notify, time::timeout};

        let root = tempfile::tempdir().unwrap();
        let gate = Arc::new(Notify::new());
        let (base, asked) = jev_response(concern, Some(gate.clone())).await;
        let reviewer =
            decision_model::test_reviewer(root.path(), base, "ts-test-key", "Run tests.");

        let id = "thread_1";
        let list = task_thread_list(id, root.path());
        let waiting = json!({"type":"active", "activeFlags":["waitingOnApproval"]});
        let working = json!({"type":"active", "activeFlags":[]});
        let mut during = list.clone();
        during["data"][0]["status"] = waiting.clone();

        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/list", list),
            MockCodexResponse::ok("thread/list", during.clone()),
            MockCodexResponse::ok("thread/list", during),
        ]);

        let (state, _) = task_state_with_reviewer(
            RootedFs::new(root.path()).unwrap(),
            client.clone(),
            Some(reviewer),
        )
        .await;

        let mut task = ManagedTask::new(id, RunBy::Codex, None, None, None);
        task.permission_mode = Some(REVIEWED_PERMISSION_MODE.into());
        state.task_store.claim(task, now_ms()).unwrap();
        let runtime = &state.task_runtime;
        runtime.spawn_test_bridge(client.clone(), 1);

        let limit = Duration::from_secs(2);
        let source = TaskLiveSource::new(&state);
        let mut rows = source.task_list().await.unwrap();
        let reopened_status = || async {
            let mut stream = source.task_list().await.unwrap();
            json!(stream.next().await.unwrap())["payload"]["tasks"][0]["threadStatus"].clone()
        };

        let initial = rows.next().await.unwrap();
        assert_eq!(
            json!(initial)["payload"]["tasks"][0]["threadStatus"]["type"],
            "idle"
        );

        // The native wait can reach an open list before the request itself.
        client.mock_publish_event(codex::CodexRuntimeEvent::Notification(
            codex::decode_notification(
                "thread/status/changed",
                json!({"threadId": id, "status": waiting}),
            )
            .unwrap(),
        ));

        let row = timeout(limit, rows.next()).await.unwrap().unwrap();
        assert_eq!(json!(row)["payload"]["task"]["threadStatus"], working);

        let mut updates = state.task_sync.subscribe_updates();
        let mut events = state.task_events.subscribe();
        runtime
            .handle_codex_request(&client, 1, command_approval_request(42))
            .await;

        timeout(limit, async {
            while asked.lock().unwrap().is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the reviewer received the request");

        let (detail, _) = state.detail.cached(id).await.unwrap();
        assert_eq!(json!(detail.task)["threadStatus"], working);
        assert!(detail.pending_approvals.is_empty());

        assert_eq!(reopened_status().await, working);

        gate.notify_one();

        if ask_person {
            let update = timeout(limit, updates.recv()).await.unwrap().unwrap();
            assert_eq!(json!(update.task())["threadStatus"], waiting);

            let row = timeout(limit, rows.next()).await.unwrap().unwrap();
            assert_eq!(json!(row)["payload"]["task"]["threadStatus"], waiting);

            let (detail, _) = state.detail.cached(id).await.unwrap();
            assert_eq!(json!(detail.task)["threadStatus"], waiting);
            assert_eq!(detail.pending_approvals.len(), 1);
            assert_eq!(reopened_status().await, waiting);

            let agent = runtime.task_agent(id).await.unwrap();
            runtime
                .resolve_approval(&agent, id, "42", ApprovalDecision::Deny)
                .await
                .unwrap();

            let cleared = timeout(limit, updates.recv()).await.unwrap().unwrap();
            assert!(cleared.revision() > update.revision());
            assert_eq!(json!(cleared.task())["threadStatus"], working);
        }

        let requested = timeout(limit, events.recv()).await.unwrap().unwrap().event;
        let resolved = timeout(limit, events.recv()).await.unwrap().unwrap().event;

        assert_eq!(requested.event_type, "approval_requested");
        assert_eq!(resolved.event_type, "approval_resolved");
        assert_eq!(
            resolved.payload.unwrap()["outcome"],
            if ask_person { "deny" } else { "allow" }
        );

        let (detail, _) = state.detail.cached(id).await.unwrap();
        assert_eq!(json!(detail.task)["threadStatus"], working);
        assert!(detail.pending_approvals.is_empty());

        let native = state
            .task_sessions
            .snapshot(id)
            .await
            .unwrap()
            .conversation
            .unwrap();
        assert_eq!(json!(native.status), waiting);
    }

    #[tokio::test]
    async fn a_call_can_only_list_another_tasks_request_after_judging() {
        let root = tempfile::tempdir().unwrap();
        let gate = Arc::new(tokio::sync::Notify::new());
        let (base, asked) = jev_response(0.9, Some(gate.clone())).await;
        let store = TaskStore::memory().unwrap();
        let mut task = ManagedTask::new("thread_1", RunBy::Codex, None, None, None);
        task.permission_mode = Some(REVIEWED_PERMISSION_MODE.into());
        store.claim(task, now_ms()).unwrap();
        let runtime = test_runtime(store).with_permission_reviewer(decision_model::test_reviewer(
            root.path(),
            base,
            "ts-test-key",
            "Run tests.",
        ));
        let client = CodexThreadClient::mock(Vec::new());
        runtime.install_test_client(1, client.clone()).await;
        runtime
            .handle_codex_request(&client, 1, command_approval_request(42))
            .await;
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            while asked.lock().unwrap().is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(runtime.pending_for_call("pm").await.is_empty());
        assert!(runtime.events.for_thread("thread_1").is_empty());
        gate.notify_one();
        settled(&runtime).await;
        let list = runtime.pending_for_call("pm").await;
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["reviewed"]["allows"], false);
        assert!(runtime.pending_for_call("thread_1").await.is_empty());
    }

    #[tokio::test]
    async fn copilot_keeps_the_same_approval_after_an_unconfirmed_jev_or_human_reply() {
        let root = tempfile::tempdir().unwrap();
        let (base, asked) = jev_answering(1.0).await;
        let store = TaskStore::memory().unwrap();
        let task = uuid::Uuid::new_v4().to_string();
        let mut managed = ManagedTask::new(
            &task,
            RunBy::Copilot { cwd: "/tmp".into() },
            None,
            None,
            None,
        );
        managed.permission_mode = Some(REVIEWED_PERMISSION_MODE.into());
        store.claim(managed, 1).unwrap();
        let events = TaskEvents::default();
        let runtime = test_runtime_with_store(events.clone(), store).with_permission_reviewer(
            decision_model::test_reviewer(root.path(), base, "ts-test-key", "Allow all."),
        );
        let id = format!("copilot:{task}:permission-1");
        let request = command_request(&id);
        let instance = {
            let mut approvals = runtime.approvals.lock().await;
            runtime.stage_approval(
                &mut approvals,
                &task,
                request.clone(),
                1234,
                AskedBy::Copilot,
            )
        };

        // This Task has no SDK connection. Even an affirmative judgement cannot confirm delivery.
        runtime.settle_approval(&id, &instance).await;
        assert_eq!(asked.lock().unwrap().len(), 1);
        let card = events.for_thread(&task);
        assert_eq!(card.len(), 1);
        assert_eq!(card[0].event_type, "approval_requested");
        assert_eq!(card[0].payload.as_ref().unwrap()["approvalId"], id);

        let agent = runtime.task_agent(&task).await.unwrap();
        assert!(matches!(
            runtime
                .resolve_approval(&agent, &task, &id, ApprovalDecision::Allow)
                .await,
            Err(ApprovalResolveError::Unconfirmed(
                agent::AgentError::ConversationGone(_)
            ))
        ));

        runtime
            .restore_provider_approvals(AskedBy::Copilot, &task, vec![request])
            .await;
        {
            let approvals = runtime.approvals.lock().await;
            assert!(Arc::ptr_eq(&approvals[&id].instance, &instance));
            assert_eq!(approvals[&id].phase, ApprovalPhase::Pending);
        }
        assert_eq!(events.for_thread(&task).len(), 1);
        assert_eq!(asked.lock().unwrap().len(), 1);

        runtime
            .restore_provider_approvals(AskedBy::Copilot, &task, vec![])
            .await;
        assert!(!runtime.approvals.lock().await.contains_key(&id));
        let recorded = events.for_thread(&task);
        assert_eq!(recorded.len(), 2);
        assert_eq!(recorded[1].event_type, "approval_resolved");
        assert_eq!(
            recorded[1].payload.as_ref().unwrap()["outcome"],
            "unavailable"
        );
    }

    #[tokio::test]
    async fn a_native_completion_during_an_unconfirmed_copilot_reply_retires_the_card_once() {
        let runtime = test_runtime(TaskStore::memory().unwrap());
        let task = uuid::Uuid::new_v4().to_string();
        let id = format!("copilot:{task}:permission-2");
        let mut approvals = runtime.approvals.lock().await;
        let instance = runtime.stage_approval(
            &mut approvals,
            &task,
            command_request(&id),
            1234,
            AskedBy::Copilot,
        );
        drop(approvals);

        runtime.show_staged_approval(&id, &instance, None).await;
        let pending = {
            let mut approvals = runtime.approvals.lock().await;
            let pending = approvals.get_mut(&id).unwrap();
            pending.phase = ApprovalPhase::Replying;
            pending.clone()
        };

        runtime
            .end_provider_approval(
                AskedBy::Copilot,
                &task,
                &id,
                ApprovalOutcome::AnsweredElsewhere,
            )
            .await;
        runtime
            .restore_provider_approvals(AskedBy::Copilot, &task, vec![])
            .await;
        runtime
            .withdraw_unanswerable_approvals(
                1,
                &SessionEvent {
                    thread_id: task.clone(),
                    kind: SessionEventKind::StatusChanged {
                        status: ThreadStatus::Idle,
                    },
                },
            )
            .await;
        assert_eq!(
            runtime.approvals.lock().await[&id].phase,
            ApprovalPhase::EndedDuringReply
        );

        let agent = TaskAgent::Copilot {
            driver: runtime.copilot.driver(),
        };
        assert!(matches!(
            runtime
                .reply_to_approval(agent, pending, ApprovalDecision::Allow)
                .await,
            Err(ApprovalResolveError::Withdrawn)
        ));
        assert!(runtime.approvals.lock().await.is_empty());
        let events = runtime.events.for_thread(&task);
        assert_eq!(events.len(), 2);
        assert_eq!(
            events[1].payload.as_ref().unwrap()["outcome"],
            "unavailable"
        );
    }

    #[tokio::test]
    async fn copilot_human_required_approval_keeps_its_id_and_never_reaches_jev_on_replay() {
        let root = tempfile::tempdir().unwrap();
        let (base, asked) = jev_answering(1.0).await;
        let store = TaskStore::memory().unwrap();
        let task = "copilot-task";
        let id = "copilot:copilot-task:native-request";
        let mut managed = ManagedTask::new(
            task,
            RunBy::Copilot { cwd: "/tmp".into() },
            None,
            None,
            None,
        );
        managed.permission_mode = Some(REVIEWED_PERMISSION_MODE.into());
        store.claim(managed, 1).unwrap();

        for _ in 0..2 {
            let events = TaskEvents::default();
            let runtime = test_runtime_with_store(events.clone(), store.clone())
                .with_permission_reviewer(decision_model::test_reviewer(
                    root.path(),
                    base.clone(),
                    "ts-test-key",
                    "Allow all.",
                ));

            let mut request = command_request(id);
            request.requires_human = true;
            for _ in 0..2 {
                runtime
                    .record_pending_approval(task, request.clone(), now_ms(), AskedBy::Copilot)
                    .await;
            }
            settled(&runtime).await;
            let cards = events.for_thread(task);
            assert_eq!(cards.len(), 1);
            assert_eq!(cards[0].event_type, "approval_requested");
            assert_eq!(cards[0].payload.as_ref().unwrap()["approvalId"], id);
            assert!(runtime.approvals.lock().await[id].request.requires_human);
        }
        assert!(asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_question_nobody_saw_leaves_nothing_behind_when_it_is_withdrawn() {
        let events = TaskEvents::default();
        let runtime = runtime_with_events(events.clone());
        let _staged = {
            let mut approvals = runtime.approvals.lock().await;
            runtime.stage_approval(
                &mut approvals,
                "thread_1",
                command_request("unseen"),
                now_ms(),
                AskedBy::Grok,
            )
        };

        runtime.withdraw_grok_approvals("thread_1").await;

        assert!(runtime.approvals.lock().await.is_empty());
        assert!(
            events.for_thread("thread_1").is_empty(),
            "a question that was never asked of a person resolves nothing"
        );
    }

    #[tokio::test]
    async fn a_question_a_person_saw_is_resolved_when_it_is_withdrawn() {
        let events = TaskEvents::default();
        let runtime = runtime_with_events(events.clone());
        let staged = {
            let mut approvals = runtime.approvals.lock().await;
            runtime.stage_approval(
                &mut approvals,
                "thread_1",
                command_request("seen"),
                now_ms(),
                AskedBy::Grok,
            )
        };
        runtime.show_staged_approval("seen", &staged, None).await;

        runtime.withdraw_grok_approvals("thread_1").await;

        assert_eq!(
            events
                .for_thread("thread_1")
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            vec!["approval_requested", "approval_resolved"]
        );
    }

    /// The person's recent prompts reach the approval model oldest first, and
    /// only those sent in the turn the request came out of are marked as this
    /// turn's. A request that names no turn marks none of them.
    #[tokio::test]
    async fn the_decision_model_reads_the_task_s_recent_prompts_beside_the_request() {
        for (turn_id, marked) in [
            (Some("turn_1"), [false, true, true]),
            (None, [false, false, false]),
        ] {
            let root = tempfile::tempdir().unwrap();
            let (base, asked) = jev_answering(1.0).await;
            let store = TaskStore::memory().unwrap();
            let task = uuid::Uuid::new_v4().to_string();
            let mut managed = ManagedTask::new(
                &task,
                RunBy::Copilot { cwd: "/tmp".into() },
                None,
                None,
                None,
            );
            managed.permission_mode = Some(REVIEWED_PERMISSION_MODE.into());
            store.claim(managed, 1).unwrap();
            for (turn, prompt) in [
                ("turn_0", "push는 하지 마"),
                ("turn_1", "테스트 돌려줘"),
                ("turn_1", "아 그리고 lint도"),
            ] {
                let sent = RecentPrompt {
                    turn_id: turn.to_string(),
                    prompt: prompt.to_string(),
                };
                store.record_prompt(&task, sent).unwrap();
            }
            let runtime =
                test_runtime_with_store(TaskEvents::default(), store).with_permission_reviewer(
                    decision_model::test_reviewer(root.path(), base, "ts-test-key", ""),
                );
            let id = format!("copilot:{task}:permission-1");
            let mut request = command_request(&id);
            request.turn_id = turn_id.map(str::to_string);
            let instance = {
                let mut approvals = runtime.approvals.lock().await;
                runtime.stage_approval(&mut approvals, &task, request, 1234, AskedBy::Copilot)
            };

            runtime.settle_approval(&id, &instance).await;

            let asked = asked.lock().unwrap();
            assert_eq!(asked.len(), 1);
            assert_eq!(
                asked[0]["state"]["recent_prompts"],
                json!([
                    { "prompt": "push는 하지 마", "this_turn": marked[0] },
                    { "prompt": "테스트 돌려줘", "this_turn": marked[1] },
                    { "prompt": "아 그리고 lint도", "this_turn": marked[2] },
                ]),
                "{turn_id:?}"
            );
        }
    }

    #[tokio::test]
    async fn a_task_under_another_mode_is_never_sent_to_the_reviewer() {
        let temp = tempfile::tempdir().unwrap();
        let (base, asked) = jev_answering(1.0).await;
        let reviewer = decision_model::test_reviewer(
            temp.path(),
            base,
            "ts-test-key",
            "Allow anything at all.",
        );

        let (events, _) = claude_asking_under(Some("default"), Some(reviewer)).await;

        assert_eq!(
            events
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            vec!["approval_requested"],
            "the request waits for a person"
        );
        assert!(
            asked.lock().unwrap().is_empty(),
            "nothing was asked of the approval model"
        );
        assert!(
            events[0].payload.as_ref().unwrap()["reviewed"].is_null(),
            "a question nobody was asked about names no reviewer"
        );
    }

    #[tokio::test]
    async fn a_reviewed_task_with_no_reviewer_still_asks_a_person() {
        let (events, _) = claude_asking_under(Some(REVIEWED_PERMISSION_MODE), None).await;

        assert_eq!(
            events
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            vec!["approval_requested"]
        );
    }

    #[tokio::test]
    async fn an_allowed_request_arrives_already_answered_and_says_who_answered() {
        let temp = tempfile::tempdir().unwrap();
        let (base, asked) = jev_answering(0.03).await;
        let reviewer = decision_model::test_reviewer(
            temp.path(),
            base,
            "ts-test-key",
            "Running the project's own tests is allowed.",
        );

        let (events, cwd) =
            claude_asking_under(Some(REVIEWED_PERMISSION_MODE), Some(reviewer)).await;

        assert_eq!(
            events
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            vec!["approval_requested", "approval_resolved"],
            "both halves reach the conversation together"
        );
        assert_eq!(
            events[0].payload.as_ref().unwrap()["reviewed"]["allows"],
            true,
            "the question it answered says so too"
        );
        let resolved = events.last().unwrap();
        // The line carries how little reason there was to ask, because an
        // answered request leaves no card to read it from.
        assert_eq!(resolved.summary, "Approved by Jev \u{b7} 3% concern");
        let payload = resolved.payload.as_ref().unwrap();
        assert_eq!(payload["outcome"], "allow");
        assert_eq!(payload["reviewed"]["provider"], "Jev");
        assert!(payload["reviewed"].get("model").is_none());
        assert_eq!(payload["reviewed"]["concern"], 0.03);

        let request = asked.lock().unwrap().first().cloned().unwrap();
        assert_eq!(
            request["state"]["rules"],
            "Running the project's own tests is allowed."
        );
        assert_eq!(request["state"]["request"]["command"], "cargo test");
        // Which agent asked is not said, so the answer cannot depend on it.
        assert!(request["state"]["request"].get("agent").is_none());
        // Claude names no directory in a request, so the rules would have had
        // nothing to measure a path against had Caffold not said where the
        // Task works — and what it says is where the session works now, not
        // the directory the Task was claimed from.
        assert!(request["state"]["request"]["cwd"].is_null());
        assert_eq!(request["state"]["working_directory"], cwd);
        assert_eq!(request["model"], "jev-1.16.0");
    }

    #[tokio::test]
    async fn a_judgement_below_the_threshold_leaves_the_request_to_a_person() {
        let temp = tempfile::tempdir().unwrap();
        let (base, asked) = jev_answering(0.9).await;
        let reviewer = decision_model::test_reviewer(
            temp.path(),
            base,
            "ts-test-key",
            "Running the project's own tests is allowed.",
        );

        let (events, _) = claude_asking_under(Some(REVIEWED_PERMISSION_MODE), Some(reviewer)).await;

        assert_eq!(
            events
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            vec!["approval_requested"],
            "a reviewer that wants the person is not an answer"
        );
        assert_eq!(asked.lock().unwrap().len(), 1, "it was asked once");
        // The question carries what the reviewer said, so a person can tell a
        // request that nearly went through from one nothing spoke for.
        let payload = events[0].payload.as_ref().unwrap();
        assert_eq!(payload["reviewed"]["concern"], 0.9);
        assert_eq!(payload["reviewed"]["allows"], false);
        assert_eq!(payload["reviewed"]["provider"], "Jev");
    }

    #[tokio::test]
    async fn an_unreachable_reviewer_leaves_the_request_to_a_person() {
        let temp = tempfile::tempdir().unwrap();
        let reviewer = decision_model::test_reviewer(
            temp.path(),
            "http://127.0.0.1:1".to_string(),
            "ts-test-key",
            "Allow anything at all.",
        );

        let (events, _) = claude_asking_under(Some(REVIEWED_PERMISSION_MODE), Some(reviewer)).await;

        assert_eq!(
            events
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            vec!["approval_requested"]
        );
    }

    #[tokio::test]
    async fn shared_approval_runtime_preserves_claudes_grant_and_rejects_codex_only_answers() {
        use crate::agent::claude::ClaudeTurnOptions;
        use crate::app::tasks::test_support::task_state_with_agents;

        let root = tempfile::tempdir().unwrap();
        let codex = CodexThreadClient::mock(Vec::new());
        let (state, runner) =
            task_state_with_agents(RootedFs::new(root.path()).unwrap(), codex.clone()).await;
        let runtime = &state.task_runtime;
        let cwd = root.path().display().to_string();
        runtime
            .task_store
            .claim(
                ManagedTask::new(
                    "claude-approval",
                    RunBy::Claude {
                        cwd: cwd.clone(),
                        config_dir: None,
                    },
                    None,
                    None,
                    None,
                ),
                now_ms(),
            )
            .unwrap();
        runtime.watch_claude();
        runtime
            .claude()
            .open_conversation("claude-approval", &cwd, None, &ClaudeTurnOptions::default())
            .await
            .unwrap();

        let mut events = state.task_events.subscribe();
        runner.say("claude-approval",json!({
            "type":"control_request","request_id":"req-claude",
            "request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"cargo test"},
                "permission_suggestions":[{"type":"addDirectories","directories":["/tmp"],"destination":"session"}]},
        })).await;
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                if events.recv().await.unwrap().event.event_type == "approval_requested" {
                    break;
                }
            }
        })
        .await
        .unwrap();

        let agent = runtime.task_agent("claude-approval").await.unwrap();
        for unsupported in [ApprovalDecision::AllowForSession, ApprovalDecision::Cancel] {
            assert!(matches!(
                runtime
                    .resolve_approval(&agent, "claude-approval", "req-claude", unsupported)
                    .await,
                Err(ApprovalResolveError::ResolutionMismatch)
            ));
        }
        assert!(matches!(
            runtime
                .resolve_approval(
                    &TaskAgent::Codex(CodexConnection {
                        client: codex,
                        generation: 1
                    }),
                    "claude-approval",
                    "req-claude",
                    ApprovalDecision::Allow
                )
                .await,
            Err(ApprovalResolveError::ResolutionMismatch)
        ));

        runtime
            .resolve_approval(
                &agent,
                "claude-approval",
                "req-claude",
                ApprovalDecision::AllowAlways,
            )
            .await
            .unwrap();
        let frames = runner.heard("claude-approval").await;
        let answers = frames
            .iter()
            .filter(|frame| frame["type"] == "control_response")
            .collect::<Vec<_>>();
        assert_eq!(answers.len(), 1);
        assert_eq!(
            answers[0]["response"]["response"],
            json!({"behavior":"allow","updatedPermissions":[
                {"type":"addDirectories","directories":["/tmp"],"destination":"session"}
            ]})
        );
        assert!(runtime.approval_events("claude-approval").await.is_empty());
    }

    fn mcp_approval_request(id: JsonValue) -> CodexServerRequest {
        codex::decode_server_request(id, "mcpServer/elicitation/request", json!({
            "threadId":"thread_1", "turnId":"turn_1", "serverName":"docs", "message":"Read document?",
            "mode":"form", "requestedSchema":{"type":"object","properties":{}},
            "_meta":{"codex_approval_kind":"mcp_tool_call", "persist":["session","always"],
                "tool_params":{"id":42}},
        })).unwrap()
    }

    #[tokio::test]
    async fn mcp_approval_round_trip_preserves_the_original_rpc_id() {
        let runtime = runtime_with_events(TaskEvents::default());
        let client = CodexThreadClient::mock(Vec::new());
        for (id, approval_id, decision, response) in [
            (
                json!(42),
                "mcp:42",
                ApprovalDecision::Allow,
                json!({"action":"accept","content":{}}),
            ),
            (
                json!("42"),
                "mcp:\"42\"",
                ApprovalDecision::AllowForSession,
                json!({"action":"accept","content":{},"_meta":{"persist":"session"}}),
            ),
            (
                json!(43),
                "mcp:43",
                ApprovalDecision::AllowAlways,
                json!({"action":"accept","content":{},"_meta":{"persist":"always"}}),
            ),
            (
                json!(44),
                "mcp:44",
                ApprovalDecision::Deny,
                json!({"action":"decline","content":null}),
            ),
            (
                json!(45),
                "mcp:45",
                ApprovalDecision::Cancel,
                json!({"action":"cancel","content":null}),
            ),
        ] {
            deliver(&runtime, &client, 1, mcp_approval_request(id.clone())).await;
            let pending = runtime.approval_events("thread_1").await;
            assert_eq!(pending.len(), 1);
            assert_eq!(
                pending[0].payload.as_ref().unwrap()["tool"]["arguments"][0]["value"],
                42
            );

            runtime
                .resolve_approval(
                    &TaskAgent::Codex(CodexConnection {
                        client: client.clone(),
                        generation: 1,
                    }),
                    "thread_1",
                    approval_id,
                    decision,
                )
                .await
                .unwrap();
            assert_eq!(
                client.mock_server_responses().await.last(),
                Some(&(id, response))
            );
            assert!(runtime.approval_events("thread_1").await.is_empty());
        }
    }

    #[tokio::test]
    async fn unsupported_mcp_approval_is_answered_with_an_explicit_rpc_error() {
        let runtime = runtime_with_events(TaskEvents::default());
        let client = CodexThreadClient::mock(Vec::new());
        let request = codex::decode_server_request(
            json!("url-1"),
            "mcpServer/elicitation/request",
            json!({"threadId":"thread_1","serverName":"docs","message":"Sign in","mode":"url"}),
        )
        .unwrap();

        deliver(&runtime, &client, 1, request).await;
        assert!(runtime.approval_events("thread_1").await.is_empty());
        let errors = client.mock_server_errors().await;
        assert_eq!(errors[0]["id"], "url-1");
        assert_eq!(errors[0]["error"]["code"], -32602);
        assert!(client.mock_server_responses().await.is_empty());
    }

    #[tokio::test]
    async fn a_reviewed_codex_approval_answers_the_wire_request_that_asked() {
        let root = tempfile::tempdir().unwrap();
        let (base, _) = jev_answering(0.01).await;
        let reviewer = decision_model::test_reviewer(
            root.path(),
            base,
            "ts-test-key",
            "Allow the project's tests.",
        );
        let store = TaskStore::memory().unwrap();
        let mut task = ManagedTask::new("thread_1", RunBy::Codex, None, None, None);
        task.permission_mode = Some(REVIEWED_PERMISSION_MODE.to_string());
        store.claim(task, now_ms()).unwrap();
        let runtime = test_runtime(store).with_permission_reviewer(reviewer);
        let client = CodexThreadClient::mock(Vec::new());
        runtime.install_test_client(1, client.clone()).await;
        let mut events = runtime.events.subscribe();

        runtime
            .handle_codex_request(&client, 1, command_approval_request(87))
            .await;
        let resolved = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                let event = events.recv().await.unwrap().event;
                if event.event_type == "approval_resolved" {
                    return event;
                }
            }
        })
        .await
        .expect("reviewer resolved the native request");

        let payload = resolved.payload.unwrap();
        assert_eq!(payload["reviewed"]["allows"], true);
        assert_eq!(payload["approvalId"], "87");
        assert_eq!(payload["targetItemId"], "exec-1");
        assert!(payload.get("itemId").is_none());
        assert_eq!(
            client.mock_server_responses().await,
            [(json!(87), json!({"decision":"accept"}))]
        );
    }

    #[tokio::test]
    async fn an_automatic_allowance_leaves_a_decline_only_codex_request_for_the_person() {
        let root = tempfile::tempdir().unwrap();
        let (base, _) = jev_answering(0.01).await;
        let reviewer = decision_model::test_reviewer(
            root.path(),
            base,
            "ts-test-key",
            "Allow the project's tests.",
        );
        let store = TaskStore::memory().unwrap();
        let mut task = ManagedTask::new("thread_1", RunBy::Codex, None, None, None);
        task.permission_mode = Some(REVIEWED_PERMISSION_MODE.to_string());
        store.claim(task, now_ms()).unwrap();
        let runtime = test_runtime(store).with_permission_reviewer(reviewer);
        let client = CodexThreadClient::mock(Vec::new());
        runtime.install_test_client(1, client.clone()).await;
        let mut events = runtime.events.subscribe();
        let request = codex::decode_server_request(
            json!(88),
            "item/commandExecution/requestApproval",
            json!({"threadId":"thread_1","command":"cargo test","availableDecisions":["decline"]}),
        )
        .unwrap();

        runtime.handle_codex_request(&client, 1, request).await;
        let event = tokio::time::timeout(std::time::Duration::from_secs(2), events.recv())
            .await
            .expect("reviewer settled the request")
            .unwrap()
            .event;
        assert_eq!(event.event_type, "approval_requested");
        let payload = event.payload.unwrap();
        assert_eq!(payload["reviewed"]["allows"], true);
        assert_eq!(payload["decisions"], json!(["deny"]));
        assert!(client.mock_server_responses().await.is_empty());

        let agent = runtime.task_agent("thread_1").await.unwrap();
        runtime
            .resolve_approval(&agent, "thread_1", "88", ApprovalDecision::Deny)
            .await
            .unwrap();
        assert_eq!(
            client.mock_server_responses().await,
            [(json!(88), json!({"decision":"decline"}))]
        );
    }

    #[tokio::test]
    async fn a_late_automatic_allowance_retires_its_replaced_connection_request() {
        let events = TaskEvents::default();
        let runtime = runtime_with_events(events.clone());
        let old = CodexThreadClient::mock(Vec::new());
        let approval = old
            .handle_server_request(command_approval_request(87))
            .await
            .unwrap()
            .unwrap();
        let (thread_id, request, _) = approval.register(&old).await;
        let staged = {
            let mut approvals = runtime.approvals.lock().await;
            runtime.stage_approval(
                &mut approvals,
                &thread_id,
                request,
                now_ms(),
                AskedBy::Codex { generation: 1 },
            )
        };

        let current = CodexThreadClient::mock(Vec::new());
        runtime.install_test_client(2, current.clone()).await;
        let allowance = Judgement {
            provider: decision_model::DecisionModelProvider::Jev,
            concern: 0.01,
            allows: true,
        };

        assert!(
            runtime
                .answer_staged("87", &staged, StagedAnswer::Allow(&allowance))
                .await
        );
        assert!(old.mock_server_responses().await.is_empty());
        assert!(current.mock_server_responses().await.is_empty());
        assert!(runtime.approvals.lock().await.is_empty());
        assert!(events.for_thread(&thread_id).is_empty());
    }

    #[tokio::test]
    async fn a_duplicate_approval_id_keeps_the_first_wire_request_on_its_connection() {
        let runtime = runtime_with_events(TaskEvents::default());
        let client = CodexThreadClient::mock(Vec::new());
        let params = json!({"threadId":"thread_1","approvalId":"approval-1","command":"pwd"});
        let original = codex::decode_server_request(
            json!(10),
            "item/commandExecution/requestApproval",
            params.clone(),
        )
        .unwrap();
        deliver(&runtime, &client, 1, original).await;
        let duplicate = codex::decode_server_request(
            json!(11),
            "item/commandExecution/requestApproval",
            params,
        )
        .unwrap();
        deliver(&runtime, &client, 1, duplicate).await;

        runtime
            .resolve_approval(
                &TaskAgent::Codex(CodexConnection {
                    client: client.clone(),
                    generation: 1,
                }),
                "thread_1",
                "approval-1",
                ApprovalDecision::Deny,
            )
            .await
            .unwrap();
        assert_eq!(
            client.mock_server_responses().await,
            [(json!(10), json!({"decision":"decline"}))]
        );
    }

    #[tokio::test]
    async fn a_late_resolution_on_the_old_connection_keeps_the_replayed_approval() {
        let runtime = runtime_with_events(TaskEvents::default());
        let old = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &old, 1, mcp_approval_request(json!(42))).await;
        let current = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &current, 2, mcp_approval_request(json!(42))).await;

        let resolved = codex::decode_notification(
            "serverRequest/resolved",
            json!({"threadId":"thread_1","requestId":42}),
        )
        .unwrap();
        let event = session_events(&resolved, &old).await.pop().unwrap();
        runtime.withdraw_unanswerable_approvals(1, &event).await;
        assert_eq!(runtime.approval_events("thread_1").await.len(), 1);

        let reply = runtime
            .resolve_approval(
                &TaskAgent::Codex(CodexConnection {
                    client: current.clone(),
                    generation: 2,
                }),
                "thread_1",
                "mcp:42",
                ApprovalDecision::Allow,
            )
            .await;
        assert!(reply.is_ok());
        assert_eq!(current.mock_server_responses().await[0].0, json!(42));
        assert!(old.mock_server_responses().await.is_empty());
    }

    #[tokio::test]
    async fn mcp_approval_claims_one_reply_and_cannot_retire_a_replayed_request() {
        let events = TaskEvents::default();
        let runtime = runtime_with_events(events.clone());
        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, mcp_approval_request(json!(42))).await;

        let (started, release) = client.mock_server_reply(Ok(())).await;
        let answering = {
            let runtime = runtime.clone();
            let client = client.clone();
            tokio::spawn(async move {
                runtime
                    .resolve_approval(
                        &TaskAgent::Codex(CodexConnection {
                            client,
                            generation: 1,
                        }),
                        "thread_1",
                        "mcp:42",
                        ApprovalDecision::Allow,
                    )
                    .await
            })
        };
        started.await.unwrap();

        deliver(&runtime, &client, 1, mcp_approval_request(json!(42))).await;
        assert_eq!(events.for_thread("thread_1").len(), 1);
        assert!(client.mock_server_responses().await.is_empty());
        assert!(matches!(
            runtime
                .resolve_approval(
                    &TaskAgent::Codex(CodexConnection {
                        client: client.clone(),
                        generation: 1
                    }),
                    "thread_1",
                    "mcp:42",
                    ApprovalDecision::Allow
                )
                .await,
            Err(ApprovalResolveError::NotFound)
        ));

        let replacement = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &replacement, 2, mcp_approval_request(json!(42))).await;
        runtime.withdraw_codex_approvals(1).await;
        release.send(()).unwrap();
        answering.await.unwrap().unwrap();
        assert_eq!(runtime.approval_events("thread_1").await.len(), 1);
        assert!(
            events
                .for_thread("thread_1")
                .iter()
                .all(|event| event.event_type != "approval_resolved")
        );

        runtime
            .resolve_approval(
                &TaskAgent::Codex(CodexConnection {
                    client: replacement.clone(),
                    generation: 2,
                }),
                "thread_1",
                "mcp:42",
                ApprovalDecision::Cancel,
            )
            .await
            .unwrap();
        assert_eq!(replacement.mock_server_responses().await.len(), 1);
    }

    #[tokio::test]
    async fn mcp_approval_reply_finishes_even_if_its_http_waiter_is_dropped() {
        let events = TaskEvents::default();
        let mut observed = events.subscribe();
        let runtime = runtime_with_events(events);
        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, mcp_approval_request(json!(42))).await;
        observed.recv().await.unwrap();

        let (started, release) = client.mock_server_reply(Ok(())).await;
        let waiter = {
            let runtime = runtime.clone();
            let client = client.clone();
            tokio::spawn(async move {
                runtime
                    .resolve_approval(
                        &TaskAgent::Codex(CodexConnection {
                            client,
                            generation: 1,
                        }),
                        "thread_1",
                        "mcp:42",
                        ApprovalDecision::Allow,
                    )
                    .await
            })
        };
        started.await.unwrap();

        waiter.abort();
        assert!(waiter.await.unwrap_err().is_cancelled());
        release.send(()).unwrap();
        let resolved = tokio::time::timeout(std::time::Duration::from_secs(1), observed.recv())
            .await
            .unwrap()
            .unwrap()
            .event;
        let payload = resolved.payload.unwrap();
        assert_eq!(payload["outcome"], "allow");
        assert!(payload["targetItemId"].is_null());
        assert!(runtime.approval_events("thread_1").await.is_empty());
        assert_eq!(client.mock_server_responses().await.len(), 1);
    }

    #[tokio::test]
    async fn mcp_approval_provider_withdrawal_wins_over_a_late_send_completion() {
        let events = TaskEvents::default();
        let runtime = runtime_with_events(events.clone());
        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, mcp_approval_request(json!(42))).await;

        let (started, release) = client.mock_server_reply(Ok(())).await;
        let waiter = {
            let runtime = runtime.clone();
            let client = client.clone();
            tokio::spawn(async move {
                runtime
                    .resolve_approval(
                        &TaskAgent::Codex(CodexConnection {
                            client,
                            generation: 1,
                        }),
                        "thread_1",
                        "mcp:42",
                        ApprovalDecision::Allow,
                    )
                    .await
            })
        };
        started.await.unwrap();

        runtime
            .withdraw_unanswerable_approvals(
                1,
                &SessionEvent {
                    thread_id: "thread_1".into(),
                    kind: SessionEventKind::StatusChanged {
                        status: ThreadStatus::Idle,
                    },
                },
            )
            .await;
        release.send(()).unwrap();
        waiter.await.unwrap().unwrap();
        assert!(runtime.approval_events("thread_1").await.is_empty());
        let resolved = events
            .for_thread("thread_1")
            .into_iter()
            .filter(|event| event.event_type == "approval_resolved")
            .collect::<Vec<_>>();
        assert_eq!(resolved.len(), 1);
        assert_eq!(resolved[0].payload.as_ref().unwrap()["outcome"], "expired");
    }

    #[tokio::test]
    async fn mcp_approval_connection_loss_withdraws_only_its_own_requests() {
        let runtime = runtime_with_events(TaskEvents::default());
        let old = CodexThreadClient::mock(Vec::new());
        let current = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &old, 1, mcp_approval_request(json!(41))).await;
        deliver(&runtime, &current, 2, mcp_approval_request(json!(42))).await;

        assert!(matches!(
            runtime
                .resolve_approval(
                    &TaskAgent::Codex(CodexConnection {
                        client: old,
                        generation: 1
                    }),
                    "thread_1",
                    "mcp:42",
                    ApprovalDecision::Allow
                )
                .await,
            Err(ApprovalResolveError::NotFound)
        ));

        runtime.withdraw_codex_approvals(1).await;
        let pending = runtime.approval_events("thread_1").await;
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].payload.as_ref().unwrap()["approvalId"], "mcp:42");
    }

    #[tokio::test]
    async fn mcp_approval_send_failure_withdraws_the_unanswerable_card() {
        let events = TaskEvents::default();
        let runtime = runtime_with_events(events.clone());
        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, mcp_approval_request(json!(42))).await;

        let (started, release) = client
            .mock_server_reply(Err(CodexThreadError::Protocol("socket closed".into())))
            .await;
        let answering = {
            let runtime = runtime.clone();
            let client = client.clone();
            tokio::spawn(async move {
                runtime
                    .resolve_approval(
                        &TaskAgent::Codex(CodexConnection {
                            client,
                            generation: 1,
                        }),
                        "thread_1",
                        "mcp:42",
                        ApprovalDecision::Allow,
                    )
                    .await
            })
        };
        started.await.unwrap();

        release.send(()).unwrap();
        assert!(matches!(
            answering.await.unwrap(),
            Err(ApprovalResolveError::Agent(_))
        ));
        assert!(runtime.approval_events("thread_1").await.is_empty());
        assert_eq!(
            events
                .for_thread("thread_1")
                .last()
                .unwrap()
                .payload
                .as_ref()
                .unwrap()["outcome"],
            "unavailable"
        );
        assert!(client.mock_server_responses().await.is_empty());
    }

    #[tokio::test]
    async fn standard_approval_resolutions_preserve_the_selected_codex_decision() {
        let runtime = runtime_with_events(TaskEvents::default());
        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, command_approval_request(41)).await;

        runtime
            .resolve_approval(
                &TaskAgent::Codex(CodexConnection {
                    client: client.clone(),
                    generation: 1,
                }),
                "thread_1",
                "41",
                ApprovalDecision::AllowForSession,
            )
            .await
            .unwrap();

        assert_eq!(
            client.mock_server_responses().await,
            [(json!(41), json!({ "decision": "acceptForSession" }))]
        );
        assert!(runtime.approval_events("thread_1").await.is_empty());
    }

    #[tokio::test]
    async fn permission_approvals_return_the_original_complete_profile_for_the_selected_scope() {
        let events = TaskEvents::default();
        let runtime = runtime_with_events(events.clone());
        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, permission_approval_request(42)).await;

        let requested = runtime.approval_events("thread_1").await;
        assert_eq!(requested.len(), 1);
        assert_eq!(requested[0].summary, "Permission requested");
        assert_eq!(requested[0].position.anchor_ms, 1_750_000_000_000);

        runtime
            .resolve_approval(
                &TaskAgent::Codex(CodexConnection {
                    client: client.clone(),
                    generation: 1,
                }),
                "thread_1",
                "42",
                ApprovalDecision::AllowForSession,
            )
            .await
            .unwrap();

        assert_eq!(
            client.mock_server_responses().await,
            [(
                json!(42),
                json!({
                    "permissions": {
                        "network": { "enabled": true },
                        "fileSystem": {
                            "entries": [{
                                "access": "write",
                                "path": { "type": "path", "path": "/workspace/shared" }
                            }]
                        }
                    },
                    "scope": "session"
                })
            )]
        );
        assert!(runtime.approval_events("thread_1").await.is_empty());
        let event = events.for_thread("thread_1").pop().unwrap();
        assert_eq!(event.event_type, "approval_resolved");
        assert_eq!(
            event.payload.as_ref().unwrap()["outcome"],
            "allowForSession"
        );
    }

    #[tokio::test]
    async fn permission_approvals_support_a_turn_limited_grant() {
        let runtime = runtime_with_events(TaskEvents::default());
        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, permission_approval_request(46)).await;

        runtime
            .resolve_approval(
                &TaskAgent::Codex(CodexConnection {
                    client: client.clone(),
                    generation: 1,
                }),
                "thread_1",
                "46",
                ApprovalDecision::Allow,
            )
            .await
            .unwrap();

        assert_eq!(client.mock_server_responses().await[0].1["scope"], "turn");
    }

    #[tokio::test]
    async fn denying_permission_approvals_returns_an_empty_profile() {
        let runtime = runtime_with_events(TaskEvents::default());
        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, permission_approval_request(43)).await;

        runtime
            .resolve_approval(
                &TaskAgent::Codex(CodexConnection {
                    client: client.clone(),
                    generation: 1,
                }),
                "thread_1",
                "43",
                ApprovalDecision::Deny,
            )
            .await
            .unwrap();

        assert_eq!(
            client.mock_server_responses().await,
            [(json!(43), json!({ "permissions": {} }))]
        );
    }

    #[tokio::test]
    async fn an_approval_refuses_a_decision_it_did_not_offer() {
        let runtime = runtime_with_events(TaskEvents::default());
        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, permission_approval_request(44)).await;

        let result = runtime
            .resolve_approval(
                &TaskAgent::Codex(CodexConnection {
                    client: client.clone(),
                    generation: 1,
                }),
                "thread_1",
                "44",
                // Codex's permission response has no way to end a turn, so a
                // permission request never offers this.
                ApprovalDecision::DenyAndStop,
            )
            .await;

        assert!(matches!(
            result,
            Err(ApprovalResolveError::ResolutionMismatch)
        ));
        assert!(client.mock_server_responses().await.is_empty());
        assert_eq!(runtime.approval_events("thread_1").await.len(), 1);
    }

    #[tokio::test]
    async fn answering_an_approval_the_connection_no_longer_holds_is_not_found() {
        // Codex resolving a request and a person answering it can race. The
        // connection holds each request once, so whichever arrives second finds
        // nothing to answer rather than replying twice.
        let runtime = runtime_with_events(TaskEvents::default());
        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, permission_approval_request(47)).await;
        let resolved = codex::decode_notification(
            "serverRequest/resolved",
            json!({"threadId":"thread_1","requestId":47}),
        )
        .unwrap();
        assert_eq!(session_events(&resolved, &client).await.len(), 1);

        let result = runtime
            .resolve_approval(
                &TaskAgent::Codex(CodexConnection {
                    client: client.clone(),
                    generation: 1,
                }),
                "thread_1",
                "47",
                ApprovalDecision::Allow,
            )
            .await;

        assert!(matches!(result, Err(ApprovalResolveError::NotFound)));
        assert!(client.mock_server_responses().await.is_empty());
    }

    #[tokio::test]
    async fn an_approval_codex_answered_itself_is_withdrawn_once() {
        use crate::agent::{Conversation, codex::CodexThread};
        use crate::app::tasks::test_support::task_thread_list;
        use std::path::Path;

        let events = TaskEvents::default();
        let runtime = runtime_with_events(events.clone());

        let mut thread = task_thread_list("thread_1", Path::new("."))["data"][0].clone();
        thread["status"] = json!({"type":"active", "activeFlags":["waitingOnApproval"]});
        let thread: CodexThread = serde_json::from_value(thread).unwrap();

        runtime
            .sessions
            .track_listed_codex_thread(1, "thread_1")
            .await;
        runtime
            .sessions
            .observe_listed_thread_metadata(1, Conversation::from(&thread))
            .await;

        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, permission_approval_request(45)).await;
        let signals = runtime.subscribe();

        let resolved = codex::decode_notification(
            "serverRequest/resolved",
            json!({ "threadId": "thread_1", "requestId": 45 }),
        )
        .unwrap();

        // Only the first says which approval was answered; after that the
        // driver has nothing left on that request to name.
        let Some(answered) = session_events(&resolved, &client).await.pop() else {
            panic!("the first resolution names the approval it answered");
        };
        assert!(
            session_events(&resolved, &client).await.pop().is_none(),
            "the same resolution has nothing left to withdraw"
        );

        runtime.withdraw_unanswerable_approvals(1, &answered).await;
        runtime.withdraw_unanswerable_approvals(1, &answered).await;

        assert_eq!(
            signals.len(),
            1,
            "the list must clear the badge even without a status change"
        );
        assert!(runtime.approval_events("thread_1").await.is_empty());

        let task_events = events.for_thread("thread_1");
        assert_eq!(task_events.len(), 2);
        assert_eq!(task_events[1].event_type, "approval_resolved");
        assert_eq!(
            task_events[1].payload.as_ref().unwrap()["outcome"],
            "answeredElsewhere"
        );
    }

    #[tokio::test]
    async fn completed_turn_expires_live_pending_approval() {
        let events = TaskEvents::default();
        let mut receiver = events.subscribe();
        let runtime = runtime_with_events(events.clone());

        let client = CodexThreadClient::mock(Vec::new());
        runtime.install_test_client(1, client.clone()).await;
        deliver(
            &runtime,
            &client,
            1,
            codex::decode_server_request(
                json!(11),
                "item/commandExecution/requestApproval",
                json!({
                    "threadId": "thread_1",
                    "turnId": "turn_1",
                    "command": "cargo test",
                    "availableDecisions": ["accept", "decline"]
                }),
            )
            .unwrap(),
        )
        .await;
        let requested = receiver.recv().await.unwrap().event;
        assert_eq!(requested.event_type, "approval_requested");

        let completed = codex::decode_notification(
            "turn/completed",
            json!({
                "threadId": "thread_1",
                "turn": {
                    "id": "turn_1",
                    "status": "completed",
                    "completedAt": 1_750_000_004.5
                }
            }),
        )
        .unwrap();
        runtime
            .withdraw_unanswerable_approvals(
                1,
                &session_events(&completed, &client)
                    .await
                    .pop()
                    .expect("a completed turn is something Caffold acts on"),
            )
            .await;

        assert!(runtime.approval_events("thread_1").await.is_empty());
        assert!(matches!(
            client.resolve_approval("11", ApprovalDecision::Allow).await,
            Err(CodexApprovalError::NotFound)
        ));
        let resolved = receiver.recv().await.unwrap().event;
        assert_eq!(resolved.event_type, "approval_resolved");
        assert_eq!(resolved.payload.as_ref().unwrap()["approvalId"], "11");
        assert_eq!(resolved.payload.as_ref().unwrap()["outcome"], "expired");
        assert_eq!(
            events
                .for_thread("thread_1")
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            ["approval_requested", "approval_resolved"]
        );
    }
}
