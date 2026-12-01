use std::{
    collections::{HashMap, HashSet},
    fmt::Display,
    path::PathBuf,
    sync::Arc,
};

use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

use super::{ApprovalResolveError, TaskAgent, TaskRuntime};
use crate::agent;
use crate::agent::approval::ApprovalSource;
use crate::agent::codex::{CodexApproval, CodexApprovalError, CodexThreadClient};
use crate::agent::copilot::ApprovalReply;
use crate::agent::driver::REVIEWED_PERMISSION_MODE;
use crate::agent::history::{HistoryArguments, READ_TASK_HISTORY_TOOL_NAME};
use crate::agent::http_mcp::{
    ISOLATE_CURRENT_TASK_TOOL_NAME, READ_CURRENT_TASK_AGENT_SETTINGS_TOOL_NAME,
    READ_CURRENT_TASK_NAME_TOOL_NAME, RENAME_CURRENT_TASK_TOOL_NAME,
};
use crate::agent::notes_tools::{NotesToolCall, notes_tool_call};
use crate::agent::{
    ApprovalDecision, ApprovalOutcome, ApprovalRequest, SessionEvent, SessionEventKind,
    ThreadStatus, TurnStatus,
};
use crate::app::decision_model::{
    Judgement, RequestedAccess, ReviewedPrompt, ReviewedRequest, ReviewedTool,
};
use crate::app::notes;
use crate::app::tasks::{
    events::{
        TaskEventPosition, TaskEventRecord, approval_requested_event, approval_resolved_event,
        now_ms,
    },
    worktrees::{IsolateOutcome, inspect_ready_worktree},
};
use crate::task_store::{
    ManagedThread, ManagedWorktreeState, RecentPrompt, RunBy, TaskProvider, TaskStoreError,
};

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
#[derive(Debug, Clone)]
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
    Copilot,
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RenameCurrentTaskArguments {
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IsolateCurrentTaskArguments {
    branch_name: Option<String>,
    base_ref: Option<String>,
    #[serde(default)]
    include_changes: bool,
}

impl RenameCurrentTaskArguments {
    /// The name asked for, trimmed.
    fn parse(arguments: JsonValue) -> Result<String, String> {
        let Self { name } = serde_json::from_value(arguments)
            .map_err(|_| "The new task name must be a non-empty string.".to_string())?;
        let name = name.trim();
        if name.is_empty() {
            return Err("The new task name must be a non-empty string.".to_string());
        }
        Ok(name.to_string())
    }
}

impl IsolateCurrentTaskArguments {
    fn parse(arguments: JsonValue) -> Result<Self, String> {
        let Self {
            branch_name,
            base_ref,
            include_changes,
        } = serde_json::from_value(arguments).map_err(|_| {
            "Arguments must use optional non-empty `branchName` and `baseRef` values plus a boolean `includeChanges`."
                .to_string()
        })?;
        let branch_name = branch_name
            .map(|branch| {
                let branch = branch.trim().to_string();
                if branch.is_empty() {
                    Err("`branchName` must be a non-empty string when provided.".to_string())
                } else {
                    Ok(branch)
                }
            })
            .transpose()?;
        let base_ref = base_ref
            .map(|base_ref| {
                let base_ref = base_ref.trim().to_string();
                if base_ref.is_empty() {
                    Err("`baseRef` must be a non-empty string when provided.".to_string())
                } else {
                    Ok(base_ref)
                }
            })
            .transpose()?;
        if base_ref.is_some() && include_changes {
            return Err("`baseRef` cannot be combined with `includeChanges: true`.".to_string());
        }
        Ok(Self {
            branch_name,
            base_ref,
            include_changes,
        })
    }
}

fn unmanaged_task_error(tool: CaffoldTaskTool) -> String {
    match tool {
        CaffoldTaskTool::RenameCurrentTask => {
            "Caffold can only rename tasks that it manages.".to_string()
        }
        CaffoldTaskTool::IsolateCurrentTask => {
            "Caffold can only isolate a task that it manages.".to_string()
        }
    }
}

/// What the agent is told once its Task stands in a worktree.
fn isolated_answer(isolated: IsolateOutcome, include_changes: bool) -> String {
    match isolated {
        IsolateOutcome::AlreadyReady { worktree, checkout } => format!(
            "The current Caffold task is already isolated on branch `{}` at `{}`. End this turn; the user's next request will continue there.",
            checkout.branch_name, worktree.worktree_path
        ),
        IsolateOutcome::Isolated {
            worktree,
            checkout,
            source_warning,
        } => {
            let warning = source_warning
                .map(|warning| format!(" The original checkout could not be switched to its default branch and remains detached: {warning}"))
                .unwrap_or_default();
            let result = if include_changes {
                format!(
                    "Moved the current Caffold task to branch `{}` at `{}` and preserved its tracked and untracked changes.",
                    checkout.branch_name, worktree.worktree_path
                )
            } else {
                format!(
                    "Prepared the current Caffold task on branch `{}` at `{}`. Source checkout changes were left in place.",
                    checkout.branch_name, worktree.worktree_path
                )
            };
            format!("{result} End this turn; the user's next request will continue there.{warning}")
        }
    }
}

#[derive(Clone, Copy)]
enum CaffoldTaskTool {
    RenameCurrentTask,
    IsolateCurrentTask,
}

fn mcp_task_tool(tool: &str) -> Result<CaffoldTaskTool, String> {
    match tool {
        RENAME_CURRENT_TASK_TOOL_NAME => Ok(CaffoldTaskTool::RenameCurrentTask),
        ISOLATE_CURRENT_TASK_TOOL_NAME => Ok(CaffoldTaskTool::IsolateCurrentTask),
        _ => Err(format!("Caffold does not serve the tool `{tool}`.")),
    }
}

impl TaskRuntime {
    pub(in crate::app::tasks) async fn approval_events(
        &self,
        thread_id: &str,
    ) -> Vec<TaskEventRecord> {
        self.approvals
            .lock()
            .await
            .iter()
            .filter(|(_, pending)| pending.thread_id == thread_id && pending.shown)
            .map(|(_, pending)| {
                let mut event = approval_requested_event(
                    &pending.thread_id,
                    &pending.request,
                    pending.position.anchor_ms,
                    pending.reviewed.as_ref(),
                );
                event.position = pending.position;
                event
            })
            .collect()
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
            match (&pending.asked_by, agent) {
                (AskedBy::Codex { generation }, TaskAgent::Codex(connection)) => {
                    if *generation != connection.generation {
                        return Err(ApprovalResolveError::NotFound);
                    }
                }
                (AskedBy::Claude, TaskAgent::Claude { .. }) => {}
                (AskedBy::Grok, TaskAgent::Grok { .. }) => {}
                (AskedBy::Antigravity, TaskAgent::Antigravity { .. })
                | (AskedBy::Copilot, TaskAgent::Copilot { .. }) => {}
                _ => return Err(ApprovalResolveError::ResolutionMismatch),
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
        match (&pending.asked_by, agent) {
            (AskedBy::Codex { generation }, TaskAgent::Codex(connection)) => {
                if *generation != connection.generation {
                    return Err(ApprovalResolveError::Withdrawn);
                }
                connection
                    .client
                    .resolve_approval(approval_id, decision)
                    .await
                    .map_err(|error| match error {
                        CodexApprovalError::NotFound => ApprovalResolveError::NotFound,
                        CodexApprovalError::InvalidDecision => {
                            ApprovalResolveError::ResolutionMismatch
                        }
                        CodexApprovalError::Transport(error) => error.into(),
                    })
            }
            (AskedBy::Claude, TaskAgent::Claude { .. }) => self
                .claude()
                .resolve_approval(thread_id, approval_id, decision)
                .await
                .map_err(|error| match error {
                    agent::claude::ClaudeError::NoSuchApproval(_) => ApprovalResolveError::NotFound,
                    error => ApprovalResolveError::Agent(error.into()),
                }),
            (AskedBy::Grok, TaskAgent::Grok { .. }) => self
                .grok()
                .resolve_approval(thread_id, approval_id, decision)
                .await
                .map_err(|error| match error {
                    agent::grok::GrokError::NoSuchApproval(_) => ApprovalResolveError::NotFound,
                    error => ApprovalResolveError::Agent(error.into()),
                }),
            (AskedBy::Copilot, TaskAgent::Copilot { .. }) => match self
                .copilot
                .resolve_approval(thread_id, approval_id, decision, source)
                .await
            {
                Ok(ApprovalReply::Delivered) => Ok(()),
                Ok(ApprovalReply::NoLongerPending) => Err(ApprovalResolveError::Withdrawn),
                Err(error) => Err(ApprovalResolveError::Unconfirmed(error)),
            },
            (AskedBy::Antigravity, TaskAgent::Antigravity { .. }) => self
                .antigravity
                .resolve_approval(thread_id, approval_id, decision)
                .await
                .map_err(|error| ApprovalResolveError::Agent(error.into())),
            _ => unreachable!("reply claimed for the matching provider"),
        }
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

    /// Either the reviewer answers the question, or a person is shown it.
    async fn settle_approval(&self, approval_id: &str, staged: &Arc<()>) {
        let judgement = self.review_staged_approval(approval_id, staged).await;
        if let Some(allowance) = judgement.clone().filter(|judgement| judgement.allows)
            && self
                .answer_staged_approval(approval_id, staged, allowance)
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
                pending.asked_by.clone(),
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
        let reviewed_mode = match &asked_by {
            AskedBy::Antigravity => self
                .antigravity
                .reviewed_permissions(&thread_id)
                .await
                .ok()?,
            AskedBy::Codex { .. } | AskedBy::Claude | AskedBy::Grok | AskedBy::Copilot => {
                managed.permission_mode.as_deref() == Some(REVIEWED_PERMISSION_MODE)
            }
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
        let working_directory = match &asked_by {
            AskedBy::Claude => self.claude.working_directory(&thread_id).await,
            AskedBy::Grok => self.grok.working_directory(&thread_id).await.ok(),
            AskedBy::Copilot => self.copilot.working_directory(&thread_id).await.ok(),
            AskedBy::Antigravity => self.antigravity.working_directory(&thread_id).await.ok(),
            AskedBy::Codex { .. } => request.detail.cwd.clone(),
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

    /// Answer a staged question with the reviewer's allowance.
    ///
    /// The conversation gets the question and its answer together, so a reader
    /// sees what was asked and what became of it without a card appearing and
    /// vanishing in between. `false` means it is still nobody's answer.
    async fn answer_staged_approval(
        &self,
        approval_id: &str,
        staged: &Arc<()>,
        judgement: Judgement,
    ) -> bool {
        let pending = {
            let mut approvals = self.approvals.lock().await;
            let Some(pending) = approvals.get_mut(approval_id) else {
                return false;
            };
            if !Arc::ptr_eq(&pending.instance, staged) || pending.phase != ApprovalPhase::Judging {
                return false;
            }
            pending.phase = ApprovalPhase::Replying;
            pending.clone()
        };
        let result = match self.task_agent(&pending.thread_id).await {
            Ok(agent) => {
                self.send_decision(
                    &agent,
                    &pending,
                    ApprovalDecision::Allow,
                    ApprovalSource::HostPolicy,
                )
                .await
            }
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
            Some(&judgement),
        ));
        self.events.broadcast(requested);
        self.events.publish_local(approval_resolved_event(
            &pending.thread_id,
            &pending.request,
            ApprovalOutcome::Decided(ApprovalDecision::Allow),
            Some(&judgement),
        ));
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
        self.notify_action_required(&thread_id, approval_id);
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

    /// Tell a phone that a Task is waiting on a person.
    ///
    /// The name it carries is the one Caffold keeps for the Task, as a
    /// finished turn's notification carries. A question asked by a session
    /// Caffold does not manage is nobody's to answer here, and nothing is
    /// sent for it.
    fn notify_action_required(&self, thread_id: &str, approval_id: &str) {
        let Some(push) = self.push.as_ref() else {
            return;
        };
        match self.task_store.get(thread_id) {
            Ok(Some(managed)) => {
                let queued =
                    push.notify_action_required(thread_id, approval_id, &managed.display_name);
                eprintln!("Web Push waiting delivery queued for {queued} active installation(s)");
            }
            Ok(None) => eprintln!(
                "Web Push waiting delivery skipped because the question is not managed by Caffold"
            ),
            Err(_) => eprintln!(
                "managed task state could not be checked; waiting Web Push delivery skipped"
            ),
        }
    }

    pub(in crate::app::tasks) async fn execute_http_mcp_tool(
        &self,
        required_provider: Option<TaskProvider>,
        task: &str,
        tool: &str,
        arguments: JsonValue,
    ) -> Result<String, String> {
        if let Some(provider) = required_provider {
            let managed = self
                .managed_thread(task)
                .await?
                .ok_or_else(|| "Caffold does not manage this Task".to_string())?;
            if managed.run_by.provider() != provider {
                return Err("This MCP endpoint belongs to another agent".into());
            }
        }
        self.execute_mcp_tool(task, tool, arguments).await
    }

    /// Run a Caffold tool for the Task named by the session. Its recorded
    /// agent handles any operation on the native session.
    pub(in crate::app::tasks) async fn execute_mcp_tool(
        &self,
        thread_id: &str,
        tool: &str,
        arguments: JsonValue,
    ) -> Result<String, String> {
        if tool == READ_TASK_HISTORY_TOOL_NAME {
            return self
                .read_task_history(thread_id, &HistoryArguments::parse(arguments)?)
                .await;
        }
        if let Some(call) = notes_tool_call(tool, &arguments) {
            return self.execute_notes_tool(thread_id, call?).await;
        }
        if tool == READ_CURRENT_TASK_NAME_TOOL_NAME {
            takes_no_arguments(tool, &arguments)?;
            return self.current_task_name(thread_id).await;
        }
        if tool == READ_CURRENT_TASK_AGENT_SETTINGS_TOOL_NAME {
            takes_no_arguments(tool, &arguments)?;
            return self.current_task_agent_settings(thread_id).await;
        }
        let tool = mcp_task_tool(tool)?;
        let Some(managed) = self.managed_thread(thread_id).await? else {
            return Err(unmanaged_task_error(tool));
        };
        match &managed.run_by {
            RunBy::Codex => {
                let connection = self
                    .connection()
                    .await
                    .map_err(|error| format!("Caffold could not reach Codex: {error}"))?;
                self.execute_caffold_tool(&connection.client, &managed, tool, arguments)
                    .await
            }
            RunBy::Grok { .. } => self.execute_grok_tool(&managed, tool, arguments).await,
            RunBy::Copilot { .. } => self.execute_copilot_tool(&managed, tool, arguments).await,
            RunBy::Antigravity { .. } => {
                self.execute_antigravity_tool(&managed, tool, arguments)
                    .await
            }
            RunBy::Claude { .. } => Err(
                "Claude Tasks reach Caffold's tools through their own session, not this endpoint."
                    .to_string(),
            ),
        }
    }

    async fn execute_caffold_tool(
        &self,
        client: &CodexThreadClient,
        managed: &ManagedThread,
        tool: CaffoldTaskTool,
        arguments: JsonValue,
    ) -> Result<String, String> {
        let thread_id = managed.thread_id.as_str();
        if matches!(tool, CaffoldTaskTool::RenameCurrentTask) {
            let name = RenameCurrentTaskArguments::parse(arguments)?;
            client
                .set_thread_name(thread_id, &name)
                .await
                .map_err(|error| format!("Caffold could not rename the current task: {error}"))?;
            if let Err(error) = self.persist_display_name(thread_id, &name).await {
                if let Err(rollback_error) = client
                    .set_thread_name(thread_id, &managed.display_name)
                    .await
                {
                    eprintln!(
                        "failed to roll back Codex Task rename after local projection failure: {rollback_error}"
                    );
                }
                return Err(format!(
                    "Caffold renamed Codex but could not persist the Task name: {error}"
                ));
            }
            if let Some(lifecycle) = &self.lifecycle {
                lifecycle.refresh_task_list();
            }
            return Ok(format!("Renamed the current Caffold task to `{name}`."));
        }

        let IsolateCurrentTaskArguments {
            branch_name,
            base_ref,
            include_changes,
        } = IsolateCurrentTaskArguments::parse(arguments)?;
        let thread = client
            .read_thread(thread_id)
            .await
            .map_err(|error| format!("Caffold could not read the current task: {error}"))?;
        let task_name = thread
            .name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .or_else(|| {
                let preview = thread.preview.trim();
                (!preview.is_empty()).then_some(preview)
            })
            .unwrap_or("task")
            .to_string();
        let lifecycle = self
            .lifecycle
            .as_ref()
            .ok_or_else(|| "Caffold task lifecycle is unavailable.".to_string())?;
        let isolated = lifecycle
            .isolate_current_task(
                thread.cwd.into(),
                thread_id.to_string(),
                task_name,
                branch_name,
                base_ref,
                include_changes,
            )
            .await
            .map_err(|error| format!("Caffold could not isolate the current task: {error}"))?;
        Ok(isolated_answer(isolated, include_changes))
    }

    /// The Grok half of the same two tools.
    ///
    /// A Task's name is kept in Caffold's store and on the leader's session
    /// both, so a rename lands on both or on neither. Isolation prepares the
    /// worktree the way every agent's does; the session follows by being
    /// forked there once the turn that asked has ended, and that intent is
    /// what gets written down here.
    async fn execute_grok_tool(
        &self,
        managed: &ManagedThread,
        tool: CaffoldTaskTool,
        arguments: JsonValue,
    ) -> Result<String, String> {
        let thread_id = managed.thread_id.as_str();
        match tool {
            CaffoldTaskTool::RenameCurrentTask => {
                let name = RenameCurrentTaskArguments::parse(arguments)?;
                self.grok
                    .rename_conversation(thread_id, &name)
                    .await
                    .map_err(|error| {
                        format!("Caffold could not rename the current task: {error}")
                    })?;
                if let Err(error) = self.persist_display_name(thread_id, &name).await {
                    if let Err(rollback_error) = self
                        .grok
                        .rename_conversation(thread_id, &managed.display_name)
                        .await
                    {
                        eprintln!(
                            "failed to roll back Grok Task rename after local projection failure: {rollback_error}"
                        );
                    }
                    return Err(format!(
                        "Caffold renamed Grok but could not persist the Task name: {error}"
                    ));
                }
                if let Some(lifecycle) = &self.lifecycle {
                    lifecycle.refresh_task_list();
                }
                Ok(format!("Renamed the current Caffold task to `{name}`."))
            }
            CaffoldTaskTool::IsolateCurrentTask => {
                let IsolateCurrentTaskArguments {
                    branch_name,
                    base_ref,
                    include_changes,
                } = IsolateCurrentTaskArguments::parse(arguments)?;
                let source = self
                    .grok
                    .working_directory(thread_id)
                    .await
                    .map_err(|error| format!("Caffold could not read the current task: {error}"))?;
                let task_name = {
                    let name = managed.display_name.trim();
                    if name.is_empty() { "task" } else { name }.to_string()
                };
                let lifecycle = self
                    .lifecycle
                    .as_ref()
                    .ok_or_else(|| "Caffold task lifecycle is unavailable.".to_string())?;
                let isolated = lifecycle
                    .isolate_current_task(
                        source.into(),
                        thread_id.to_string(),
                        task_name,
                        branch_name,
                        base_ref,
                        include_changes,
                    )
                    .await
                    .map_err(|error| {
                        format!("Caffold could not isolate the current task: {error}")
                    })?;
                let worktree_path = match &isolated {
                    IsolateOutcome::AlreadyReady { worktree, .. }
                    | IsolateOutcome::Isolated { worktree, .. } => worktree.worktree_path.clone(),
                };
                self.grok
                    .plan_switch(thread_id, &worktree_path)
                    .await
                    .map_err(|error| {
                        format!(
                            "Caffold prepared the worktree at `{worktree_path}` but could not \
                             write down the move there: {error} Reopen the Task to continue in \
                             the worktree."
                        )
                    })?;
                Ok(isolated_answer(isolated, include_changes))
            }
        }
    }

    async fn execute_copilot_tool(
        &self,
        managed: &ManagedThread,
        tool: CaffoldTaskTool,
        arguments: JsonValue,
    ) -> Result<String, String> {
        let id = &managed.thread_id;
        match tool {
            CaffoldTaskTool::RenameCurrentTask => {
                let name = RenameCurrentTaskArguments::parse(arguments)?;
                self.copilot
                    .rename(id, &name)
                    .await
                    .map_err(|e| e.to_string())?;
                self.persist_display_name(id, &name).await?;
                if let Some(lifecycle) = &self.lifecycle {
                    lifecycle.refresh_task_list();
                }
                Ok(format!("Renamed the current Caffold task to `{name}`."))
            }
            CaffoldTaskTool::IsolateCurrentTask => {
                let args = IsolateCurrentTaskArguments::parse(arguments)?;
                let lifecycle = self
                    .lifecycle
                    .clone()
                    .ok_or_else(|| "Caffold Task lifecycle is unavailable".to_string())?;
                let copilot = self.copilot.clone();
                let id = id.clone();
                let title = managed.display_name.clone();
                // Finish the SDK queue handoff even if the MCP caller loses its HTTP connection.
                tokio::spawn(async move {
                    let source = copilot
                        .working_directory(&id)
                        .await
                        .map_err(|e| e.to_string())?;
                    copilot
                        .prepare_isolation(&id)
                        .await
                        .map_err(|e| e.to_string())?;
                    let result = lifecycle
                        .isolate_current_task(
                            source.into(),
                            id.clone(),
                            title,
                            args.branch_name,
                            args.base_ref,
                            args.include_changes,
                        )
                        .await;
                    let destination = result.as_ref().ok().map(|result| match result {
                        IsolateOutcome::AlreadyReady { worktree, .. }
                        | IsolateOutcome::Isolated { worktree, .. } => {
                            worktree.worktree_path.clone()
                        }
                    });
                    copilot
                        .finish_isolation(&id, destination)
                        .await
                        .map_err(|e| e.to_string())?;
                    result
                        .map(|outcome| isolated_answer(outcome, args.include_changes))
                        .map_err(|e| e.to_string())
                })
                .await
                .map_err(|e| e.to_string())?
            }
        }
    }

    async fn execute_antigravity_tool(
        &self,
        managed: &ManagedThread,
        tool: CaffoldTaskTool,
        arguments: JsonValue,
    ) -> Result<String, String> {
        let task = &managed.thread_id;
        match tool {
            CaffoldTaskTool::RenameCurrentTask => {
                let name = RenameCurrentTaskArguments::parse(arguments)?;
                // ACP has no native rename operation. The Task display name
                // is Caffold metadata and stays with its existing owner.
                self.persist_display_name(task, &name).await?;
                if let Some(lifecycle) = &self.lifecycle {
                    lifecycle.refresh_task_list();
                }
                Ok(format!("Renamed the current Caffold task to `{name}`."))
            }
            CaffoldTaskTool::IsolateCurrentTask => {
                let IsolateCurrentTaskArguments {
                    branch_name,
                    base_ref,
                    include_changes,
                } = IsolateCurrentTaskArguments::parse(arguments)?;
                let source = self
                    .antigravity
                    .working_directory(task)
                    .await
                    .map_err(|e| e.to_string())?;
                let lifecycle = self
                    .lifecycle
                    .as_ref()
                    .ok_or_else(|| "Caffold Task lifecycle is unavailable".to_string())?;
                let isolated = lifecycle
                    .isolate_current_task(
                        source.into(),
                        task.clone(),
                        managed.display_name.clone(),
                        branch_name,
                        base_ref,
                        include_changes,
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(isolated_answer(isolated, include_changes))
            }
        }
    }

    async fn persist_display_name(&self, thread_id: &str, name: &str) -> Result<(), String> {
        let store = self.task_store.clone();
        let thread_id = thread_id.to_string();
        let name = name.to_string();
        tokio::task::spawn_blocking(move || store.update_display_name(&thread_id, &name))
            .await
            .map_err(|error| format!("Task-store worker failed: {error}"))
            .and_then(|result| result.map_err(|error| error.to_string()))
            .and_then(|thread| {
                thread.ok_or_else(|| "renamed Task is no longer managed".to_string())
            })
            .map(|_| ())
    }

    /// The name Caffold keeps for the Task that asked. The name is Caffold's
    /// own, so every agent is answered from the same row and none is asked.
    pub(super) async fn current_task_name(&self, thread_id: &str) -> Result<String, String> {
        match self.managed_thread(thread_id).await? {
            Some(managed) => Ok(managed.display_name),
            None => Err("Caffold can only read the name of a task that it manages.".to_string()),
        }
    }

    /// The agent and the settings Caffold recorded for the Task that asked,
    /// as its latest started turn left them. Like the name, they are Caffold's
    /// own record, so no agent is asked and an unreachable one changes nothing.
    pub(super) async fn current_task_agent_settings(
        &self,
        thread_id: &str,
    ) -> Result<String, String> {
        let Some(managed) = self.managed_thread(thread_id).await? else {
            return Err(
                "Caffold can only read the agent settings of a task that it manages.".to_string(),
            );
        };
        serde_json::to_string(&TaskAgentSettings {
            agent: managed.run_by.provider().as_str(),
            model: managed.model,
            reasoning_effort: managed.reasoning_effort,
            speed: managed.speed,
            permission_mode: managed.permission_mode,
        })
        .map_err(|error| error.to_string())
    }

    /// Read the requested managed source, without opening its conversation.
    pub(super) async fn read_task_history(
        &self,
        caller: &str,
        arguments: &HistoryArguments,
    ) -> Result<String, String> {
        if self.managed_thread(caller).await?.is_none() {
            return Err("Caffold only serves history to a Task it manages.".into());
        }
        let store = self.task_store.clone();
        let source = arguments.task_id.clone();
        let managed = tokio::task::spawn_blocking(move || store.find(&source))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "Caffold does not manage the requested source Task.".to_string())?;
        let agent = self
            .agent_for(&managed)
            .await
            .map_err(|error| error.to_string())?;
        let history = agent
            .driver()
            .read_history(arguments)
            .await
            .map_err(|error| error.to_string())?;
        serde_json::to_string(&history).map_err(|error| error.to_string())
    }

    /// Carry out a Notes tool call. Notes belong to no agent, so every agent's
    /// call is answered the same way, as long as a Task Caffold manages made it.
    pub(super) async fn execute_notes_tool(
        &self,
        thread_id: &str,
        call: NotesToolCall,
    ) -> Result<String, String> {
        let Some(managed) = self.managed_thread(thread_id).await? else {
            return Err("Caffold only serves Notes to a task that it manages.".to_string());
        };
        let cwd = if call.needs_working_directory() {
            Some(self.notes_working_directory(&managed).await?)
        } else {
            None
        };
        notes::execute_tool(
            self.task_store.clone(),
            thread_id.to_string(),
            call,
            self.notes_fs.clone(),
            cwd,
        )
        .await
    }

    /// Relative Note input follows the Task's effective cwd, while RootedFs
    /// separately owns the server-wide file access boundary.
    async fn notes_working_directory(&self, managed: &ManagedThread) -> Result<PathBuf, String> {
        let store = self.task_store.clone();
        let thread_id = managed.thread_id.clone();
        let worktree = tokio::task::spawn_blocking(move || {
            let Some(worktree) = store
                .worktree_for_thread(&thread_id)
                .map_err(|error| error.to_string())?
            else {
                return Ok(None);
            };
            if worktree.state != ManagedWorktreeState::Ready {
                return Err("the managed worktree is not ready".to_string());
            }
            inspect_ready_worktree(&worktree)
                .map(|checkout| Some(checkout.path))
                .map_err(|error| error.to_string())
        })
        .await
        .map_err(notes_cwd_unavailable)?
        .map_err(notes_cwd_unavailable)?;
        if let Some(path) = worktree {
            return Ok(path);
        }
        let cwd = match &managed.run_by {
            RunBy::Codex => {
                let connection = self.connection().await.map_err(notes_cwd_unavailable)?;
                connection
                    .client
                    .read_thread(&managed.thread_id)
                    .await
                    .map(|thread| thread.cwd)
                    .map_err(|error| error.to_string())
            }
            RunBy::Claude { .. } => self
                .claude
                .working_directory(&managed.thread_id)
                .await
                .ok_or_else(|| "the Claude session's directory is unavailable".to_string()),
            RunBy::Grok { .. } => self
                .grok
                .working_directory(&managed.thread_id)
                .await
                .map_err(|error| error.to_string()),
            RunBy::Copilot { .. } => self
                .copilot
                .working_directory(&managed.thread_id)
                .await
                .map_err(|e| e.to_string()),
            RunBy::Antigravity { .. } => self
                .antigravity
                .working_directory(&managed.thread_id)
                .await
                .map_err(|e| e.to_string()),
        }
        .map_err(notes_cwd_unavailable)?;
        let cwd = PathBuf::from(cwd);
        tokio::task::spawn_blocking(move || {
            if cwd.is_absolute() && cwd.is_dir() {
                Ok(cwd)
            } else {
                Err(notes_cwd_unavailable(
                    "the Task directory is not an available absolute directory",
                ))
            }
        })
        .await
        .map_err(notes_cwd_unavailable)?
    }

    async fn managed_thread(&self, thread_id: &str) -> Result<Option<ManagedThread>, String> {
        let store = self.task_store.clone();
        let thread_id = thread_id.to_string();
        tokio::task::spawn_blocking(move || store.get(&thread_id))
            .await
            .map_err(|error| format!("Caffold could not verify the current task: {error}"))?
            .map_err(|error| format!("Caffold could not verify the current task: {error}"))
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

    pub(super) async fn end_copilot_approval(
        &self,
        thread_id: &str,
        id: &str,
        outcome: ApprovalOutcome,
    ) {
        let mut approvals = self.approvals.lock().await;
        let Some(pending) = approvals.get_mut(id) else {
            return;
        };
        if pending.thread_id != thread_id || !matches!(pending.asked_by, AskedBy::Copilot) {
            return;
        }
        // The SDK can announce our answer before returning its receipt. Preserve that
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

    pub(super) async fn restore_copilot_approvals(
        &self,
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
                    && matches!(pending.asked_by, AskedBy::Copilot)
                    && !remaining.contains(*id)
            })
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>();
        for id in missing {
            self.end_copilot_approval(thread_id, &id, ApprovalOutcome::Unavailable)
                .await;
        }
        for request in requests {
            self.record_pending_approval(thread_id, request, now_ms(), AskedBy::Copilot)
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

fn notes_cwd_unavailable(reason: impl Display) -> String {
    format!(
        "Caffold could not determine this Task's working directory for `contentPath`: {reason}. Restore the Task directory or use an absolute path inside the server's filesystem root."
    )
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

/// What `read_current_task_agent_settings` answers, in the order an agent
/// reads it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskAgentSettings {
    agent: &'static str,
    model: Option<String>,
    reasoning_effort: Option<String>,
    /// `default`, or the agent's own name for the faster speed it ran at.
    speed: String,
    permission_mode: Option<String>,
}

fn takes_no_arguments(tool: &str, arguments: &JsonValue) -> Result<(), String> {
    match arguments {
        JsonValue::Null => Ok(()),
        JsonValue::Object(given) if given.is_empty() => Ok(()),
        _ => Err(format!("`{tool}` takes no arguments.")),
    }
}

#[cfg(test)]
mod tests {
    use crate::agent::antigravity::AntigravityClient;
    use crate::app::decision_model::{self, PermissionReviewer};
    use std::{fs, path::Path, process::Command, sync::Arc, sync::Mutex as StdMutex};

    use serde_json::json;
    use tokio::sync::broadcast;

    use super::*;
    use crate::{
        agent::codex::{
            self, CodexConnection, CodexServerRequest, CodexThreadError, MockCodexResponse,
            session_events,
        },
        app::tasks::push::PushService,
        app::tasks::sessions::TaskSessions,
        app::tasks::worktrees::inspect_ready_worktree,
        app::tasks::{
            events::TaskEvents, lifecycle::TaskLifecycle, routes::TaskListEvents,
            worktrees::ManagedWorktrees,
        },
        app::terminal::TaskTerminals,
        fs::RootedFs,
        task_store::{
            CheckoutAnchor, ManagedThread, ManagedWorktree, PushSubscriptionInput, RunBy, TaskStore,
        },
    };

    fn initialize_repository(path: &Path) {
        std::fs::create_dir(path).unwrap();
        for arguments in [
            &["init"][..],
            &["config", "user.email", "test@example.com"],
            &["config", "user.name", "Caffold Test"],
        ] {
            let output = Command::new("git")
                .arg("-C")
                .arg(path)
                .args(arguments)
                .output()
                .unwrap();
            assert!(output.status.success());
        }
        std::fs::write(path.join("README.md"), "initial\n").unwrap();
        for arguments in [&["add", "README.md"][..], &["commit", "-m", "Initial"]] {
            let output = Command::new("git")
                .arg("-C")
                .arg(path)
                .args(arguments)
                .output()
                .unwrap();
            assert!(output.status.success());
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

    fn test_runtime(store: TaskStore) -> TaskRuntime {
        test_runtime_with_store(TaskEvents::default(), store)
    }

    fn test_runtime_with_store(events: TaskEvents, store: TaskStore) -> TaskRuntime {
        let (shutdown, _) = broadcast::channel(1);
        TaskRuntime::for_tests(
            agent::claude::ClaudeClient::mock().0,
            agent::grok::GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            events,
            store,
            shutdown,
        )
    }

    #[tokio::test]
    async fn notes_relative_paths_use_the_codex_task_cwd_and_allow_server_root_siblings() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        initialize_repository(&project);
        let cwd = project.join("backend");
        fs::create_dir(&cwd).unwrap();
        fs::write(project.join("result.md"), "wrong Git root").unwrap();
        fs::write(cwd.join("result.md"), "Task cwd").unwrap();
        fs::write(root.path().join("shared.md"), "server sibling").unwrap();
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedThread::new("notes-codex", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let thread = json!({"thread": {"id": "notes-codex", "preview": "Notes", "status": {"type": "idle"}, "cwd": cwd, "createdAt": 1.0, "updatedAt": 1.0, "turns": []}});
        let mut missing_cwd = thread.clone();
        missing_cwd["thread"]["cwd"] = json!(root.path().join("missing-directory"));
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", thread.clone()),
            MockCodexResponse::ok("thread/read", thread),
            MockCodexResponse::ok("thread/read", missing_cwd),
        ]);
        let runtime = test_runtime(store.clone())
            .with_notes_fs(Arc::new(RootedFs::new(root.path()).unwrap()));
        runtime.install_test_client(1, client.clone()).await;
        for (path, expected) in [
            ("result.md", "Task cwd"),
            ("../../shared.md", "server sibling"),
        ] {
            let answer = runtime
                .execute_mcp_tool(
                    "notes-codex",
                    "create_note",
                    json!({"name": "Result", "contentPath": path}),
                )
                .await
                .unwrap();
            let answer: JsonValue = serde_json::from_str(&answer).unwrap();
            let note = store
                .read(|tables| tables.note(answer["noteId"].as_str().unwrap()))
                .unwrap()
                .unwrap();
            assert_eq!(note.content, expected);
        }
        let refused = runtime
            .execute_mcp_tool(
                "notes-codex",
                "create_note",
                json!({"name": "Unavailable cwd", "contentPath": "shared.md"}),
            )
            .await
            .unwrap_err();
        assert!(refused.contains("working directory"), "{refused}");
        assert_eq!(
            store.read(|tables| tables.note_summaries()).unwrap().len(),
            2
        );
        assert_eq!(client.mock_requests().await.len(), 3);
    }

    #[tokio::test]
    async fn notes_refuse_an_unknown_relative_cwd_but_absolute_input_needs_no_session() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("result.md");
        fs::write(&file, "absolute file").unwrap();
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedThread::new(
                    "notes-claude",
                    RunBy::Claude {
                        cwd: root.path().display().to_string(),
                        config_dir: None,
                    },
                    None,
                    None,
                    None,
                ),
                1,
            )
            .unwrap();
        let runtime = test_runtime(store.clone())
            .with_notes_fs(Arc::new(RootedFs::new(root.path()).unwrap()));
        let error = runtime
            .execute_mcp_tool(
                "notes-claude",
                "create_note",
                json!({"name": "Relative", "contentPath": "result.md"}),
            )
            .await
            .unwrap_err();
        assert!(error.contains("working directory"), "{error}");
        assert!(
            store
                .read(|tables| tables.note_summaries())
                .unwrap()
                .is_empty()
        );
        store
            .create_worktree(ManagedWorktree {
                worktree_id: "not-ready".to_string(),
                thread_id: Some("notes-claude".to_string()),
                repository_git_dir: root.path().join(".git").display().to_string(),
                worktree_path: root.path().join("worktree").display().to_string(),
                state: ManagedWorktreeState::Creating,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "feat/notes".to_string(),
                    head_sha: "fixture-head".to_string(),
                }),
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();
        let refused = runtime
            .execute_mcp_tool(
                "notes-claude",
                "create_note",
                json!({"name": "Not ready", "contentPath": "result.md"}),
            )
            .await
            .unwrap_err();
        assert!(
            refused.contains("managed worktree is not ready"),
            "{refused}"
        );
        runtime
            .execute_mcp_tool(
                "notes-claude",
                "create_note",
                json!({"name": "Absolute", "contentPath": file}),
            )
            .await
            .unwrap();
        assert_eq!(
            store.read(|tables| tables.note_summaries()).unwrap().len(),
            1
        );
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
        assert_eq!(event.thread_id, "thread_1");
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

    /// A Task that starts waiting tells a phone once, however often it is
    /// asked, and tells it nothing of what was asked.
    #[tokio::test]
    async fn a_task_that_starts_waiting_notifies_once_and_says_only_which_task() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedThread::new("thread_1", RunBy::Codex, None, None, None),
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
                "threadId": "thread_1",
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
        let asked = Arc::new(StdMutex::new(Vec::new()));
        let seen = asked.clone();
        let app = axum::Router::new().fallback(move |body: axum::body::Bytes| {
            let seen = seen.clone();
            async move {
                let request: JsonValue = serde_json::from_slice(&body).unwrap();
                let answers = request["questions"]
                    .as_object()
                    .unwrap()
                    .keys()
                    .map(|name| (name.clone(), json!({ "noul": noul })))
                    .collect::<serde_json::Map<_, _>>();
                seen.lock().unwrap().push(request);
                (
                    [("content-type", "application/json")],
                    serde_json::to_string(&json!({
                        "model": "jev-1.13.0",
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
        let mut managed = ManagedThread::new(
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

    #[tokio::test]
    async fn copilot_keeps_the_same_approval_after_an_unconfirmed_jev_or_human_reply() {
        let root = tempfile::tempdir().unwrap();
        let (base, asked) = jev_answering(1.0).await;
        let store = TaskStore::memory().unwrap();
        let task = uuid::Uuid::new_v4().to_string();
        let mut managed = ManagedThread::new(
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
            .restore_copilot_approvals(&task, vec![request])
            .await;
        {
            let approvals = runtime.approvals.lock().await;
            assert!(Arc::ptr_eq(&approvals[&id].instance, &instance));
            assert_eq!(approvals[&id].phase, ApprovalPhase::Pending);
        }
        assert_eq!(events.for_thread(&task).len(), 1);
        assert_eq!(asked.lock().unwrap().len(), 1);

        runtime.restore_copilot_approvals(&task, vec![]).await;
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
            .end_copilot_approval(&task, &id, ApprovalOutcome::AnsweredElsewhere)
            .await;
        runtime.restore_copilot_approvals(&task, vec![]).await;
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
        let mut managed = ManagedThread::new(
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

    /// The person's recent prompts reach the decision model oldest first, and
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
            let mut managed = ManagedThread::new(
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
            "nothing was asked of the decision model"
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
        assert_eq!(request["model"], "jev-1.13.0");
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
                ManagedThread::new(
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
        let mut task = ManagedThread::new("thread_1", RunBy::Codex, None, None, None);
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

        assert_eq!(resolved.payload.unwrap()["reviewed"]["allows"], true);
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
        let mut task = ManagedThread::new("thread_1", RunBy::Codex, None, None, None);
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
                .answer_staged_approval("87", &staged, allowance)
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
        assert_eq!(resolved.payload.unwrap()["outcome"], "allow");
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
        let events = TaskEvents::default();
        let runtime = runtime_with_events(events.clone());
        let client = CodexThreadClient::mock(Vec::new());
        deliver(&runtime, &client, 1, permission_approval_request(45)).await;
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
    async fn rename_mcp_tool_updates_only_the_current_managed_thread() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedThread::new("thread_1", RunBy::Codex, None, None, None),
                1_750_000_000_000,
            )
            .unwrap();
        let runtime = test_runtime(store);
        let client =
            CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/name/set", json!({}))]);

        runtime.install_test_client(1, client.clone()).await;
        let result = runtime
            .execute_mcp_tool(
                "thread_1",
                RENAME_CURRENT_TASK_TOOL_NAME,
                json!({"name": "  Whisper voice input  "}),
            )
            .await
            .unwrap();

        assert_eq!(
            client.mock_requests().await,
            [(
                "thread/name/set".to_string(),
                json!({
                    "threadId": "thread_1",
                    "name": "Whisper voice input"
                })
            )]
        );
        assert_eq!(
            result,
            "Renamed the current Caffold task to `Whisper voice input`."
        );
        assert_eq!(
            runtime
                .task_store
                .get("thread_1")
                .unwrap()
                .unwrap()
                .display_name,
            "Whisper voice input"
        );
    }

    #[tokio::test]
    async fn rename_mcp_tool_rejects_threads_outside_caffold_management() {
        let client = CodexThreadClient::mock(Vec::new());
        let runtime = test_runtime(TaskStore::memory().unwrap());

        runtime.install_test_client(1, client.clone()).await;
        let error = runtime
            .execute_mcp_tool(
                "external_thread",
                RENAME_CURRENT_TASK_TOOL_NAME,
                json!({"name":"Must not change"}),
            )
            .await
            .unwrap_err();

        assert_eq!(error, "Caffold can only rename tasks that it manages.");
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn rename_mcp_tool_rolls_codex_back_when_the_local_row_disappears() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedThread::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        store
            .update_display_name("thread_1", "Previous stable name")
            .unwrap();
        let runtime = test_runtime(store.clone());
        let (rename, release) = MockCodexResponse::gated_ok("thread/name/set", json!({}));
        let client = CodexThreadClient::mock(vec![
            rename,
            MockCodexResponse::ok_for(
                "thread/name/set",
                json!({
                    "threadId": "thread_1",
                    "name": "Previous stable name",
                }),
                json!({}),
            ),
        ]);
        runtime.install_test_client(1, client.clone()).await;
        let request = tokio::spawn(async move {
            runtime
                .execute_mcp_tool(
                    "thread_1",
                    RENAME_CURRENT_TASK_TOOL_NAME,
                    json!({"name":"New name"}),
                )
                .await
        });
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            while client.mock_requests().await.is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("native rename started");
        assert!(store.delete("thread_1").unwrap());
        release.send(()).unwrap();
        let error = request.await.unwrap().unwrap_err();
        assert!(error.contains("could not persist the Task name"), "{error}");

        assert_eq!(
            client.mock_requests().await,
            [
                (
                    "thread/name/set".to_string(),
                    json!({"threadId": "thread_1", "name": "New name"}),
                ),
                (
                    "thread/name/set".to_string(),
                    json!({"threadId": "thread_1", "name": "Previous stable name"}),
                ),
            ]
        );
    }

    #[tokio::test]
    async fn rename_mcp_tool_rejects_an_empty_name() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedThread::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let runtime = test_runtime(store);
        let client = CodexThreadClient::mock(Vec::new());
        runtime.install_test_client(1, client.clone()).await;

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                RENAME_CURRENT_TASK_TOOL_NAME,
                json!({"name":"   "}),
            )
            .await
            .unwrap_err();
        assert_eq!(error, "The new task name must be a non-empty string.");
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn unknown_mcp_tools_are_rejected_by_name() {
        let runtime = test_runtime(TaskStore::memory().unwrap());
        let error = runtime
            .execute_mcp_tool("thread_1", "future_tool", json!({}))
            .await
            .unwrap_err();
        assert_eq!(error, "Caffold does not serve the tool `future_tool`.");
    }

    #[tokio::test]
    async fn rename_mcp_tool_returns_a_failed_result_when_app_server_rejects_the_name() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedThread::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let runtime = test_runtime(store);
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(
            "thread/name/set",
            CodexThreadError::InvalidParams("name rejected".to_string()),
        )]);

        runtime.install_test_client(1, client.clone()).await;
        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                RENAME_CURRENT_TASK_TOOL_NAME,
                json!({"name":"Rejected name"}),
            )
            .await
            .unwrap_err();
        assert_eq!(client.mock_requests().await.len(), 1);
        assert_eq!(
            error,
            "Caffold could not rename the current task: Codex app-server rejected invalid parameters: name rejected"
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

    #[tokio::test]
    async fn isolate_tool_prepares_the_same_task_and_notes_follow_its_worktree() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_repository(&source);

        let fs = Arc::new(RootedFs::new(root.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedThread::new(
                    "thread_source",
                    RunBy::Codex,
                    None,
                    Some("gpt-test".to_string()),
                    Some("high".to_string()),
                ),
                1,
            )
            .unwrap();
        let sessions = TaskSessions::default();
        let events = TaskEvents::default();
        let worktrees = ManagedWorktrees::new(
            fs.clone(),
            store.clone(),
            root.path().join("managed-worktrees"),
        )
        .unwrap();
        let (claude, _runner) = agent::claude::ClaudeClient::mock();
        let lifecycle = TaskLifecycle::new(
            fs.clone(),
            sessions.clone(),
            TaskListEvents::new(),
            store.clone(),
            worktrees,
            claude.clone(),
            agent::grok::GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            crate::agent::copilot::CopilotClient::uninstalled(),
            TaskTerminals::for_tests(),
        );
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            claude,
            agent::grok::GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            sessions,
            events,
            store.clone(),
            shutdown,
        )
        .with_lifecycle(lifecycle)
        .with_notes_fs(fs.clone());
        let thread_read = json!({
            "thread": {
                "id": "thread_source",
                "name": "Review issue 42",
                "preview": "Source task",
                "status": { "type": "idle" },
                "cwd": source.display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 1.0,
                "turns": []
            }
        });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", thread_read.clone()),
            MockCodexResponse::ok("thread/read", thread_read),
        ]);

        runtime.install_test_client(1, client.clone()).await;
        let result = runtime
            .execute_mcp_tool("thread_source", ISOLATE_CURRENT_TASK_TOOL_NAME, json!({}))
            .await
            .unwrap();

        let records = store.managed_worktrees().unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].thread_id.as_deref(), Some("thread_source"));
        let live_branch = inspect_ready_worktree(&records[0]).unwrap().branch_name;
        assert!(live_branch.starts_with("caffold/review-issue-42-"));
        assert!(Path::new(&records[0].worktree_path).is_dir());
        let requests = client.mock_requests().await;
        assert_eq!(
            requests
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/read"]
        );
        assert_eq!(
            result,
            format!(
                "Prepared the current Caffold task on branch `{}` at `{}`. Source checkout changes were left in place. End this turn; the user's next request will continue there.",
                live_branch, records[0].worktree_path
            )
        );

        fs::write(source.join("result.md"), "old source cwd").unwrap();
        fs::write(
            Path::new(&records[0].worktree_path).join("result.md"),
            "managed worktree",
        )
        .unwrap();
        let created = runtime
            .execute_mcp_tool(
                "thread_source",
                "create_note",
                json!({"name": "Worktree", "contentPath": "result.md"}),
            )
            .await
            .unwrap();
        let created: JsonValue = serde_json::from_str(&created).unwrap();
        let note = store
            .read(|tables| tables.note(created["noteId"].as_str().unwrap()))
            .unwrap()
            .unwrap();
        assert_eq!(note.content, "managed worktree");

        let stored_before_switch = records[0].clone();
        let switched = Command::new("git")
            .arg("-C")
            .arg(&records[0].worktree_path)
            .args(["switch", "-c", "review/next"])
            .output()
            .unwrap();
        assert!(
            switched.status.success(),
            "{}",
            String::from_utf8_lossy(&switched.stderr)
        );
        let result = runtime
            .execute_mcp_tool("thread_source", ISOLATE_CURRENT_TASK_TOOL_NAME, json!({}))
            .await
            .unwrap();
        assert_eq!(
            result,
            format!(
                "The current Caffold task is already isolated on branch `review/next` at `{}`. End this turn; the user's next request will continue there.",
                records[0].worktree_path
            )
        );
        assert_eq!(
            store.worktree(&records[0].worktree_id).unwrap().unwrap(),
            stored_before_switch
        );
        fs::rename(&records[0].worktree_path, root.path().join("held-worktree")).unwrap();
        let refused = runtime
            .execute_mcp_tool(
                "thread_source",
                "create_note",
                json!({"name": "Missing worktree", "contentPath": "result.md"}),
            )
            .await
            .unwrap_err();
        assert!(refused.contains("managed worktree"), "{refused}");
        assert_eq!(
            store.read(|tables| tables.note_summaries()).unwrap().len(),
            1
        );
    }

    #[test]
    fn isolate_tool_defaults_change_transfer_to_false_and_accepts_selected_base() {
        let default = serde_json::from_value::<IsolateCurrentTaskArguments>(json!({})).unwrap();
        assert!(!default.include_changes);
        assert!(default.base_ref.is_none());
        let explicit = serde_json::from_value::<IsolateCurrentTaskArguments>(
            json!({ "baseRef": "origin/release", "includeChanges": false }),
        )
        .unwrap();
        assert_eq!(explicit.base_ref.as_deref(), Some("origin/release"));
        assert!(!explicit.include_changes);
    }

    #[tokio::test]
    async fn isolate_tool_rejects_threads_outside_caffold_management() {
        let runtime = test_runtime(TaskStore::memory().unwrap());
        let client = CodexThreadClient::mock(Vec::new());

        runtime.install_test_client(1, client.clone()).await;
        let error = runtime
            .execute_mcp_tool("external_thread", ISOLATE_CURRENT_TASK_TOOL_NAME, json!({}))
            .await
            .unwrap_err();
        assert_eq!(error, "Caffold can only isolate a task that it manages.");
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn isolate_tool_rejects_invalid_arguments_before_reading_the_thread() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedThread::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let runtime = test_runtime(store);
        let client = CodexThreadClient::mock(Vec::new());

        runtime.install_test_client(1, client.clone()).await;

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                ISOLATE_CURRENT_TASK_TOOL_NAME,
                json!({"branchName":" "}),
            )
            .await
            .unwrap_err();
        assert_eq!(
            error,
            "`branchName` must be a non-empty string when provided."
        );

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                ISOLATE_CURRENT_TASK_TOOL_NAME,
                json!({"baseRef":" "}),
            )
            .await
            .unwrap_err();
        assert_eq!(error, "`baseRef` must be a non-empty string when provided.");

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                ISOLATE_CURRENT_TASK_TOOL_NAME,
                json!({"baseRef":"main","includeChanges":true}),
            )
            .await
            .unwrap_err();
        assert_eq!(
            error,
            "`baseRef` cannot be combined with `includeChanges: true`."
        );

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                ISOLATE_CURRENT_TASK_TOOL_NAME,
                json!({"prompt":"unexpected"}),
            )
            .await
            .unwrap_err();
        assert_eq!(
            error,
            "Arguments must use optional non-empty `branchName` and `baseRef` values plus a boolean `includeChanges`."
        );

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                ISOLATE_CURRENT_TASK_TOOL_NAME,
                json!({"includeChanges":"yes"}),
            )
            .await
            .unwrap_err();
        assert_eq!(
            error,
            "Arguments must use optional non-empty `branchName` and `baseRef` values plus a boolean `includeChanges`."
        );
        assert!(client.mock_requests().await.is_empty());
    }
}
