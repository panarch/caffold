use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    sync::{Arc, Mutex as StdMutex},
};
#[cfg(test)]
use std::{future::Future, time::Duration};

use serde::Serialize;
use tokio::sync::{Mutex, broadcast};
#[cfg(test)]
use tokio::sync::{MutexGuard, oneshot};

use super::{
    bots, events::TaskEvents, lifecycle::TaskLifecycle, previews::Previews, push::PushService,
    workspace_access::WorkspaceAccess,
};
use crate::agent::{AgentError, driver::CommandOutput};
use crate::{
    agent::claude::ClaudeClient,
    agent::codex::{
        CodexClient, CodexConnection, CodexDaemonInfo, CodexReadiness, CodexStatusResponse,
        CodexThreadClient, CodexThreadError, CodexUpdateOutcome, CodexUpdateReport,
    },
    agent::grok::GrokClient,
    agent::{Driver, TokenUsage},
    agent::{
        antigravity::AntigravityClient, copilot::CopilotClient, goose::GooseClient,
        muse::MuseClient,
    },
    app::browser_use::BrowserUse,
    app::decision_model::{PermissionReviewer, ReviewerOffer},
    app::tasks::sessions::{SessionSnapshot, TaskSessions},
    fs::RootedFs,
    task_store::{ManagedTask, RunBy, TaskProvider, TaskStore},
};

mod agent_options;
mod bridge;
pub(super) mod calls;
mod completion_push;
mod prompt;
mod schedules;
mod server_requests;
mod task_tools;
mod worktree_continuation;

pub(in crate::app::tasks) use agent_options::{AgentInstallationsPayload, AgentModelsPayload};
use completion_push::CompletionPushMutes;
pub(in crate::app::tasks) use prompt::{PromptInput, PromptSource, SubmissionError};
use server_requests::PendingApproval;
pub(in crate::app::tasks) use worktree_continuation::WorktreeContinuationStatus;

/// Everything a Task is run through, whichever agent runs it.
///
/// It holds the native clients and selects the one that owns the Task. How each agent's process is
/// reached stays inside that agent's client; this side decides what a session
/// hears when a connection comes or goes.
#[derive(Clone)]
pub(in crate::app::tasks) struct TaskRuntime {
    codex: CodexClient,
    claude: ClaudeClient,
    grok: GrokClient,
    antigravity: AntigravityClient,
    goose: GooseClient,
    copilot: CopilotClient,
    muse: MuseClient,
    sessions: TaskSessions,
    events: TaskEvents,
    task_store: TaskStore,
    fs: Option<Arc<RootedFs>>,
    lifecycle: Option<TaskLifecycle>,
    push: Option<PushService>,
    completion_push_mutes: CompletionPushMutes,
    pub(super) previews: Previews,
    pub(super) calls: calls::Calls,
    pub(super) browser: Option<BrowserUse>,
    /// Who answers a permission request before a person is asked to.
    permission_reviewer: Option<PermissionReviewer>,
    approvals: Arc<Mutex<HashMap<String, PendingApproval>>>,
    continuations: Arc<StdMutex<worktree_continuation::WorktreeContinuations>>,
    usage: Arc<StdMutex<BTreeMap<String, ThreadUsageDiagnostics>>>,
    signals: broadcast::Sender<TaskRuntimeSignal>,
    shutdown: broadcast::Sender<()>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct CodexUsageDiagnostics {
    pub(in crate::app::tasks) threads: BTreeMap<String, ThreadUsageDiagnostics>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct ThreadUsageDiagnostics {
    pub(in crate::app::tasks) turn_id: String,
    pub(in crate::app::tasks) token_usage: TokenUsage,
}

/// The agent that owns one Task, ready to be asked about it.
///
/// Which agent that is comes from the Task itself, so nothing above this has to
/// carry it: a Codex Task is reached through the app-server connection, and a
/// Claude Task through the runner, and neither one needs the other to be
/// working.
#[derive(Clone)]
pub(in crate::app::tasks) enum TaskAgent {
    Codex(CodexConnection),
    Claude { driver: Driver },
    Grok { driver: Driver },
    Antigravity { driver: Driver },
    Goose { driver: Driver },
    Copilot { driver: Driver },
    Muse { driver: Driver },
}

/// Which connection a Claude answer came from.
///
/// Codex counts connections because one process serves every thread and is
/// replaced whole. A Claude session is its own process, reached on its own
/// connection, so there is nothing for a generation to tell apart.
const CLAUDE_GENERATION: u64 = 1;

/// Which connection a Grok answer came from.
///
/// Grok's bridge is replaced whole too, but its driver tells each session
/// apart itself: a report from a bridge that is gone never becomes a session
/// event, and a session that lost its bridge says so and is opened again. So
/// the application has nothing to count here either.
const GROK_GENERATION: u64 = 1;
const ANTIGRAVITY_GENERATION: u64 = 1;
const GOOSE_GENERATION: u64 = 1;
const COPILOT_GENERATION: u64 = 1;
const MUSE_GENERATION: u64 = 1;

impl TaskAgent {
    pub(in crate::app::tasks) fn driver(&self) -> Driver {
        match self {
            Self::Codex(connection) => connection.driver(),
            Self::Claude { driver }
            | Self::Grok { driver }
            | Self::Copilot { driver }
            | Self::Muse { driver }
            | Self::Antigravity { driver }
            | Self::Goose { driver } => driver.clone(),
        }
    }

    pub(in crate::app::tasks) fn generation(&self) -> u64 {
        match self {
            Self::Codex(connection) => connection.generation,
            Self::Claude { .. } => CLAUDE_GENERATION,
            Self::Grok { .. } => GROK_GENERATION,
            Self::Antigravity { .. } => ANTIGRAVITY_GENERATION,
            Self::Goose { .. } => GOOSE_GENERATION,
            Self::Copilot { .. } => COPILOT_GENERATION,
            Self::Muse { .. } => MUSE_GENERATION,
        }
    }

    /// How a Task started under this agent will be run.
    ///
    /// Codex holds a thread's working directory and answers for it, so a second
    /// copy in the store would only go stale. Claude has nobody else to ask.
    pub(in crate::app::tasks) fn run_by(&self, cwd: &str) -> RunBy {
        match self {
            Self::Codex(_) => RunBy::Codex,
            Self::Claude { driver } => RunBy::Claude {
                cwd: cwd.to_string(),
                config_dir: driver.claude_config_dir().map(str::to_string),
            },
            Self::Grok { .. } => RunBy::Grok {
                cwd: cwd.to_string(),
            },
            Self::Antigravity { .. } => RunBy::Antigravity { cwd: cwd.into() },
            Self::Goose { .. } => RunBy::Goose { cwd: cwd.into() },
            Self::Copilot { .. } => RunBy::Copilot { cwd: cwd.into() },
            Self::Muse { .. } => RunBy::Muse { cwd: cwd.into() },
        }
    }

    /// The app-server connection, when this Task is Codex's.
    ///
    /// Reading a thread's history, renaming a thread, and recovering a lost
    /// connection are all Codex's own, and a Claude Task simply has none of
    /// them.
    pub(in crate::app::tasks) fn codex(&self) -> Option<&CodexConnection> {
        match self {
            Self::Codex(connection) => Some(connection),
            Self::Claude { .. }
            | Self::Grok { .. }
            | Self::Copilot { .. }
            | Self::Muse { .. }
            | Self::Antigravity { .. }
            | Self::Goose { .. } => None,
        }
    }
}

/// Something that happened to a session, told to whoever is watching it.
///
/// None of these asks which agent the session belongs to, and none should: a
/// session that changed and a session that can no longer be reached are the
/// same news either way.
#[derive(Clone)]
pub(in crate::app::tasks) enum TaskRuntimeSignal {
    /// The conversation or its turns may have moved, so viewers take the whole
    /// Task Detail again.
    SessionChanged {
        thread_id: String,
        snapshot: Box<SessionSnapshot>,
    },
    /// Only the Task's state beside its conversation moved: its status, title,
    /// settings, or context.
    TaskStateChanged {
        thread_id: String,
        snapshot: Box<SessionSnapshot>,
    },
    SessionUnavailable {
        thread_id: String,
        message: String,
    },
    WorktreeContinuationChanged {
        thread_id: String,
    },
}

pub(in crate::app::tasks) use crate::agent::approval::ApprovalResolveError;

impl TaskRuntime {
    pub(super) fn with_browser(mut self, browser: Option<BrowserUse>) -> Self {
        self.browser = browser;
        self
    }

    pub(in crate::app::tasks) async fn workspace_access(
        &self,
        managed: &ManagedTask,
    ) -> Result<WorkspaceAccess, AgentError> {
        let cwd = self.working_directory(managed).await?;
        let lifecycle = self
            .lifecycle
            .as_ref()
            .ok_or_else(|| AgentError::Failed("Task workspace access is unavailable.".into()))?;
        Ok(lifecycle.workspace_access(&managed.task_id, &cwd).await)
    }

    pub(in crate::app::tasks) async fn working_directory(
        &self,
        managed: &ManagedTask,
    ) -> Result<String, AgentError> {
        if let Some(cwd) = bots::fixed_cwd(&self.task_store, self.lifecycle.as_ref(), managed)
            .await
            .map_err(|e| AgentError::Failed(e.to_string()))?
        {
            return Ok(cwd);
        }

        let store = self.task_store.clone();
        let id = managed.task_id.clone();
        let owned = tokio::task::spawn_blocking(move || store.worktree_for_task(&id))
            .await
            .map_err(|error| AgentError::Failed(error.to_string()))?
            .map_err(|error| AgentError::Failed(error.to_string()))?;
        if let Some(worktree) = owned {
            return Ok(worktree.worktree_path);
        }

        // Only ordinary navigation may fall back to a recorded directory.
        let driver = self.agent_for(managed).await?.driver();
        driver
            .working_directory(&managed.task_id)
            .await?
            .or_else(|| managed.run_by.cwd().map(str::to_owned))
            .ok_or_else(|| AgentError::Failed("The Task has no working directory.".into()))
    }

    /// A full output read must not start an unrelated agent just to find
    /// that it never advertises a separate command output.
    pub(in crate::app::tasks) async fn command_output(
        &self,
        managed: &ManagedTask,
        item: &str,
    ) -> Result<Option<CommandOutput>, AgentError> {
        match &managed.run_by {
            RunBy::Muse { .. } => self.muse.command_output(&managed.task_id, item).await,
            RunBy::Codex
            | RunBy::Claude { .. }
            | RunBy::Grok { .. }
            | RunBy::Antigravity { .. }
            | RunBy::Goose { .. }
            | RunBy::Copilot { .. } => Ok(None),
        }
    }

    pub(in crate::app::tasks) async fn require_workspace_write(
        &self,
        managed: &ManagedTask,
    ) -> Result<(), AgentError> {
        if !self.has_other_managed_workspace(&managed.task_id).await? {
            return Ok(());
        }
        self.workspace_access(managed)
            .await?
            .require_write()
            .map_err(AgentError::Failed)
    }

    pub(in crate::app::tasks) async fn has_other_managed_workspace(
        &self,
        task: &str,
    ) -> Result<bool, AgentError> {
        let store = self.task_store.clone();
        let task = task.to_string();
        let root = self
            .lifecycle
            .as_ref()
            .map(|lifecycle| lifecycle.managed_root().to_path_buf());
        tokio::task::spawn_blocking(move || {
            store.read(|tables| {
                let records = tables
                    .managed_worktrees()?
                    .iter()
                    .any(|record| record.task_id.as_deref() != Some(task.as_str()));
                let directories = root.as_ref().is_some_and(|root| {
                    std::fs::read_dir(root)
                        .map(|mut entries| entries.next().is_some())
                        .unwrap_or(true)
                });
                Ok(records || directories)
            })
        })
        .await
        .map_err(|error| AgentError::Failed(error.to_string()))?
        .map_err(|error| AgentError::Failed(error.to_string()))
    }

    pub(in crate::app::tasks) fn new(
        agents: super::AgentRuntimeDependencies,
        sessions: TaskSessions,
        events: TaskEvents,
        task_store: TaskStore,
        preview_root: PathBuf,
        shutdown: broadcast::Sender<()>,
    ) -> Self {
        let (signals, _) = broadcast::channel(64);
        let codex = match agents.codex_mcp {
            Some(bindings) => CodexClient::default().with_mcp(bindings),
            None => CodexClient::default(),
        };
        Self {
            codex,
            browser: None,
            permission_reviewer: None,
            claude: agents.claude,
            grok: agents.grok,
            antigravity: agents.antigravity,
            goose: agents.goose,
            copilot: agents.copilot,
            muse: agents.muse,
            sessions,
            events,
            previews: Previews::new(preview_root, task_store.clone()),
            task_store,
            fs: None,
            lifecycle: None,
            push: None,
            completion_push_mutes: CompletionPushMutes::default(),
            approvals: Arc::new(Mutex::new(HashMap::new())),
            continuations: Arc::default(),
            usage: Arc::new(StdMutex::new(BTreeMap::new())),
            calls: calls::Calls::default(),
            signals,
            shutdown,
        }
    }

    #[cfg(test)]
    pub(super) fn for_tests(
        claude: ClaudeClient,
        grok: GrokClient,
        antigravity: AntigravityClient,
        sessions: TaskSessions,
        events: TaskEvents,
        task_store: TaskStore,
        shutdown: broadcast::Sender<()>,
    ) -> Self {
        Self::new(
            super::AgentRuntimeDependencies {
                claude,
                grok,
                antigravity,
                copilot: CopilotClient::uninstalled(),
                goose: GooseClient::uninstalled(),
                muse: MuseClient::uninstalled(),
                codex_mcp: None,
            },
            sessions,
            events,
            task_store,
            PathBuf::new(),
            shutdown,
        )
    }

    #[cfg(test)]
    pub(super) fn with_codex_mcp(
        mut self,
        bindings: crate::agent::codex::CodexMcpBindings,
    ) -> Self {
        self.codex = self.codex.with_mcp(bindings);
        self
    }

    pub(super) fn with_filesystem(mut self, fs: Arc<RootedFs>) -> Self {
        self.fs = Some(fs);
        self
    }

    pub(in crate::app::tasks) fn forget_queued_push(&self, task: &str, turn: &str) {
        self.completion_push_mutes.take(task, turn);
    }

    pub(in crate::app::tasks) fn startup(&self) {
        self.start_schedules();
        self.watch_claude();
        self.watch_grok();
        self.spawn_antigravity_bridge(self.shutdown.subscribe());
        self.spawn_goose_bridge(self.shutdown.subscribe());
        self.spawn_copilot_bridge(self.shutdown.subscribe());
        self.spawn_muse_bridge(self.shutdown.subscribe());
        self.take_up_antigravity();
        self.take_up_goose();
        self.take_up_copilot();
        self.take_up_muse();
        let runtime = self.clone();
        tokio::spawn(async move {
            let status = runtime.status().await;
            if status.readiness.blocks_task_operations {
                eprintln!(
                    "Codex is not ready for Task operations: {}",
                    status.readiness.diagnostic_message
                );
            }
        });
    }

    /// Codex's shared connection, made when there is none and Codex is ready.
    pub(in crate::app::tasks) async fn connection(
        &self,
    ) -> Result<CodexConnection, CodexThreadError> {
        self.codex.connection(self).await
    }

    /// What Caffold last found about Codex's readiness, without checking again.
    pub(in crate::app::tasks) async fn remembered_codex_readiness(&self) -> Option<CodexReadiness> {
        self.codex.remembered_readiness().await
    }

    /// Codex's connection when one is already usable, without checking or
    /// waiting for a check.
    pub(in crate::app::tasks) async fn usable_codex_connection(&self) -> Option<CodexConnection> {
        self.codex.usable_connection().await
    }

    pub(in crate::app::tasks) async fn client(
        &self,
    ) -> Result<CodexThreadClient, CodexThreadError> {
        self.connection().await.map(|connection| connection.client)
    }

    pub(in crate::app::tasks) async fn status(&self) -> CodexStatusResponse {
        self.status_with_diagnostics().await.0
    }

    pub(in crate::app::tasks) async fn status_with_diagnostics(
        &self,
    ) -> (CodexStatusResponse, u64, bool) {
        self.codex.status_with_diagnostics(self).await
    }

    /// Observe the existing proxy without making a diagnostic request start one.
    pub(in crate::app::tasks) async fn codex_diagnostic_connection(
        &self,
    ) -> Option<CodexConnection> {
        self.codex.existing_connection().await
    }

    pub(in crate::app::tasks) async fn restart_daemon(
        &self,
    ) -> Result<CodexDaemonInfo, CodexThreadError> {
        self.codex
            .restart_daemon_with(self, CodexThreadClient::restart_daemon)
            .await
    }

    #[cfg(test)]
    pub(super) async fn restart_daemon_with<Restart, RestartFuture>(
        &self,
        restart: Restart,
    ) -> Result<CodexDaemonInfo, CodexThreadError>
    where
        Restart: FnOnce() -> RestartFuture,
        RestartFuture: Future<Output = Result<CodexDaemonInfo, CodexThreadError>>,
    {
        self.codex.restart_daemon_with(self, restart).await
    }

    pub(in crate::app::tasks) async fn update_daemon(
        &self,
    ) -> Result<CodexUpdateOutcome, CodexThreadError> {
        self.codex
            .update_daemon_with(self, CodexThreadClient::update_daemon)
            .await
    }

    #[cfg(test)]
    pub(super) async fn update_daemon_with<Update, UpdateFuture>(
        &self,
        update: Update,
    ) -> Result<CodexUpdateOutcome, CodexThreadError>
    where
        Update: FnOnce() -> UpdateFuture,
        UpdateFuture: Future<Output = Result<CodexUpdateOutcome, CodexThreadError>>,
    {
        self.codex.update_daemon_with(self, update).await
    }

    /// What Settings shows about keeping Codex current. Asking starts no
    /// Codex connection.
    pub(in crate::app::tasks) async fn codex_update_report(&self) -> CodexUpdateReport {
        self.codex.update_report().await
    }

    pub(in crate::app::tasks) async fn shutdown(&self) {
        self.antigravity.stop().await;
        self.goose.stop().await;
        self.copilot.stop().await;
        self.muse.stop().await;
        self.codex.shutdown().await;
        // The bridge goes down with the backend; Grok's leader stays up.
        self.grok.stop().await;
    }

    /// Tell the runtime a connection failed, when the agent has one to lose.
    ///
    /// A Claude session is its own process, and a failure reaching one says
    /// nothing about the rest; Codex decides what a failure on its shared
    /// connection means.
    pub(in crate::app::tasks) async fn recover_connection_error_for(
        &self,
        agent: &TaskAgent,
        error: &AgentError,
    ) {
        if let Some(connection) = agent.codex() {
            self.codex.connection_failed(connection, error, self).await;
        }
    }

    #[cfg(test)]
    pub(in crate::app::tasks) async fn install_test_client(
        &self,
        generation: u64,
        client: CodexThreadClient,
    ) {
        self.codex.install_test_client(generation, client).await;
    }

    #[cfg(test)]
    pub(in crate::app::tasks) async fn set_test_readiness(&self, readiness: CodexReadiness) {
        self.codex.set_test_readiness(readiness).await;
    }

    /// Make Codex answer as blocked, so a test can watch what a held agent
    /// costs at the boundary that consults it.
    #[cfg(test)]
    pub(in crate::app::tasks) async fn hold_codex_readiness_for_tests(&self) {
        self.codex.hold_readiness_for_tests().await;
    }

    #[cfg(test)]
    pub(in crate::app::tasks) async fn diagnostics(&self) -> (u64, bool) {
        self.codex.diagnostics().await
    }

    #[cfg(test)]
    pub(in crate::app::tasks) async fn hold_codex_status_check(&self) -> MutexGuard<'_, ()> {
        self.codex.hold_status_check_for_test().await
    }

    #[cfg(test)]
    pub(in crate::app::tasks) async fn hold_process_lock_for_test(
        &self,
        entered: oneshot::Sender<()>,
        duration: Duration,
    ) {
        self.codex
            .hold_process_lock_for_test(entered, duration)
            .await;
    }

    /// Reattach surviving conversations only if the active Task still belongs to this provider.
    async fn resubscribe_surviving_tasks(&self, provider: TaskProvider, live: Vec<String>) {
        if live.is_empty() {
            return;
        }
        let store = self.task_store.clone();
        let managed = tokio::task::spawn_blocking(move || {
            live.into_iter()
                .map(|id| store.get(&id))
                .collect::<Result<Vec<_>, _>>()
        })
        .await;
        let managed = match managed {
            Ok(Ok(managed)) => managed,
            Ok(Err(error)) => {
                eprintln!(
                    "could not read surviving {} Tasks: {error}",
                    provider.as_str()
                );
                return;
            }
            Err(error) => {
                eprintln!("{} Task recovery worker failed: {error}", provider.as_str());
                return;
            }
        };

        for task in managed
            .into_iter()
            .flatten()
            .filter(|task| task.run_by.provider() == provider)
        {
            let _request = self.sessions.reserve_request(&task.task_id).await;
            let snapshot = async {
                let agent = self.agent_for(&task).await?;
                self.sessions
                    .ensure_subscribed(&agent.driver(), agent.generation(), &task.task_id)
                    .await
            }
            .await;
            let task_id = task.task_id;
            match snapshot {
                Ok(snapshot) => {
                    let _ = self.signals.send(TaskRuntimeSignal::SessionChanged {
                        thread_id: task_id,
                        snapshot: Box::new(snapshot),
                    });
                }
                Err(error) => eprintln!(
                    "could not restore surviving {} Task {task_id}: {error}",
                    provider.as_str()
                ),
            }
        }
    }

    pub(in crate::app::tasks) fn with_lifecycle(mut self, lifecycle: TaskLifecycle) -> Self {
        self.lifecycle = Some(lifecycle);
        self
    }

    pub(in crate::app::tasks) fn with_push_service(mut self, push: PushService) -> Self {
        self.push = Some(push);
        self
    }

    /// Begin answering the permission requests nothing warrants asking about.
    ///
    /// A runtime without this reviewer asks a person about everything its
    /// agents ask about, which is what every Task does unless its composer
    /// says otherwise.
    pub(in crate::app::tasks) fn with_permission_reviewer(
        mut self,
        reviewer: PermissionReviewer,
    ) -> Self {
        self.permission_reviewer = Some(reviewer);
        self
    }

    /// How the reviewed mode is offered here: under the chosen decision
    /// model's name, and withheld until that model has a key.
    pub(in crate::app::tasks) fn reviewer_offer(&self) -> ReviewerOffer {
        self.permission_reviewer
            .as_ref()
            .map_or_else(ReviewerOffer::unconfigured, PermissionReviewer::offer)
    }

    pub(in crate::app::tasks) fn subscribe(&self) -> broadcast::Receiver<TaskRuntimeSignal> {
        self.signals.subscribe()
    }

    pub(super) async fn announce_local_change(&self, task_id: &str) {
        if let Some(snapshot) = self.sessions.record_local_state_change(task_id).await {
            self.announce_task_state(task_id, snapshot);
        }
    }

    /// Tell viewers about a change beside the conversation that no agent
    /// report carries, such as the settings a prompt's turn was recorded with.
    pub(in crate::app::tasks) fn announce_task_state(
        &self,
        task_id: &str,
        snapshot: SessionSnapshot,
    ) {
        let _ = self.signals.send(TaskRuntimeSignal::TaskStateChanged {
            thread_id: task_id.to_string(),
            snapshot: Box::new(snapshot),
        });
    }

    /// Claude, however it is being reached.
    pub(in crate::app::tasks) fn claude(&self) -> &ClaudeClient {
        &self.claude
    }

    /// Grok, however it is being reached.
    pub(in crate::app::tasks) fn grok(&self) -> &GrokClient {
        &self.grok
    }

    pub(in crate::app::tasks) fn antigravity(&self) -> &AntigravityClient {
        &self.antigravity
    }

    pub(in crate::app::tasks) fn goose(&self) -> &GooseClient {
        &self.goose
    }

    pub(in crate::app::tasks) fn copilot(&self) -> &CopilotClient {
        &self.copilot
    }

    pub(in crate::app::tasks) fn muse(&self) -> &MuseClient {
        &self.muse
    }

    /// The agent that owns this Task.
    ///
    /// The Task says which one, so a Claude Task is never held up by Codex
    /// being unready and a Codex Task never waits on a runner.
    pub(in crate::app::tasks) async fn task_agent(
        &self,
        task_id: &str,
    ) -> Result<TaskAgent, AgentError> {
        let store = self.task_store.clone();
        let wanted = task_id.to_string();
        let managed = tokio::task::spawn_blocking(move || store.get(&wanted))
            .await
            .map_err(|error| AgentError::Failed(format!("task store worker failed: {error}")))?
            .map_err(|error| AgentError::Failed(error.to_string()))?;
        match managed {
            Some(managed) => self.agent_for(&managed).await,
            // A Task Caffold does not have a row for is not one it can route,
            // and every Task it does have a row for predating a second agent is
            // Codex's.
            None => Ok(TaskAgent::Codex(self.connection().await?)),
        }
    }

    /// The agent that runs a Task, from the row that says so.
    ///
    /// Looking a Task up by name finds it only while it is active, so anything
    /// working on a Task that has been put away — restoring it, deleting it,
    /// listing what has been archived — already holds the row and asks with it.
    /// Asking by name there would find nothing and fall back to Codex, which
    /// for a Claude Task is the wrong agent rather than no answer.
    ///
    /// A Claude Task that has been isolated moved: its session runs in the
    /// managed worktree and the agent keeps the transcript there. The
    /// worktree's path stands whatever state its record is in — an archive
    /// removes the directory, not the transcript the path names — so the
    /// driver is built on it whenever a record exists, and on the row's own
    /// directory only for a Task that never moved.
    pub(in crate::app::tasks) async fn agent_for(
        &self,
        managed: &ManagedTask,
    ) -> Result<TaskAgent, AgentError> {
        self.resolve_task_agent(managed)
            .await
            .map_err(AgentError::Failed)?
    }

    /// Archive and list can tolerate an unavailable provider, but never a
    /// local error locating a Task's managed checkout.
    pub(in crate::app::tasks) async fn resolve_task_agent(
        &self,
        managed: &ManagedTask,
    ) -> Result<Result<TaskAgent, AgentError>, String> {
        Ok(match &managed.run_by {
            RunBy::Claude { cwd, config_dir } => {
                let home = cwd.clone();
                let store = self.task_store.clone();
                let task_id = managed.task_id.clone();
                let worktree =
                    tokio::task::spawn_blocking(move || store.worktree_for_task(&task_id))
                        .await
                        .map_err(|error| format!("task store worker failed: {error}"))?
                        .map_err(|error| error.to_string())?;
                let cwd = worktree
                    .map(|worktree| worktree.worktree_path)
                    .unwrap_or(home);
                Ok(TaskAgent::Claude {
                    driver: self.claude.driver(cwd, config_dir.clone()),
                })
            }
            RunBy::Codex => self
                .connection()
                .await
                .map(TaskAgent::Codex)
                .map_err(AgentError::from),
            // The binding, not the row, says where a Grok Task runs now.
            RunBy::Grok { .. } => Ok(TaskAgent::Grok {
                driver: self
                    .grok
                    .driver_for_task(&managed.task_id, managed.permission_mode.as_deref()),
            }),
            RunBy::Antigravity { .. } => Ok(TaskAgent::Antigravity {
                driver: self.antigravity.driver(),
            }),
            RunBy::Goose { .. } => Ok(TaskAgent::Goose {
                driver: self.goose.driver(),
            }),
            RunBy::Copilot { .. } => Ok(TaskAgent::Copilot {
                driver: self.copilot.driver(),
            }),
            RunBy::Muse { .. } => Ok(TaskAgent::Muse {
                driver: self.muse.driver(),
            }),
        })
    }

    pub(in crate::app::tasks) fn usage_diagnostics(&self) -> CodexUsageDiagnostics {
        let threads = self
            .usage
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        CodexUsageDiagnostics { threads }
    }

    fn record_token_usage(&self, thread_id: &str, turn_id: &str, token_usage: &TokenUsage) {
        self.usage
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(
                thread_id.to_string(),
                ThreadUsageDiagnostics {
                    turn_id: turn_id.to_string(),
                    token_usage: token_usage.clone(),
                },
            );
    }
}

#[cfg(test)]
fn test_runtime(store: TaskStore) -> TaskRuntime {
    test_runtime_with_store(TaskEvents::default(), store)
}

#[cfg(test)]
fn test_runtime_with_store(events: TaskEvents, store: TaskStore) -> TaskRuntime {
    let (shutdown, _) = broadcast::channel(1);
    TaskRuntime::for_tests(
        ClaudeClient::mock().0,
        GrokClient::unreachable(),
        AntigravityClient::uninstalled(),
        TaskSessions::new(events.clone()),
        events,
        store,
        shutdown,
    )
}

#[cfg(test)]
mod tests {
    use crate::agent;
    use serde_json::json;

    use super::*;
    use crate::agent::codex::{
        CodexDaemonInfo, CodexReadiness, CodexReadinessReason, CodexReadinessState,
        CodexUpdateOutcome, MockCodexResponse,
    };
    use crate::app::tasks::events::task_event_record;
    use crate::app::tasks::sessions::SessionLifecycle;

    #[tokio::test]
    async fn transport_failures_withdraw_live_turn_completeness() {
        let runtime = test_runtime(TaskStore::memory().expect("in-memory task store"));
        let thread_id = "thread-live-gap";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "thread": {
                    "id": thread_id,
                    "preview": "Live gap",
                    "status": { "type": "active", "activeFlags": [] },
                    "cwd": "/tmp",
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": [{
                        "id": "turn-live",
                        "items": [],
                        "status": "inProgress",
                        "startedAt": 2.0
                    }]
                },
                "cwd": "/tmp"
            }),
        )]);
        runtime.install_test_client(10, client.clone()).await;
        let _viewer = runtime
            .sessions
            .acquire_viewer(&client.driver(), 10, thread_id)
            .await
            .expect("the live thread is subscribed");

        runtime.events.publish_provider_lifecycle(
            task_event_record(
                thread_id,
                "turn-live:started",
                "turn_started",
                "Turn started",
                Some(json!({
                    "threadId": thread_id,
                    "turnId": "turn-live",
                })),
                2_000,
            ),
            1,
        );
        assert_eq!(runtime.events.fully_observed_turns(thread_id).len(), 1);

        let agent = TaskAgent::Codex(CodexConnection {
            client,
            generation: 10,
        });
        runtime
            .recover_connection_error_for(
                &agent,
                &agent::AgentError::Unreachable("Codex app-server is unavailable.".to_string()),
            )
            .await;

        assert!(runtime.events.fully_observed_turns(thread_id).is_empty());
        assert_eq!(
            runtime.events.for_thread(thread_id).len(),
            1,
            "the report stays visible even though it no longer proves a continuous journal"
        );
    }

    #[tokio::test]
    async fn canonical_blocking_readiness_gates_task_connections() {
        let runtime = test_runtime(TaskStore::memory().expect("in-memory task store"));
        runtime
            .install_test_client(3, CodexThreadClient::mock(Vec::new()))
            .await;
        let readiness = CodexReadiness::blocking(
            CodexReadinessState::UpdateRequired,
            CodexReadinessReason::VersionBelowMinimum,
            "Codex must be updated before Task operations can run.",
            None,
        );
        runtime.set_test_readiness(readiness.clone()).await;

        let error = match runtime.connection().await {
            Ok(_) => panic!("blocking readiness must gate the installed test client"),
            Err(error) => error,
        };

        assert!(matches!(
            error,
            CodexThreadError::Readiness(actual) if *actual == readiness
        ));
    }

    #[tokio::test]
    async fn daemon_restart_releases_the_existing_proxy_before_running_command() {
        let runtime = test_runtime(TaskStore::memory().expect("in-memory task store"));
        runtime
            .install_test_client(7, CodexThreadClient::mock(Vec::new()))
            .await;
        assert_eq!(runtime.diagnostics().await, (7, true));

        let daemon = runtime
            .restart_daemon_with(|| async {
                Ok(CodexDaemonInfo {
                    status: "restarted".to_string(),
                    backend: Some("pid".to_string()),
                    pid: Some(4271),
                    managed_codex_path: None,
                    managed_codex_version: Some("0.155.1".to_string()),
                    socket_path: None,
                    cli_version: Some("0.155.1".to_string()),
                    app_server_version: Some("0.155.1".to_string()),
                })
            })
            .await
            .expect("restart result");

        assert_eq!(daemon.status, "restarted");
        assert_eq!(runtime.diagnostics().await, (7, false));
    }

    #[tokio::test]
    async fn failed_daemon_restart_leaves_the_stale_proxy_released_for_recovery() {
        let runtime = test_runtime(TaskStore::memory().expect("in-memory task store"));
        runtime
            .install_test_client(11, CodexThreadClient::mock(Vec::new()))
            .await;

        let error = runtime
            .restart_daemon_with(|| async {
                Err(CodexThreadError::StartFailed(
                    "daemon restart failed".to_string(),
                ))
            })
            .await
            .expect_err("restart failure");

        assert!(error.to_string().contains("daemon restart failed"));
        assert_eq!(runtime.diagnostics().await, (11, false));
    }

    #[tokio::test]
    async fn daemon_restart_marks_subscribed_sessions_unavailable() {
        let sessions = TaskSessions::default();
        let events = TaskEvents::default();
        let store = TaskStore::memory().expect("in-memory task store");
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            agent::claude::ClaudeClient::mock().0,
            agent::grok::GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            sessions.clone(),
            events,
            store,
            shutdown,
        );
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": "Workspace/rust/codger",
                "thread": {
                    "id": "thread_restart",
                    "preview": "Restart recovery",
                    "status": { "type": "idle" },
                    "cwd": "Workspace/rust/codger",
                    "createdAt": 1.0,
                    "updatedAt": 1.0,
                    "turns": []
                },
                "initialTurnsPage": {
                    "data": [],
                    "nextCursor": null,
                    "backwardsCursor": null
                }
            }),
        )]);
        runtime.install_test_client(13, client.clone()).await;
        sessions
            .ensure_subscribed(&client.driver(), 13, "thread_restart")
            .await
            .expect("subscribed session");
        let mut signals = runtime.subscribe();

        runtime
            .restart_daemon_with(|| async {
                Ok(CodexDaemonInfo {
                    status: "restarted".to_string(),
                    backend: None,
                    pid: None,
                    managed_codex_path: None,
                    managed_codex_version: None,
                    socket_path: None,
                    cli_version: None,
                    app_server_version: None,
                })
            })
            .await
            .expect("restart result");

        let snapshot = sessions
            .snapshot("thread_restart")
            .await
            .expect("session snapshot");
        assert_eq!(snapshot.lifecycle, SessionLifecycle::Error);
        assert_eq!(
            snapshot.last_error.as_deref(),
            Some("Codex runtime is restarting.")
        );
        assert!(matches!(
            signals.try_recv(),
            Ok(TaskRuntimeSignal::SessionUnavailable { thread_id, message })
                if thread_id == "thread_restart" && message == "Codex runtime is restarting."
        ));
    }

    #[tokio::test]
    async fn daemon_update_releases_the_existing_proxy_before_running_command() {
        let runtime = test_runtime(TaskStore::memory().expect("in-memory task store"));
        runtime
            .install_test_client(7, CodexThreadClient::mock(Vec::new()))
            .await;

        let outcome = runtime
            .update_daemon_with(|| async { Ok(update_outcome()) })
            .await
            .expect("update result");

        assert_eq!(outcome, update_outcome());
        assert_eq!(runtime.diagnostics().await, (7, false));
    }

    #[tokio::test]
    async fn failed_daemon_update_leaves_the_stale_proxy_released_for_recovery() {
        let runtime = test_runtime(TaskStore::memory().expect("in-memory task store"));
        runtime
            .install_test_client(11, CodexThreadClient::mock(Vec::new()))
            .await;

        let error = runtime
            .update_daemon_with(|| async {
                Err(CodexThreadError::UpdateFailed(
                    "standalone Codex updater exited with status 1".to_string(),
                ))
            })
            .await
            .expect_err("update failure");

        assert_eq!(
            error.to_string(),
            "Codex update failed: standalone Codex updater exited with status 1"
        );
        assert_eq!(runtime.diagnostics().await, (11, false));
    }

    #[tokio::test]
    async fn daemon_update_marks_subscribed_sessions_unavailable() {
        let sessions = TaskSessions::default();
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            agent::claude::ClaudeClient::mock().0,
            agent::grok::GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            sessions.clone(),
            TaskEvents::default(),
            TaskStore::memory().expect("in-memory task store"),
            shutdown,
        );
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": "Workspace/rust/codger",
                "thread": {
                    "id": "thread_update",
                    "preview": "Update recovery",
                    "status": { "type": "idle" },
                    "cwd": "Workspace/rust/codger",
                    "createdAt": 1.0,
                    "updatedAt": 1.0,
                    "turns": []
                },
                "initialTurnsPage": {
                    "data": [],
                    "nextCursor": null,
                    "backwardsCursor": null
                }
            }),
        )]);
        runtime.install_test_client(13, client.clone()).await;
        sessions
            .ensure_subscribed(&client.driver(), 13, "thread_update")
            .await
            .expect("subscribed session");
        let mut signals = runtime.subscribe();

        runtime
            .update_daemon_with(|| async { Ok(update_outcome()) })
            .await
            .expect("update result");

        let snapshot = sessions
            .snapshot("thread_update")
            .await
            .expect("session snapshot");
        assert_eq!(snapshot.lifecycle, SessionLifecycle::Error);
        assert_eq!(
            snapshot.last_error.as_deref(),
            Some("Codex runtime is updating.")
        );
        assert!(matches!(
            signals.try_recv(),
            Ok(TaskRuntimeSignal::SessionUnavailable { thread_id, message })
                if thread_id == "thread_update" && message == "Codex runtime is updating."
        ));
    }

    fn update_outcome() -> CodexUpdateOutcome {
        serde_json::from_value(json!({
            "status": "updated",
            "installedVersion": "0.156.0",
            "runningVersion": "0.156.0",
            "message": "The managed installation is ready and the running daemon was restarted. Active or queued work may have been interrupted."
        }))
        .expect("update outcome")
    }
}
