use std::{
    collections::{HashSet, VecDeque},
    pin::Pin,
    sync::Arc,
};

use futures_util::{Stream, stream};
use serde::Serialize;
use tokio::sync::{Mutex as AsyncMutex, broadcast};

mod file_links;
mod recorded;

use file_links::{TaskFileLink, TaskFileLinkResolver};

use super::runtime::WorktreeContinuationStatus;
use super::{
    bots,
    events::{
        TaskEventPosition, TaskEventPublication, TaskEventRecord, TaskEvents, TaskHistoryCursor,
        TaskHistoryPage, compose_pending_approval_events, sort_task_events, task_event_turn_id,
    },
    lifecycle::worktree_api_error,
    presence::{active_record, moved_refusal},
    projection::{
        ResolvedTaskCwd, TaskRecord, apply_managed_task_metadata, apply_turn_states_projection,
        managed_task_record, project_managed_worktree_cwd, resolve_conversation_cwd,
        task_record_from_conversation,
    },
    runtime::{TaskAgent, TaskRuntime, TaskRuntimeSignal},
    sync::TaskSync,
    workspace_access::WorkspaceAccess,
    worktrees::ManagedWorktrees,
};
use crate::agent::AgentError;
use crate::{
    agent::{
        AgentCommand, ContextUsage, Conversation, NORMAL_SPEED,
        codex::{CodexConnection, CodexThreadError},
    },
    app::error::{ApiError, ErrorBody},
    app::tasks::sessions::{SessionSnapshot, TaskSessions, ViewerLease},
    fs::RootedFs,
    task_store::{ManagedTask, TaskProvider, TaskStore, TaskStoreError},
};

pub(super) const TASK_DETAIL_TURNS_PAGE_SIZE: usize = 8;
/// The most history events per answer, before adding context and identity updates.
pub(super) const TASK_DETAIL_EVENT_LIMIT: usize = 100;

type RefreshTaskList = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone)]
pub(in crate::app::tasks) struct DetailContext {
    fs: Arc<RootedFs>,
    store: TaskStore,
    worktrees: ManagedWorktrees,
    runtime: TaskRuntime,
    runtime_signals: Arc<AsyncMutex<Option<broadcast::Receiver<TaskRuntimeSignal>>>>,
    sessions: TaskSessions,
    events: TaskEvents,
    file_links: TaskFileLinkResolver,
    sync: TaskSync<TaskDetailPublication>,
    shutdown: broadcast::Sender<()>,
    refresh_task_list: RefreshTaskList,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct TaskDetailResponse {
    browser_prepared: bool,
    preview_count: usize,
    worktree_continuation: Option<WorktreeContinuationStatus>,
    pub(in crate::app::tasks) workspace_access: Option<WorkspaceAccess>,
    pub(in crate::app::tasks) task_id: String,
    pub(in crate::app::tasks) sync_state: TaskSyncState,
    pub(in crate::app::tasks) revision: u64,
    /// Publication watermark for the canonical conversation projection.
    pub(in crate::app::tasks) event_revision: u64,
    pub(in crate::app::tasks) event_reset_revision: u64,
    pub(in crate::app::tasks) event_epoch: Option<String>,
    pub(in crate::app::tasks) task: Option<TaskRecord>,
    pub(in crate::app::tasks) events: Vec<TaskEventRecord>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(in crate::app::tasks) file_links: Vec<TaskFileLink>,
    pub(in crate::app::tasks) events_page: TaskEventsPage,
    /// The projection extent this answer owns; `None` owns only its events.
    pub(in crate::app::tasks) events_range: Option<TaskEventsRange>,
    pub(in crate::app::tasks) pending_approvals: Vec<TaskEventRecord>,
    pub(in crate::app::tasks) history_loading: bool,
    /// Which agent runs this Task, when this answer knows.
    ///
    /// The composer reads it to offer that agent's models and permission modes
    /// and not another's. An error broadcast does not read the store, so it says
    /// nothing here rather than naming an agent it did not look up. Such an
    /// answer carries no Task either, and a Task nobody can read is one nobody
    /// can prompt — so no surface reads this while it is absent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::app::tasks) provider: Option<TaskProvider>,
    pub(in crate::app::tasks) permission_mode: Option<String>,
    pub(in crate::app::tasks) model: Option<String>,
    pub(in crate::app::tasks) reasoning_effort: Option<String>,
    pub(in crate::app::tasks) speed: String,
    /// How full the agent last said this conversation's context is. Only a
    /// session that has heard it can say, so an answer read without one does
    /// not.
    pub(in crate::app::tasks) context: Option<ContextUsage>,
    /// The commands the agent last said this session offers, empty until a
    /// session has heard them.
    pub(in crate::app::tasks) commands: Vec<AgentCommand>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) enum TaskSyncState {
    Loading,
    Ready,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct TaskEventsPage {
    pub(in crate::app::tasks) next_cursor: Option<String>,
}

/// Inclusive backend positions; an open end is `None`.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct TaskEventsRange {
    pub(in crate::app::tasks) from: Option<TaskEventPosition>,
    pub(in crate::app::tasks) to: Option<TaskEventPosition>,
}

/// Where an older-history request continues, in Caffold's own terms.
///
/// `turns` names the app-server page the events belong to and is absent for
/// the page the session already holds; `before` is the position the events
/// must precede and is absent for the page's newest events. The browser only
/// hands the encoded value back.
pub(in crate::app::tasks) type TaskDetailCursor = TaskHistoryCursor;

impl TaskDetailCursor {
    /// A cursor this version did not write is an app-server turn cursor a
    /// browser kept across a replacement.
    fn decode(cursor: &str) -> Self {
        serde_json::from_str(cursor).unwrap_or_else(|_| Self {
            turns: Some(cursor.to_string()),
            ..Self::default()
        })
    }

    fn encode(&self) -> String {
        serde_json::to_string(self).expect("a detail cursor holds only serializable fields")
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct TaskDetailSync {
    pub(in crate::app::tasks) task_id: String,
    pub(in crate::app::tasks) revision: u64,
    pub(in crate::app::tasks) detail: TaskDetailResponse,
    pub(in crate::app::tasks) reason: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::app::tasks) error: Option<ErrorBody>,
}

/// A Task's state beside its conversation, for a change that left the
/// conversation as it was: its record, composer settings, and context. Its
/// revision orders it among the full answers, and it carries no events, so it
/// changes nothing in the conversation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct TaskDetailState {
    browser_prepared: bool,
    preview_count: usize,
    worktree_continuation: Option<WorktreeContinuationStatus>,
    workspace_access: Option<WorkspaceAccess>,
    pub(in crate::app::tasks) task_id: String,
    pub(in crate::app::tasks) revision: u64,
    pub(in crate::app::tasks) task: Option<TaskRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<TaskProvider>,
    permission_mode: Option<String>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    speed: String,
    context: Option<ContextUsage>,
    commands: Vec<AgentCommand>,
}

impl TaskDetailState {
    /// The part of a full answer that lies beside its conversation.
    fn of(detail: TaskDetailResponse) -> Self {
        Self {
            browser_prepared: detail.browser_prepared,
            preview_count: detail.preview_count,
            worktree_continuation: detail.worktree_continuation,
            workspace_access: detail.workspace_access,
            task_id: detail.task_id,
            revision: detail.revision,
            task: detail.task,
            provider: detail.provider,
            permission_mode: detail.permission_mode,
            model: detail.model,
            reasoning_effort: detail.reasoning_effort,
            speed: detail.speed,
            context: detail.context,
            commands: detail.commands,
        }
    }
}

/// What a Task's viewers hear when it changes: the whole Task Detail when its
/// conversation may have moved, or its state alone when only that did.
#[derive(Debug, Clone)]
pub(in crate::app::tasks) enum TaskDetailPublication {
    Sync(Box<TaskDetailSync>),
    State(Box<TaskDetailState>),
}

impl TaskDetailPublication {
    pub(in crate::app::tasks) fn task_id(&self) -> &str {
        match self {
            Self::Sync(sync) => &sync.task_id,
            Self::State(state) => &state.task_id,
        }
    }

    pub(in crate::app::tasks) fn revision(&self) -> u64 {
        match self {
            Self::Sync(sync) => sync.revision,
            Self::State(state) => state.revision,
        }
    }

    pub(in crate::app::tasks) fn task(&self) -> Option<&TaskRecord> {
        match self {
            Self::Sync(sync) => sync.detail.task.as_ref(),
            Self::State(state) => state.task.as_ref(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct TaskEventEnvelope {
    task_id: String,
    /// Exact revision captured when this delta entered the Task projection.
    event_revision: u64,
    /// Transitional session revision retained until the frontend consumes the
    /// independent conversation-projection sequence.
    revision: u64,
    event: TaskEventRecord,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    file_links: Vec<TaskFileLink>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", content = "payload")]
pub(in crate::app) enum DetailLiveEvent {
    #[serde(rename = "task-sync")]
    Sync(Box<TaskDetailSync>),
    #[serde(rename = "task-state")]
    State(Box<TaskDetailState>),
    #[serde(rename = "task-event")]
    Event(Box<TaskEventEnvelope>),
}

pub(in crate::app) type DetailLiveStream = Pin<Box<dyn Stream<Item = DetailLiveEvent> + Send>>;

impl DetailContext {
    #[allow(clippy::too_many_arguments)]
    pub(in crate::app::tasks) fn new(
        fs: Arc<RootedFs>,
        store: TaskStore,
        worktrees: ManagedWorktrees,
        runtime: TaskRuntime,
        runtime_signals: broadcast::Receiver<TaskRuntimeSignal>,
        sessions: TaskSessions,
        events: TaskEvents,
        sync: TaskSync<TaskDetailPublication>,
        shutdown: broadcast::Sender<()>,
        refresh_task_list: impl Fn(&str) + Send + Sync + 'static,
    ) -> Self {
        Self {
            file_links: TaskFileLinkResolver::new(fs.clone()),
            fs,
            store,
            worktrees,
            runtime,
            runtime_signals: Arc::new(AsyncMutex::new(Some(runtime_signals))),
            sessions,
            events,
            sync,
            shutdown,
            refresh_task_list: Arc::new(refresh_task_list),
        }
    }

    pub(in crate::app::tasks) async fn connection(
        &self,
    ) -> Result<CodexConnection, CodexThreadError> {
        self.runtime.connection().await
    }

    /// The agent that owns this Task, ready to be asked about it.
    pub(in crate::app::tasks) async fn agent(
        &self,
        task_id: &str,
    ) -> Result<TaskAgent, AgentError> {
        self.runtime.task_agent(task_id).await
    }

    /// Turn every agent's session signals into the publications Task List and
    /// Task Detail read. It runs from server start, whichever agent is
    /// reachable, so no agent's connection is what switches it on.
    pub(in crate::app::tasks) fn start_runtime_signal_driver(&self) {
        let context = self.clone();
        tokio::spawn(async move { context.ensure_runtime_signal_driver().await });
    }

    pub(in crate::app::tasks) async fn get(
        &self,
        task_id: &str,
        cursor: Option<&str>,
    ) -> Result<TaskDetailResponse, ApiError> {
        let cursor = cursor.map(str::trim).filter(|cursor| !cursor.is_empty());
        let failed_opens = self.sessions.failed_opens(task_id).await;
        let _mutation = self.sessions.reserve_mutation(task_id).await;
        if let Some(detail) = self.recorded_detail(task_id, cursor).await? {
            return Ok(detail);
        }
        self.check_worktree(task_id).await?;
        self.prepare_detail(task_id).await?;

        if let Some(cursor) = cursor {
            let agent = self.agent(task_id).await?;
            let _viewer = self
                .sessions
                .acquire_viewer(&agent.driver(), agent.generation(), task_id)
                .await?;
            return self.read(&agent, task_id, Some(cursor)).await;
        }

        let viewer = self.sessions.reserve_viewer(task_id).await;
        let (detail, failure) = self.cached(task_id).await?;
        if failure.is_some() {
            // REST may be the browser's only path to a readable Task. Wait for
            // this attempt instead of returning the old failure or a placeholder.
            let snapshot = self.open_detail(task_id, failed_opens).await?;
            let detail = self
                .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
                .await?;
            self.publish_snapshot(detail.clone(), "session-bootstrap");
            return Ok(detail);
        }

        let baseline_revision = detail.revision;
        let context = self.clone();
        let task_id = task_id.to_string();
        tokio::spawn(async move {
            context
                .bootstrap(&task_id, baseline_revision, failed_opens)
                .await;
            drop(viewer);
        });
        Ok(detail)
    }

    pub(in crate::app::tasks) async fn stream(
        &self,
        task_id: &str,
    ) -> Result<DetailLiveStream, ApiError> {
        self.restore_managed_composer_settings(task_id).await?;
        let receiver = self.events.subscribe();
        let sync_receiver = self.sync.subscribe_updates();
        let viewer = self.sessions.reserve_viewer(task_id).await;
        let failed_opens = self.sessions.failed_opens(task_id).await;

        let (detail, error) = match self.cached(task_id).await {
            Ok((detail, _)) => (detail, None),
            Err(ApiError::Diagnostic(error)) => (
                loading_detail(task_id, 0, self.store_get(task_id).await?.as_ref()),
                Some(*error),
            ),
            Err(error) => return Err(error),
        };
        let baseline_revision = detail.revision;
        let file_link_task_root = detail.task.as_ref().map(file_links::task_root);
        let opening = opening_messages(task_id, detail, error);

        let context = self.clone();
        let bootstrap_task_id = task_id.to_string();
        tokio::spawn(async move {
            context
                .bootstrap(&bootstrap_task_id, baseline_revision, failed_opens)
                .await;
        });

        let state = DetailStream {
            opening,
            events: receiver,
            sync: sync_receiver,
            shutdown: self.shutdown.subscribe(),
            task_id: task_id.to_string(),
            _viewer: viewer,
            context: self.clone(),
            file_link_task_root,
        };
        Ok(Box::pin(stream::unfold(state, |mut state| async move {
            state.next().await.map(|event| (event, state))
        })))
    }

    pub(in crate::app::tasks) async fn read(
        &self,
        agent: &TaskAgent,
        task_id: &str,
        cursor: Option<&str>,
    ) -> Result<TaskDetailResponse, ApiError> {
        if let Some(detail) = self.recorded_detail(task_id, cursor).await? {
            return Ok(detail);
        }
        self.check_worktree(task_id).await?;
        self.restore_managed_composer_settings(task_id).await?;

        let cursor = cursor.map(TaskDetailCursor::decode).unwrap_or_default();
        let mut snapshot = self
            .sessions
            .load_metadata(&agent.driver(), agent.generation(), task_id)
            .await?;

        let older = cursor != TaskDetailCursor::default();
        let request = older.then(|| self.events.begin_history_request(task_id));
        let response_page = match self.events.cached_history_page(task_id, &cursor) {
            Some(page) => Some(page),
            None if older => {
                let (current, page) = self
                    .sessions
                    .load_history_page(
                        &agent.driver(),
                        agent.generation(),
                        task_id,
                        &cursor,
                        TASK_DETAIL_TURNS_PAGE_SIZE,
                    )
                    .await?;
                snapshot = current;
                Some(page)
            }
            // A latest-page cache miss does not authorize a new baseline read.
            // Subscription owns that read; retained live evidence stays usable.
            None => None,
        };

        if let Some(page) = &response_page {
            if let Some(id) = &cursor.item_id
                && !page
                    .events
                    .iter()
                    .any(|event| &event.id == id && Some(event.position) == cursor.before)
            {
                self.events.trim(task_id);
                return Err(ApiError::Agent(
                    "conversation history continuation is no longer available".to_string(),
                ));
            }

            if let Some(request) = request {
                let (window, _, next) =
                    window_detail_events(page.events.clone(), None, &cursor, page.next.clone());
                let pin = next
                    .as_deref()
                    .map(TaskDetailCursor::decode)
                    .and_then(|next| next.turn_id)
                    .filter(|id| {
                        page.events
                            .iter()
                            .any(|event| task_event_turn_id(event) == Some(id))
                    })
                    .or_else(|| {
                        window
                            .iter()
                            .find_map(task_event_turn_id)
                            .map(str::to_string)
                    });
                self.events
                    .finish_history_request(task_id, request, pin.as_deref());
            }
        }

        self.events.trim(task_id);
        self.assemble_snapshot(snapshot, response_page, cursor)
            .await
    }

    /// Failed observations cannot supply metadata or history. A new stream
    /// starts loading and bootstraps as usual. A direct read waits for recovery.
    pub(in crate::app::tasks) async fn cached(
        &self,
        task_id: &str,
    ) -> Result<(TaskDetailResponse, Option<String>), ApiError> {
        if let Some(detail) = self.recorded_detail(task_id, None).await? {
            return Ok((detail, None));
        }
        self.check_worktree(task_id).await?;
        let stored = self.store_get(task_id).await?;
        let Some(snapshot) = self.sessions.snapshot(task_id).await else {
            return Ok((loading_detail(task_id, 0, stored.as_ref()), None));
        };
        if snapshot.last_error.is_some() || snapshot.conversation.is_none() {
            return Ok((
                loading_detail(task_id, snapshot.revision, stored.as_ref()),
                snapshot.last_error,
            ));
        }
        let detail = self
            .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
            .await?;
        Ok((detail, None))
    }

    pub(in crate::app::tasks) async fn bootstrap(
        &self,
        task_id: &str,
        baseline_revision: u64,
        failed_opens: u64,
    ) {
        let _mutation = self.sessions.reserve_mutation(task_id).await;
        match self.recorded_access(task_id).await {
            Ok(Some(_)) => return,
            Ok(None) => {}
            Err(error) => {
                self.broadcast_error(task_id, error.into_error_body()).await;
                return;
            }
        }
        if let Err(error) = self.check_worktree(task_id).await {
            self.broadcast_error(task_id, error.into_error_body()).await;
            return;
        }

        if let Err(error) = self.prepare_detail(task_id).await {
            self.broadcast_error(task_id, error.into_error_body()).await;
            return;
        }

        match self.open_detail(task_id, failed_opens).await {
            Ok(snapshot) if snapshot.revision > baseline_revision => {
                self.broadcast_snapshot(task_id, snapshot, "session-bootstrap")
                    .await;
            }
            Ok(_) => {}
            Err(error) => self.broadcast_unavailable(task_id, error).await,
        }
    }

    async fn open_detail(
        &self,
        task_id: &str,
        failed_opens: u64,
    ) -> Result<SessionSnapshot, AgentError> {
        let result = match self.agent(task_id).await {
            Ok(agent) => {
                self.sessions
                    .open_for_detail(&agent.driver(), agent.generation(), task_id, failed_opens)
                    .await
            }
            Err(error) => {
                self.sessions.fail_external_sync(task_id, &error).await;
                Err(error)
            }
        };
        if matches!(result, Err(AgentError::ConversationGone(_))) {
            (self.refresh_task_list)(task_id);
        }
        result
    }

    pub(in crate::app::tasks) async fn assemble_snapshot(
        &self,
        snapshot: SessionSnapshot,
        response_page: Option<TaskHistoryPage>,
        cursor: TaskDetailCursor,
    ) -> Result<TaskDetailResponse, ApiError> {
        let revision = snapshot.revision;
        let permission_mode = snapshot.permission_mode;
        let session_model = snapshot.model.clone();
        let session_reasoning_effort = snapshot.reasoning_effort.clone();
        let session_speed = snapshot.speed.clone();
        let context = snapshot.context;
        let commands = snapshot.commands.clone();
        let task_id = snapshot
            .conversation
            .as_ref()
            .map(|thread| thread.id.clone())
            .ok_or_else(|| ApiError::Agent("subscribed thread metadata is missing".to_string()))?;

        let older_page = cursor != TaskDetailCursor::default();
        let page = response_page.or_else(|| self.events.cached_history_page(&task_id, &cursor));
        let history_loading = snapshot.history_base_revision.is_none();
        let event_epoch = page.as_ref().map(|page| page.epoch.clone());
        let event_reset_revision = page
            .as_ref()
            .map(|page| page.reset_revision)
            .unwrap_or_default();
        let event_revision = page.as_ref().map(|page| page.revision).unwrap_or_default();
        let older_turns = page.as_ref().and_then(|page| page.next.clone());
        let owns_extent = page.as_ref().is_some_and(|page| page.owns_extent);
        let (history, supplemental) = page
            .map(|page| (page.events, page.supplemental))
            .unwrap_or_default();

        let mut conversation = snapshot
            .conversation
            .expect("conversation metadata was checked above");
        let managed = self.store_get(&task_id).await?;
        let bot_id = bots::bot_id(&self.store, &task_id).await?;
        let (conversation, resolved_cwd) = if bot_id.is_some()
            && let Some(row) = &managed
        {
            conversation.cwd = self.runtime.working_directory(row).await?;
            let cwd = resolve_conversation_cwd(&self.fs, &conversation);
            (conversation, cwd)
        } else {
            self.check_worktree(&task_id).await?;
            self.project_managed_worktree_cwd(conversation)?
        };

        let pending_approvals = self.runtime.approval_events(&task_id).await;
        // Only a genuinely empty current snapshot can clear the whole history.
        let empty_current = !older_page && supplemental.is_empty() && pending_approvals.is_empty();
        let owned_extent =
            (owns_extent && !history_loading && (!history.is_empty() || empty_current))
                .then(|| history_extent(&history, older_page));
        let (history, events_range, next_cursor) =
            window_detail_events(history, owned_extent, &cursor, older_turns);
        let pending: &[TaskEventRecord] = if older_page { &[] } else { &pending_approvals };
        let mut events = detail_events(history, supplemental, pending);

        let mut task = task_record_from_conversation(&conversation, &events, resolved_cwd.as_ref());
        let turn_states = snapshot
            .turns_page
            .as_ref()
            .map(|page| page.turns.iter().rev().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        apply_turn_states_projection(&mut task, &turn_states);
        if let Some(current) = managed {
            task.bot_id = bot_id;
            apply_managed_task_metadata(&mut task, &current);
            let (projected_events, file_links) = self.file_links.project_task(&task, &events).await;
            events = projected_events;

            let provider = Some(current.run_by.provider());
            let reasoning_effort = if session_model.is_some() {
                session_reasoning_effort
            } else {
                session_reasoning_effort.or(current.reasoning_effort)
            };
            let model = session_model.or(current.model);
            let permission_mode = permission_mode.or(current.permission_mode);
            return Ok(TaskDetailResponse {
                browser_prepared: self.browser_prepared(&task_id),
                preview_count: self.runtime.previews.count(&task_id).await?,
                worktree_continuation: self.runtime.worktree_continuation_status(&task_id),
                workspace_access: Some(self.inspect_workspace(&task_id, &conversation.cwd).await),
                task_id,
                sync_state: TaskSyncState::Ready,
                revision,
                event_revision,
                event_reset_revision,
                event_epoch,
                task: Some(task),
                events,
                file_links,
                events_page: TaskEventsPage { next_cursor },
                events_range,
                pending_approvals,
                history_loading,
                provider,
                permission_mode,
                model,
                reasoning_effort,
                speed: session_speed,
                context,
                commands,
            });
        }
        Err(moved_refusal(&self.store, &task_id).await)
    }

    fn browser_prepared(&self, task: &str) -> bool {
        self.runtime
            .browser
            .as_ref()
            .is_some_and(|host| host.prepared(task))
    }

    pub(in crate::app::tasks) fn record_from_conversation(
        &self,
        conversation: &Conversation,
    ) -> Result<TaskRecord, ApiError> {
        managed_task_record(&self.fs, &self.store, conversation.clone())
    }

    fn project_managed_worktree_cwd(
        &self,
        conversation: Conversation,
    ) -> Result<(Conversation, Option<ResolvedTaskCwd>), ApiError> {
        project_managed_worktree_cwd(&self.fs, &self.store, conversation)
    }

    async fn ensure_runtime_signal_driver(&self) {
        let Some(mut receiver) = self.runtime_signals.lock().await.take() else {
            return;
        };
        let context = self.clone();
        let mut shutdown = self.shutdown.subscribe();
        tokio::spawn(async move {
            loop {
                let signal = tokio::select! {
                    _ = shutdown.recv() => return,
                    signal = receiver.recv() => signal,
                };
                match signal {
                    Ok(TaskRuntimeSignal::SessionChanged {
                        thread_id,
                        snapshot,
                    }) => {
                        context
                            .broadcast_snapshot(&thread_id, *snapshot, "app-server-notification")
                            .await;
                    }
                    Ok(TaskRuntimeSignal::TaskStateChanged {
                        thread_id,
                        snapshot,
                    }) => {
                        context.broadcast_state(&thread_id, *snapshot).await;
                    }
                    Ok(TaskRuntimeSignal::WorktreeContinuationChanged { thread_id }) => {
                        if let Some(snapshot) =
                            context.sessions.record_local_state_change(&thread_id).await
                        {
                            context.broadcast_state(&thread_id, snapshot).await;
                        }
                    }
                    Ok(TaskRuntimeSignal::SessionUnavailable { thread_id, message }) => {
                        if let Err(error) = context.check_worktree(&thread_id).await {
                            context
                                .broadcast_error(&thread_id, error.into_error_body())
                                .await;
                        } else {
                            context
                                .broadcast_unavailable(&thread_id, AgentError::Failed(message))
                                .await;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => {
                        return;
                    }
                }
            }
        });
    }

    async fn broadcast_snapshot(
        &self,
        task_id: &str,
        snapshot: SessionSnapshot,
        reason: &'static str,
    ) {
        let detail = match self
            .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
            .await
        {
            Ok(detail) => detail,
            Err(error) => {
                self.broadcast_error(task_id, error.into_error_body()).await;
                return;
            }
        };
        self.publish_snapshot(detail, reason);
    }

    fn publish_snapshot(&self, detail: TaskDetailResponse, reason: &'static str) {
        self.sync
            .publish(TaskDetailPublication::Sync(Box::new(TaskDetailSync {
                revision: detail.revision,
                task_id: detail.task_id.clone(),
                detail,
                reason,
                error: None,
            })));
    }

    /// Recorded Tasks have no live session to announce a local change.
    pub(in crate::app::tasks) async fn publish_local_change(
        &self,
        task_id: &str,
        reason: &'static str,
    ) {
        match self.recorded_access(task_id).await {
            Ok(Some(_)) => {
                self.publish_recorded_detail(task_id, reason).await;
            }
            Ok(None) => self.runtime.announce_local_change(task_id).await,
            Err(error) => {
                self.broadcast_error(task_id, error.into_error_body()).await;
            }
        }
    }

    /// Tell viewers about a change beside the conversation. The conversation
    /// is not sent again: its items reach viewers as their own events.
    async fn broadcast_state(&self, task_id: &str, snapshot: SessionSnapshot) {
        match self
            .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
            .await
        {
            Ok(detail) => {
                self.sync
                    .publish(TaskDetailPublication::State(Box::new(TaskDetailState::of(
                        detail,
                    ))))
            }
            Err(error) => {
                self.broadcast_error(task_id, error.into_error_body()).await;
            }
        }
    }

    async fn broadcast_unavailable(&self, task_id: &str, failure: AgentError) {
        if let Some((revision, error)) = self.sessions.unavailable_detail(task_id, failure).await {
            self.publish_error(task_id, revision, ApiError::from(error).into_error_body());
        }
    }

    async fn broadcast_error(&self, task_id: &str, error: ErrorBody) {
        let revision = self
            .sessions
            .snapshot(task_id)
            .await
            .map(|snapshot| snapshot.revision)
            .unwrap_or_default();
        self.publish_error(task_id, revision, error);
    }

    fn publish_error(&self, task_id: &str, revision: u64, error: ErrorBody) {
        let detail = loading_detail(task_id, revision, None);
        self.sync
            .publish(TaskDetailPublication::Sync(Box::new(TaskDetailSync {
                task_id: task_id.to_string(),
                revision,
                detail,
                reason: "canonical-source-error",
                error: Some(error),
            })));
    }

    async fn check_worktree(&self, task_id: &str) -> Result<(), ApiError> {
        if let Some(error) = self
            .worktrees
            .availability_error(task_id.to_string())
            .await
            .map_err(worktree_api_error)?
        {
            return Err(ApiError::Diagnostic(Box::new(error)));
        }
        Ok(())
    }

    async fn store_get(&self, task_id: &str) -> Result<Option<ManagedTask>, ApiError> {
        let store = self.store.clone();
        let task_id = task_id.to_string();
        tokio::task::spawn_blocking(move || store.get(&task_id))
            .await
            .map_err(store_join_error)?
            .map_err(store_error)
    }

    // Only get and bootstrap hold the mutation lease while opening a session.
    // A live subscription may serve cached data immediately and joins bootstrap.
    async fn prepare_detail(&self, task_id: &str) -> Result<(), ApiError> {
        let managed = self.restore_managed_composer_settings(task_id).await?;
        self.runtime.prepare_bot_session(&managed).await?;
        Ok(())
    }

    async fn restore_managed_composer_settings(
        &self,
        task_id: &str,
    ) -> Result<ManagedTask, ApiError> {
        let managed = active_record(&self.store, task_id).await?;
        self.sessions
            .restore_managed_composer_settings(
                task_id,
                &managed.speed,
                managed.permission_mode.as_deref(),
            )
            .await;

        Ok(managed)
    }
}

pub(in crate::app::tasks) fn loading_detail(
    task_id: &str,
    revision: u64,
    managed: Option<&ManagedTask>,
) -> TaskDetailResponse {
    TaskDetailResponse {
        browser_prepared: false,
        preview_count: 0,
        worktree_continuation: None,
        workspace_access: None,
        task_id: task_id.to_string(),
        sync_state: TaskSyncState::Loading,
        revision,
        // A loading/error answer carries no conversation events, so it cannot
        // claim to cover retained deltas that a later readable snapshot will
        // include.
        event_revision: 0,
        event_reset_revision: 0,
        event_epoch: None,
        task: None,
        events: Vec::new(),
        file_links: Vec::new(),
        events_page: TaskEventsPage { next_cursor: None },
        events_range: None,
        pending_approvals: Vec::new(),
        history_loading: true,
        provider: managed.map(|thread| thread.run_by.provider()),
        permission_mode: managed.and_then(|thread| thread.permission_mode.clone()),
        model: managed.and_then(|thread| thread.model.clone()),
        reasoning_effort: managed.and_then(|thread| thread.reasoning_effort.clone()),
        speed: managed.map_or_else(|| NORMAL_SPEED.to_string(), |thread| thread.speed.clone()),
        context: None,
        commands: Vec::new(),
    }
}

/// What a new subscription hears before anything published after it.
///
/// A conversation the session already holds goes out as two messages: the
/// Task beside its conversation, which is small, and then the page itself.
/// The browser gives a channel a few seconds to bootstrap, and on a slow link
/// a whole page can take longer than that to arrive.
fn opening_messages(
    task_id: &str,
    detail: TaskDetailResponse,
    error: Option<ErrorBody>,
) -> VecDeque<DetailLiveEvent> {
    let sync = |detail: TaskDetailResponse, reason, error| {
        DetailLiveEvent::Sync(Box::new(TaskDetailSync {
            task_id: task_id.to_string(),
            revision: detail.revision,
            detail,
            reason,
            error,
        }))
    };

    if error.is_some()
        || detail.task.is_none()
        || (detail.history_loading && detail.events.is_empty())
    {
        return VecDeque::from([sync(detail, "stream-bootstrap", error)]);
    }
    VecDeque::from([
        sync(without_conversation(&detail), "stream-bootstrap", None),
        sync(detail, "stream-page", None),
    ])
}

/// The same answer with its conversation held back, shaped like one whose
/// history is still loading: no events, and no extent, so it removes nothing
/// a browser already shows.
fn without_conversation(detail: &TaskDetailResponse) -> TaskDetailResponse {
    TaskDetailResponse {
        browser_prepared: detail.browser_prepared,
        preview_count: detail.preview_count,
        worktree_continuation: detail.worktree_continuation.clone(),
        workspace_access: detail.workspace_access.clone(),
        task_id: detail.task_id.clone(),
        sync_state: detail.sync_state,
        revision: detail.revision,
        event_revision: 0,
        event_reset_revision: 0,
        event_epoch: None,
        task: detail.task.clone(),
        events: Vec::new(),
        file_links: Vec::new(),
        events_page: TaskEventsPage { next_cursor: None },
        events_range: None,
        pending_approvals: Vec::new(),
        history_loading: true,
        provider: detail.provider,
        permission_mode: detail.permission_mode.clone(),
        model: detail.model.clone(),
        reasoning_effort: detail.reasoning_effort.clone(),
        speed: detail.speed.clone(),
        context: detail.context,
        commands: detail.commands.clone(),
    }
}

/// A viewer keeps its provider lease while repairing lost delivery. Both
/// receivers are attached before capturing the replacement cache snapshot.
struct DetailStream {
    opening: VecDeque<DetailLiveEvent>,
    events: broadcast::Receiver<TaskEventPublication>,
    sync: broadcast::Receiver<TaskDetailPublication>,
    shutdown: broadcast::Receiver<()>,
    task_id: String,
    _viewer: ViewerLease,
    context: DetailContext,
    file_link_task_root: Option<file_links::LinkRoot>,
}

enum DetailDelivery {
    Detail(TaskDetailPublication),
    Event(Box<TaskEventPublication>),
}

impl DetailStream {
    async fn next(&mut self) -> Option<DetailLiveEvent> {
        if let Some(opening) = self.opening.pop_front() {
            return Some(opening);
        }

        loop {
            let message = tokio::select! {
                _ = self.shutdown.recv() => return None,
                message = self.sync.recv() => message.map(DetailDelivery::Detail),
                message = self.events.recv() => message.map(|event| DetailDelivery::Event(Box::new(event))),
            };
            match message {
                Ok(DetailDelivery::Detail(publication))
                    if publication.task_id() == self.task_id =>
                {
                    self.file_link_task_root = publication
                        .task()
                        .map(file_links::task_root)
                        .or(self.file_link_task_root.take());
                    return Some(match publication {
                        TaskDetailPublication::Sync(sync) => DetailLiveEvent::Sync(sync),
                        TaskDetailPublication::State(state) => DetailLiveEvent::State(state),
                    });
                }
                Ok(DetailDelivery::Event(publication))
                    if publication.event.task_id == self.task_id =>
                {
                    let revision = self
                        .context
                        .sessions
                        .snapshot(&self.task_id)
                        .await
                        .map(|snapshot| snapshot.revision)
                        .unwrap_or_default();
                    let (event, file_links) = match self.file_link_task_root.as_ref() {
                        Some(root) => {
                            self.context
                                .file_links
                                .project_event(root, &publication.event)
                                .await
                        }
                        None => (publication.event, Vec::new()),
                    };
                    return Some(DetailLiveEvent::Event(Box::new(TaskEventEnvelope {
                        task_id: self.task_id.clone(),
                        event_revision: publication.revision,
                        revision,
                        event,
                        file_links,
                    })));
                }
                Ok(_) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    self.events = self.context.events.subscribe();
                    self.sync = self.context.sync.subscribe_updates();
                    let (detail, failure) = self.context.cached(&self.task_id).await.ok()?;
                    self.file_link_task_root = detail.task.as_ref().map(file_links::task_root);
                    return Some(DetailLiveEvent::Sync(Box::new(TaskDetailSync {
                        task_id: self.task_id.clone(),
                        revision: detail.revision,
                        detail,
                        reason: "stream-recovery",
                        error: failure.map(|message| ApiError::Agent(message).into_error_body()),
                    })));
                }
            }
        }
    }
}

/// Attach local observations to the turns in this window. The current
/// answer also shows active requests that arrived ahead of their turns.
fn detail_events(
    mut history: Vec<TaskEventRecord>,
    mut supplemental: Vec<TaskEventRecord>,
    pending: &[TaskEventRecord],
) -> Vec<TaskEventRecord> {
    if !history.is_empty() && !supplemental.is_empty() {
        let turns = history
            .iter()
            .filter_map(task_event_turn_id)
            .collect::<HashSet<_>>();
        supplemental.retain(|event| task_event_turn_id(event).is_none_or(|id| turns.contains(id)));
    }
    history.extend(supplemental);
    if !pending.is_empty() {
        history = compose_pending_approval_events(history, pending.to_vec());
    }
    sort_task_events(&mut history);
    history
}

/// The extent a provider-history page would own: its own events, and
/// everything after them when it is the current page.
fn history_extent(history: &[TaskEventRecord], older_page: bool) -> TaskEventsRange {
    let mut positions = history.iter().map(|event| event.position);
    let Some(first) = positions.next() else {
        return TaskEventsRange {
            from: None,
            to: None,
        };
    };
    let (from, to) = positions.fold((first, first), |(from, to), position| {
        (min_position(from, position), max_position(to, position))
    });
    TaskEventsRange {
        from: Some(from),
        to: older_page.then_some(to),
    }
}

/// The slice of a page one answer carries, and where the next one continues.
///
/// A cursor with `before` keeps only the events ahead of that position, so
/// the answer owns exactly the span it contains. When the newest events still
/// leave earlier ones behind, the next cursor continues within this page;
/// otherwise it moves on to the older app-server turns, if any.
fn window_detail_events(
    events: Vec<TaskEventRecord>,
    extent: Option<TaskEventsRange>,
    cursor: &TaskDetailCursor,
    older_turns: Option<TaskDetailCursor>,
) -> (
    Vec<TaskEventRecord>,
    Option<TaskEventsRange>,
    Option<String>,
) {
    let (events, extent) = match cursor.before {
        Some(before) => {
            let events = events
                .into_iter()
                .filter(|event| {
                    (event.position.anchor_ms, event.position.index)
                        < (before.anchor_ms, before.index)
                })
                .collect::<Vec<_>>();
            let to = events.last().map(|event| event.position);
            let extent = to.and_then(|to| {
                extent.map(|extent| TaskEventsRange {
                    from: extent.from,
                    to: Some(to),
                })
            });
            (events, extent)
        }
        None => (events, extent),
    };

    let (events, range, cut_at) = bound_detail_events(events, extent);
    let next_cursor = match cut_at {
        Some(before) => Some(TaskDetailCursor {
            turns: cursor.turns.clone(),
            before: Some(before),
            turn_id: events
                .iter()
                .find(|event| event.position == before)
                .and_then(task_event_turn_id)
                .map(str::to_string),
            item_id: events
                .iter()
                .find(|event| event.position == before)
                .map(|event| event.id.clone()),
        }),
        None => older_turns,
    }
    .map(|cursor| cursor.encode());
    (events, range, next_cursor)
}

/// Keep the newest `TASK_DETAIL_EVENT_LIMIT` events plus the turn boundaries
/// they belong to. The owned extent starts at the first kept event, so the
/// boundary events ahead of it are identity updates rather than membership.
/// The position of the first kept event comes back when something was cut.
fn bound_detail_events(
    mut events: Vec<TaskEventRecord>,
    extent: Option<TaskEventsRange>,
) -> (
    Vec<TaskEventRecord>,
    Option<TaskEventsRange>,
    Option<TaskEventPosition>,
) {
    if events.len() <= TASK_DETAIL_EVENT_LIMIT {
        return (events, extent, None);
    }
    let tail = events.split_off(events.len() - TASK_DETAIL_EVENT_LIMIT);
    let kept_turns = tail
        .iter()
        .filter_map(task_event_turn_id)
        .map(str::to_string)
        .collect::<HashSet<_>>();
    let from = tail.first().map(|event| event.position);
    let mut bounded = events
        .into_iter()
        .filter(|event| {
            matches!(event.event_type.as_str(), "turn_started" | "user_message")
                && task_event_turn_id(event).is_some_and(|turn_id| kept_turns.contains(turn_id))
        })
        .collect::<Vec<_>>();
    bounded.extend(tail);
    let range = extent.map(|extent| TaskEventsRange {
        from,
        to: extent.to,
    });
    (bounded, range, from)
}

fn min_position(left: TaskEventPosition, right: TaskEventPosition) -> TaskEventPosition {
    if (right.anchor_ms, right.index) < (left.anchor_ms, left.index) {
        right
    } else {
        left
    }
}

fn max_position(left: TaskEventPosition, right: TaskEventPosition) -> TaskEventPosition {
    if (right.anchor_ms, right.index) > (left.anchor_ms, left.index) {
        right
    } else {
        left
    }
}

fn store_error(error: TaskStoreError) -> ApiError {
    ApiError::Internal(error.to_string())
}

fn store_join_error(error: tokio::task::JoinError) -> ApiError {
    ApiError::Internal(format!("task store worker failed: {error}"))
}

#[cfg(test)]
mod inline_tests {
    use crate::app::tasks::events::task_event_record;
    use serde_json::json;

    use super::*;

    fn positioned_event(turn_id: &str, event_type: &str, anchor_ms: u64) -> TaskEventRecord {
        task_event_record(
            "thread-1",
            &format!("{turn_id}:{event_type}:{anchor_ms}"),
            event_type,
            event_type,
            Some(json!({ "turnId": turn_id })),
            anchor_ms,
        )
    }

    #[test]
    fn a_current_page_owns_its_first_event_onward_and_an_older_page_owns_its_span() {
        let history = vec![
            positioned_event("turn-1", "turn_started", 10),
            positioned_event("turn-1", "command_execution", 20),
            positioned_event("turn-2", "turn_started", 30),
        ];

        let current = history_extent(&history, false);
        let older = history_extent(&history, true);

        assert_eq!(current.from, Some(TaskEventPosition::at(10)));
        assert_eq!(current.to, None);
        assert_eq!(older.from, Some(TaskEventPosition::at(10)));
        assert_eq!(older.to, Some(TaskEventPosition::at(30)));
        assert_eq!(
            history_extent(&[], false),
            TaskEventsRange {
                from: None,
                to: None
            }
        );
    }

    #[test]
    fn events_within_the_limit_pass_through_with_their_extent() {
        let events = vec![
            positioned_event("turn-1", "turn_started", 10),
            positioned_event("turn-1", "command_execution", 20),
        ];
        let extent = Some(history_extent(&events, false));

        let (bounded, range, cut_at) = bound_detail_events(events.clone(), extent);

        assert_eq!(bounded, events);
        assert_eq!(range, extent);
        assert_eq!(cut_at, None);
    }

    #[test]
    fn events_over_the_limit_keep_the_newest_and_the_boundaries_of_their_turns() {
        let mut events = vec![
            positioned_event("turn-1", "turn_started", 1),
            positioned_event("turn-1", "user_message", 2),
            positioned_event("turn-1", "command_execution", 3),
            positioned_event("turn-2", "turn_started", 10),
            positioned_event("turn-2", "user_message", 11),
        ];
        for offset in 0..TASK_DETAIL_EVENT_LIMIT as u64 + 5 {
            events.push(positioned_event(
                "turn-2",
                "command_execution",
                100 + offset,
            ));
        }
        let extent = Some(history_extent(&events, false));

        let (bounded, range, cut_at) = bound_detail_events(events.clone(), extent);

        let first_kept = &events[events.len() - TASK_DETAIL_EVENT_LIMIT];
        assert_eq!(cut_at, Some(first_kept.position));
        assert_eq!(bounded.len(), TASK_DETAIL_EVENT_LIMIT + 2);
        assert_eq!(bounded[0].event_type, "turn_started");
        assert_eq!(bounded[1].event_type, "user_message");
        assert!(
            bounded[..2]
                .iter()
                .all(|event| task_event_turn_id(event) == Some("turn-2"))
        );
        assert_eq!(bounded[2], *first_kept);
        assert_eq!(bounded.last(), events.last());
        assert!(
            bounded
                .iter()
                .all(|event| task_event_turn_id(event) != Some("turn-1")),
            "a turn with no kept events contributes no boundary"
        );
        assert_eq!(
            range,
            Some(TaskEventsRange {
                from: Some(first_kept.position),
                to: None
            })
        );
    }

    #[test]
    fn a_bounded_answer_without_history_declares_no_extent() {
        let events = (0..TASK_DETAIL_EVENT_LIMIT as u64 + 1)
            .map(|offset| positioned_event("turn-1", "command_execution", offset))
            .collect::<Vec<_>>();

        let (bounded, range, cut_at) = bound_detail_events(events, None);

        assert_eq!(bounded.len(), TASK_DETAIL_EVENT_LIMIT);
        assert_eq!(range, None);
        assert!(cut_at.is_some());
    }

    #[test]
    fn a_detail_cursor_round_trips_and_wraps_an_app_server_cursor() {
        let within = TaskDetailCursor {
            turns: None,
            before: Some(TaskEventPosition::at(7)),
            ..TaskDetailCursor::default()
        };
        let older = TaskDetailCursor {
            turns: Some("older-1".to_string()),
            before: None,
            ..TaskDetailCursor::default()
        };
        let app_server = r#"{"turnId":"turn-1","includeAnchor":false}"#;

        assert_eq!(TaskDetailCursor::decode(&within.encode()), within);
        assert_eq!(TaskDetailCursor::decode(&older.encode()), older);
        assert_eq!(
            TaskDetailCursor::decode(app_server),
            TaskDetailCursor {
                turns: Some(app_server.to_string()),
                before: None,
                ..TaskDetailCursor::default()
            }
        );
    }

    #[test]
    fn a_page_is_walked_back_within_the_session_before_moving_to_older_turns() {
        let mut events = vec![
            positioned_event("turn-1", "turn_started", 1),
            positioned_event("turn-1", "user_message", 2),
        ];
        for anchor_ms in 3..=450 {
            events.push(positioned_event("turn-1", "command_execution", anchor_ms));
        }
        let extent = Some(history_extent(&events, false));
        let older = Some(TaskDetailCursor {
            turns: Some("older-1".to_string()),
            ..TaskDetailCursor::default()
        });
        let at = TaskEventPosition::at;
        let limit = TASK_DETAIL_EVENT_LIMIT as u64;

        let mut cursor = TaskDetailCursor::default();
        let mut pages = Vec::new();
        let final_cursor = loop {
            let (page, range, next) =
                window_detail_events(events.clone(), extent, &cursor, older.clone());
            pages.push((page, range));
            let next = TaskDetailCursor::decode(&next.expect("a cursor always follows"));
            if next.before.is_none() {
                break next;
            }
            cursor = next;
        };

        let expected_pages = (events.len() - 1) / TASK_DETAIL_EVENT_LIMIT + 1;
        assert_eq!(pages.len(), expected_pages);
        for (index, (page, range)) in pages[..pages.len() - 1].iter().enumerate() {
            let newest = 450 - index as u64 * limit;
            let oldest = newest + 1 - limit;
            assert_eq!(page.len(), TASK_DETAIL_EVENT_LIMIT + 2);
            assert_eq!(
                *range,
                Some(TaskEventsRange {
                    from: Some(at(oldest)),
                    to: (index > 0).then_some(at(newest)),
                })
            );
        }
        let remainder = 450 - (expected_pages as u64 - 1) * limit;
        let (last_page, last_range) = pages.last().expect("pages");
        assert_eq!(last_page.len(), remainder as usize);
        assert_eq!(
            *last_range,
            Some(TaskEventsRange {
                from: Some(at(1)),
                to: Some(at(remainder))
            })
        );
        assert_eq!(
            final_cursor,
            TaskDetailCursor {
                turns: Some("older-1".to_string()),
                before: None,
                ..TaskDetailCursor::default()
            }
        );
        let covered = pages
            .into_iter()
            .flat_map(|(page, _)| page.into_iter().map(|event| event.id))
            .collect::<HashSet<_>>();
        assert_eq!(covered.len(), events.len());
    }

    pub(super) fn initialize_repository(path: &std::path::Path) {
        std::fs::create_dir(path).unwrap();
        for args in [
            &["init"][..],
            &["config", "user.email", "test@example.com"],
            &["config", "user.name", "Caffold Test"],
        ] {
            git(path, args);
        }
        std::fs::write(path.join("README.md"), "initial\n").unwrap();
        git(path, &["add", "README.md"]);
        git(path, &["commit", "-m", "Initial"]);
    }

    fn git(path: &std::path::Path, args: &[&str]) {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[cfg(test)]
mod request_tests {
    use super::inline_tests;
    use crate::agent::TurnPage;
    use crate::agent::antigravity::AntigravityClient;
    use crate::agent::codex::{CodexConnectionObserver, CodexThread, MockCodexResponse, TurnsPage};
    use crate::agent::driver::REVIEWED_PERMISSION_MODE;
    use crate::agent::grok::GrokTurnOptions;
    use crate::app::tasks::sessions::{SessionTurnPage, ViewerLease};
    use crate::app::tasks::worktrees::inspect_ready_worktree;
    use crate::task_store::RunBy;
    use std::path::Path;
    use std::time::Duration;

    use futures_util::StreamExt;
    use serde_json::{Value, json};
    use tokio::sync::broadcast;

    use super::super::{
        TaskRuntime, TaskState,
        events::*,
        projection::*,
        routes::{
            test_store_get, test_store_update_composer_settings, test_task_detail,
            test_task_stream, test_wait_for_task_list_refresh,
        },
        test_support::*,
    };
    use super::*;
    use crate::{
        agent::{
            self, ApprovalDecision, ApprovalDetail, ApprovalOutcome, ApprovalRequest, SessionEvent,
            SessionEventKind, ThreadStatus, TurnStatus, codex,
            codex::{CodexNotification, CodexRuntimeEvent, CodexThreadClient},
        },
        app::error::ApiError,
        app::tasks::generated_images::GeneratedImageError,
        app::tasks::sessions::{SessionLifecycle, TaskSessions},
        fs::RootedFs,
        task_store::TaskStore,
    };

    #[tokio::test]
    async fn snapshot_assembly_broadcasts_the_broken_worktree_diagnosis() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        inline_tests::initialize_repository(&source);
        let thread_id = "thread-broken-snapshot";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, &source).await;
        state
            .lifecycle
            .isolate_current_task(
                source.clone(),
                thread_id.to_string(),
                "Broken snapshot".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap();
        let worktree = state
            .task_store
            .worktree_for_task(thread_id)
            .unwrap()
            .unwrap();
        let checkout = inspect_ready_worktree(&worktree).unwrap();
        std::fs::remove_dir_all(&checkout.git_dir).unwrap();

        let thread: CodexThread =
            serde_json::from_value(resumed_task(thread_id, &source)["thread"].clone()).unwrap();
        state
            .task_sessions
            .register_created_thread(
                &client.driver(),
                1,
                Conversation::from(&thread),
                None,
                Default::default(),
            )
            .await;
        let snapshot = state.task_sessions.snapshot(thread_id).await.unwrap();

        let mut updates = state.task_sync.subscribe_updates();
        state
            .detail
            .broadcast_snapshot(thread_id, snapshot, "app-server-notification")
            .await;
        let TaskDetailPublication::Sync(update) = updates
            .try_recv()
            .expect("assembly failure must be published")
        else {
            panic!("an assembly failure reaches viewers as a whole Task Detail");
        };
        assert_eq!(update.task_id, thread_id);
        let diagnosis = update.error.unwrap();
        assert_eq!(diagnosis.code, "managed_worktree_not_repository");
        assert_eq!(diagnosis.allowed_actions, Some(vec!["deleteTask"]));
        assert_eq!(
            diagnosis.worktree_id.as_deref(),
            Some(worktree.worktree_id.as_str())
        );
        assert!(update.detail.task.is_none());

        // Losing the connection must not replace the actionable diagnosis.
        state.task_runtime.lost(1, "reset".into()).await;
        let publication = tokio::time::timeout(Duration::from_secs(1), updates.recv())
            .await
            .unwrap()
            .unwrap();
        let TaskDetailPublication::Sync(update) = publication else {
            panic!("expected a worktree diagnosis");
        };
        assert_eq!(update.error.unwrap().code, diagnosis.code);
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn event_notification_does_not_broadcast_its_own_full_detail_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-event-only-detail";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task(thread_id, root.path()),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .expect("viewer");
        let initial_revision = state
            .task_sessions
            .snapshot(thread_id)
            .await
            .expect("initial snapshot")
            .revision;
        let mut task_events = state.task_events.subscribe();
        let mut detail_syncs = state.task_sync.subscribe_updates();
        state.task_runtime.spawn_test_bridge(client.clone(), 1);

        client.mock_publish_event(CodexRuntimeEvent::Notification(
            CodexNotification::ItemStarted {
                thread_id: thread_id.to_string(),
                turn_id: "turn-1".to_string(),
                item: json!({
                    "id": "reasoning-1",
                    "type": "reasoning",
                    "summary": ["Read the current behavior."],
                    "content": []
                }),
                started_at_ms: 10,
            },
        ));
        client.mock_publish_event(CodexRuntimeEvent::Notification(
            CodexNotification::ThreadStatusChanged {
                thread_id: thread_id.to_string(),
                status: codex::ThreadStatus::SystemError,
            },
        ));

        let event = tokio::time::timeout(Duration::from_secs(1), task_events.recv())
            .await
            .expect("item notification publishes a Task event")
            .expect("Task event channel remains open")
            .event;
        assert_eq!(event.task_id, thread_id);
        assert_eq!(event.event_type, "reasoning");

        let publication = tokio::time::timeout(Duration::from_secs(1), detail_syncs.recv())
            .await
            .expect("canonical status change publishes the Task state")
            .expect("detail sync channel remains open");
        let TaskDetailPublication::State(state) = publication else {
            panic!("a status change carries the Task state alone, not the conversation");
        };
        let wire = serde_json::to_value(DetailLiveEvent::State(state.clone())).unwrap();
        assert_eq!(wire["type"], "task-state");
        assert!(
            wire["payload"].get("events").is_none(),
            "the Task state carries no conversation"
        );
        assert_eq!(state.task_id, thread_id);
        assert_eq!(state.revision, initial_revision + 2);
        assert_eq!(
            state.task.expect("canonical Task").thread_status,
            ThreadStatus::SystemError
        );
    }

    #[tokio::test]
    async fn cached_task_detail_restores_managed_task_composer_settings() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-cached-model-settings";
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state.task_events.publish_local(task_event_record(
            thread_id,
            "retained-before-session",
            "assistant_message",
            "Retained before the session is readable",
            None,
            1,
        ));
        test_store_update_composer_settings(
            &state,
            thread_id,
            Some("gpt-5.6-sol"),
            Some("xhigh"),
            "priority",
            None,
        )
        .await
        .unwrap();

        let (detail, _) = state.detail.cached(thread_id).await.unwrap();

        assert_eq!(detail.revision, 0);
        assert_eq!(
            detail.event_revision, 0,
            "a loading response cannot cover retained events it does not include"
        );
        assert!(detail.history_loading);
        assert!(detail.events_range.is_none());
        assert_eq!(detail.model.as_deref(), Some("gpt-5.6-sol"));
        assert_eq!(detail.reasoning_effort.as_deref(), Some("xhigh"));
        assert_eq!(detail.speed, "priority");
        assert_eq!(detail.permission_mode, None);
        assert_eq!(detail.context, None);
    }

    #[tokio::test]
    async fn canonical_resume_refreshes_cached_model_settings() {
        for effort in [Some("medium"), None] {
            let root = tempfile::tempdir().unwrap();
            let thread_id = "thread-canonical-model-settings";
            let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "cwd": root.path().display().to_string(),
                    "thread": {
                        "id": thread_id,
                        "preview": "Canonical model settings",
                        "status": { "type": "idle" },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 2.0,
                        "turns": []
                    },
                    "model": "gpt-5.6-luna",
                    "reasoningEffort": effort,
                    "serviceTier": null,
                    "initialTurnsPage": {
                        "data": [],
                        "nextCursor": null,
                        "backwardsCursor": null
                    }
                }),
            )]);
            let state =
                task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone())
                    .await;
            manage_test_thread(&state, thread_id, root.path()).await;
            test_store_update_composer_settings(
                &state,
                thread_id,
                Some("gpt-5.6-sol"),
                Some("xhigh"),
                "priority",
                None,
            )
            .await
            .unwrap();

            let snapshot = state
                .task_sessions
                .ensure_subscribed(&client.driver(), 1, thread_id)
                .await
                .unwrap();
            let detail = state
                .detail
                .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
                .await
                .unwrap();

            assert_eq!(detail.model.as_deref(), Some("gpt-5.6-luna"));
            assert_eq!(detail.reasoning_effort.as_deref(), effort);
            assert_eq!(detail.speed, NORMAL_SPEED);
            let stored = test_store_get(&state, thread_id).await.unwrap().unwrap();
            assert_eq!(stored.model.as_deref(), Some("gpt-5.6-sol"));
            assert_eq!(stored.reasoning_effort.as_deref(), Some("xhigh"));
            assert_eq!(stored.speed, "priority");
        }
    }

    #[tokio::test]
    async fn the_detail_carries_the_context_the_session_last_heard() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-context-usage";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": root.path().display().to_string(),
                "thread": {
                    "id": thread_id,
                    "preview": "Context usage",
                    "status": { "type": "idle" },
                    "cwd": root.path().display().to_string(),
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": []
                },
                "initialTurnsPage": {
                    "data": [],
                    "nextCursor": null,
                    "backwardsCursor": null
                }
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let snapshot = state
            .task_sessions
            .ensure_subscribed(&client.driver(), 1, thread_id)
            .await
            .unwrap();
        let unheard = state
            .detail
            .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
            .await
            .unwrap();
        assert_eq!(unheard.context, None);

        let context = ContextUsage {
            used_tokens: 32_147,
            window_tokens: 200_000,
        };
        state
            .task_sessions
            .apply_session_event_with_outcome(
                1,
                &SessionEvent {
                    thread_id: thread_id.to_string(),
                    kind: SessionEventKind::ContextReported { context },
                },
            )
            .await;
        let snapshot = state.task_sessions.snapshot(thread_id).await.unwrap();
        let heard = state
            .detail
            .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
            .await
            .unwrap();
        assert_eq!(heard.context, Some(context));
    }

    #[tokio::test]
    async fn the_detail_carries_the_commands_the_session_last_heard() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-commands";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": root.path().display().to_string(),
                "thread": {
                    "id": thread_id,
                    "preview": "Commands",
                    "status": { "type": "idle" },
                    "cwd": root.path().display().to_string(),
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": []
                },
                "initialTurnsPage": { "data": [], "nextCursor": null, "backwardsCursor": null }
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let snapshot = state
            .task_sessions
            .ensure_subscribed(&client.driver(), 1, thread_id)
            .await
            .unwrap();
        let unheard = state
            .detail
            .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
            .await
            .unwrap();
        assert!(unheard.commands.is_empty());

        let commands = vec![AgentCommand {
            name: "compact".to_string(),
            description: "Free up context".to_string(),
            argument_hint: Some("<optional instructions>".to_string()),
        }];
        state
            .task_sessions
            .apply_session_event_with_outcome(
                1,
                &SessionEvent {
                    thread_id: thread_id.to_string(),
                    kind: SessionEventKind::CommandsReported {
                        commands: commands.clone(),
                    },
                },
            )
            .await;
        let snapshot = state.task_sessions.snapshot(thread_id).await.unwrap();
        let heard = state
            .detail
            .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
            .await
            .unwrap();
        assert_eq!(heard.commands, commands);
        assert_eq!(
            serde_json::to_value(&heard).unwrap()["commands"],
            json!([{
                "name": "compact",
                "description": "Free up context",
                "argumentHint": "<optional instructions>",
            }])
        );
    }

    #[tokio::test]
    async fn canonical_resume_without_model_settings_preserves_the_cached_selection() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-canonical-speed-only";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": root.path().display().to_string(),
                "thread": {
                    "id": thread_id,
                    "preview": "Canonical speed only",
                    "status": { "type": "idle" },
                    "cwd": root.path().display().to_string(),
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": []
                },
                "serviceTier": null,
                "initialTurnsPage": {
                    "data": [],
                    "nextCursor": null,
                    "backwardsCursor": null
                }
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        test_store_update_composer_settings(
            &state,
            thread_id,
            Some("gpt-5.6-sol"),
            Some("xhigh"),
            "priority",
            None,
        )
        .await
        .unwrap();

        let detail = state
            .detail
            .read(
                &TaskAgent::Codex(CodexConnection {
                    client: client.clone(),
                    generation: 1,
                }),
                thread_id,
                None,
            )
            .await
            .unwrap();

        let requests = client.mock_requests().await;
        assert_eq!(requests[0].1["serviceTier"], "priority");
        assert_eq!(detail.model.as_deref(), Some("gpt-5.6-sol"));
        assert_eq!(detail.reasoning_effort.as_deref(), Some("xhigh"));
        assert_eq!(detail.speed, NORMAL_SPEED);
        let stored = test_store_get(&state, thread_id).await.unwrap().unwrap();
        assert_eq!(stored.model.as_deref(), Some("gpt-5.6-sol"));
        assert_eq!(stored.reasoning_effort.as_deref(), Some("xhigh"));
        assert_eq!(stored.speed, "priority");
    }

    /// The agent answers with a mode of its own whether or not anyone chose it,
    /// so a Task that last ran under Caffold's reviewed mode has to be taken
    /// back to it before the conversation opens.
    #[tokio::test]
    async fn canonical_resume_keeps_the_reviewed_mode_the_task_last_ran_under() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-canonical-reviewed-mode";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": root.path().display().to_string(),
                "thread": {
                    "id": thread_id,
                    "preview": "Canonical reviewed mode",
                    "status": { "type": "idle" },
                    "cwd": root.path().display().to_string(),
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": []
                },
                "approvalsReviewer": "auto_review",
                "initialTurnsPage": {
                    "data": [],
                    "nextCursor": null,
                    "backwardsCursor": null
                }
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        test_store_update_composer_settings(
            &state,
            thread_id,
            None,
            None,
            NORMAL_SPEED,
            Some(REVIEWED_PERMISSION_MODE),
        )
        .await
        .unwrap();

        let detail = state
            .detail
            .read(
                &TaskAgent::Codex(CodexConnection {
                    client: client.clone(),
                    generation: 1,
                }),
                thread_id,
                None,
            )
            .await
            .unwrap();

        assert_eq!(
            detail.permission_mode.as_deref(),
            Some(REVIEWED_PERMISSION_MODE)
        );
    }

    #[tokio::test]
    async fn canonical_turn_history_projects_missed_completion_without_persisting_get_observations()
    {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-missed-completion";
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let thread: CodexThread = serde_json::from_value(json!({
            "id": thread_id,
            "preview": "Recovered completion",
            "status": { "type": "idle" },
            "cwd": root.path().display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 2.0,
            "recencyAt": 2.5,
            "turns": []
        }))
        .unwrap();
        let turns_page: TurnsPage = serde_json::from_value(json!({
            "data": [
                {
                    "id": "turn-newest",
                    "items": [],
                    "status": "completed",
                    "completedAt": 5.0
                },
                {
                    "id": "turn-older",
                    "items": [],
                    "status": "completed",
                    "completedAt": 4.0
                }
            ],
            "nextCursor": null,
            "backwardsCursor": null
        }))
        .unwrap();
        let mut snapshot = SessionSnapshot {
            lifecycle: SessionLifecycle::Subscribed,
            conversation: Some(Conversation::from(&thread)),
            turns_page: Some(SessionTurnPage::from(&TurnPage::from(&turns_page))),
            active_turn_id: None,
            active_turn_cwd: None,
            viewer_leases: 0,
            runtime_lease: false,
            generation: 1,
            revision: 1,
            history_base_revision: Some(0),
            last_sync_ms: Some(5_000),
            last_error: None,
            permission_mode: None,
            model: None,
            reasoning_effort: None,
            speed: NORMAL_SPEED.to_string(),
            context: None,
            commands: Vec::new(),
        };

        state.task_events.accept_history_page(
            snapshot.conversation.as_ref().unwrap(),
            &TurnPage::from(&turns_page),
            0,
            None,
        );
        let background = state
            .detail
            .assemble_snapshot(snapshot.clone(), None, TaskDetailCursor::default())
            .await
            .unwrap();
        let task = background.task.unwrap();
        assert_eq!(task.last_completed_ms, Some(5_000));
        assert!(task.unseen);
        let stored = test_store_get(&state, thread_id).await.unwrap().unwrap();
        assert_eq!(stored.last_completed_at_ms, None);
        assert_eq!(stored.last_seen_activity_ms, None);

        snapshot.viewer_leases = 1;
        let viewed = state
            .detail
            .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
            .await
            .unwrap();
        assert!(viewed.task.unwrap().unseen);
        let stored = test_store_get(&state, thread_id).await.unwrap().unwrap();
        assert_eq!(stored.last_completed_at_ms, None);
        assert_eq!(stored.last_seen_activity_ms, None);
    }

    #[tokio::test]
    async fn detail_history_repositions_a_late_live_projection_without_losing_its_payload() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-history-position";
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let thread: CodexThread = serde_json::from_value(json!({
            "id": thread_id,
            "preview": "History position",
            "status": { "type": "idle" },
            "cwd": root.path().display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 3.0,
            "turns": []
        }))
        .unwrap();
        let turns_page: TurnsPage = serde_json::from_value(json!({
            "data": [{
                "id": "turn-1",
                "status": "completed",
                "startedAt": 1.0,
                "completedAt": 3.0,
                "items": [
                    {
                        "type": "userMessage",
                        "id": "provider-user-1",
                        "clientId": "message-1",
                        "content": [{ "type": "input_text", "text": "Test the ordering" }]
                    },
                    {
                        "type": "agentMessage",
                        "id": "answer-1",
                        "phase": "final",
                        "text": "The answer"
                    }
                ]
            }],
            "nextCursor": null,
            "backwardsCursor": null
        }))
        .unwrap();
        let snapshot = SessionSnapshot {
            lifecycle: SessionLifecycle::Subscribed,
            conversation: Some(Conversation::from(&thread)),
            turns_page: Some(SessionTurnPage::from(&TurnPage::from(&turns_page))),
            active_turn_id: None,
            active_turn_cwd: None,
            viewer_leases: 1,
            runtime_lease: false,
            generation: 1,
            revision: 1,
            history_base_revision: Some(0),
            last_sync_ms: Some(3_000),
            last_error: None,
            permission_mode: None,
            model: None,
            reasoning_effort: None,
            speed: NORMAL_SPEED.to_string(),
            context: None,
            commands: Vec::new(),
        };

        let mut late_live_prompt = task_event_record(
            thread_id,
            "turn-1:message-1",
            "user_message",
            "User prompt accepted",
            Some(json!({
                "taskId": thread_id,
                "turnId": "turn-1",
                "itemId": "message-1",
                "text": "Test the ordering",
                "liveDelivery": "accepted"
            })),
            2_500,
        );
        late_live_prompt.position.index = 0;
        let live_publication = state
            .task_events
            .publish_accepted_submission(late_live_prompt, None);

        state.task_events.accept_history_page(
            snapshot.conversation.as_ref().unwrap(),
            &TurnPage::from(&turns_page),
            0,
            None,
        );
        let detail = state
            .detail
            .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
            .await
            .unwrap();
        assert!(
            detail.event_revision > live_publication.revision,
            "the Detail watermark must cover every live event it includes"
        );
        let messages = detail
            .events
            .iter()
            .filter(|event| {
                matches!(
                    event.event_type.as_str(),
                    "user_message" | "assistant_message"
                )
            })
            .collect::<Vec<_>>();

        assert_eq!(
            messages
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            vec!["user_message", "assistant_message"]
        );
        assert_eq!(messages[0].position.anchor_ms, 1_000);
        assert_eq!(messages[0].position.index, 1);
        assert!(
            serde_json::to_value(messages[0])
                .expect("serialize reconciled prompt")
                .get("updatedMs")
                .is_none()
        );
        assert_eq!(
            messages[0].payload.as_ref().unwrap()["liveDelivery"],
            "accepted"
        );
    }

    #[tokio::test]
    async fn preview_count_follows_membership_in_state_and_on_reopen() {
        let root = tempfile::tempdir().unwrap();
        let task = "preview-count";
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        manage_test_thread(&state, task, root.path()).await;
        let thread: CodexThread =
            serde_json::from_value(task_thread_list(task, root.path())["data"][0].clone()).unwrap();
        state
            .task_sessions
            .observe_thread_metadata(Conversation::from(&thread))
            .await;
        let (before, _) = state.detail.cached(task).await.unwrap();
        assert_eq!(before.preview_count, 0);

        let mut updates = state.task_sync.subscribe_updates();
        let runtime = &state.task_runtime;
        let created = runtime
            .execute_mcp_tool(task, "create_preview", json!({"title": "Calendar"}))
            .await
            .unwrap();
        let row: Value = serde_json::from_str(&created).unwrap();
        let added = tokio::time::timeout(Duration::from_secs(2), updates.recv())
            .await
            .unwrap()
            .unwrap();
        let TaskDetailPublication::State(added) = added else {
            panic!("creating a preview should publish state alone");
        };
        assert!(added.revision > before.revision);
        let wire = json!(DetailLiveEvent::State(added.clone()));
        assert_eq!(wire["payload"]["previewCount"], 1);
        assert!(wire["payload"].get("events").is_none());

        let (reopened, _) = state.detail.cached(task).await.unwrap();
        assert_eq!(json!(without_conversation(&reopened))["previewCount"], 1);
        assert_eq!(reopened.preview_count, 1);
        let id = &row["previewId"];
        runtime
            .execute_mcp_tool(task, "list_previews", json!({}))
            .await
            .unwrap();
        runtime
            .execute_mcp_tool(
                task,
                "update_preview",
                json!({"previewId":id, "title":"Week"}),
            )
            .await
            .unwrap();
        assert!(
            runtime
                .execute_mcp_tool(task, "delete_preview", json!({"previewId":"missing"}))
                .await
                .is_err()
        );

        runtime
            .execute_mcp_tool(task, "delete_preview", json!({"previewId":id}))
            .await
            .unwrap();
        let removed = tokio::time::timeout(Duration::from_secs(2), updates.recv())
            .await
            .unwrap()
            .unwrap();
        let TaskDetailPublication::State(removed) = removed else {
            panic!("deleting a preview should publish state alone");
        };
        assert_eq!(removed.revision, added.revision + 1);
        assert_eq!(removed.preview_count, 0);
    }

    #[tokio::test]
    async fn first_browser_setup_reaches_task_state_and_the_next_opening() {
        use crate::app::browser_use::BrowserUse;

        let root = tempfile::tempdir().unwrap();
        let task = "browser-setup";
        let mut state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        manage_test_thread(&state, task, root.path()).await;
        let thread: CodexThread =
            serde_json::from_value(task_thread_list(task, root.path())["data"][0].clone()).unwrap();
        state
            .task_sessions
            .observe_thread_metadata(Conversation::from(&thread))
            .await;
        let detail = &mut state.detail;
        detail.runtime.browser = Some(BrowserUse::new(root.path()).unwrap());
        let (before, _) = detail.cached(task).await.unwrap();
        assert!(!before.browser_prepared);

        let mut signals = detail.runtime.subscribe();
        detail
            .runtime
            .execute_mcp_tool(task, "get_browser_setup", json!({}))
            .await
            .unwrap();
        let TaskRuntimeSignal::TaskStateChanged {
            thread_id,
            snapshot,
        } = signals.try_recv().unwrap()
        else {
            panic!("browser setup publishes Task state");
        };
        assert_eq!(thread_id, task);
        assert!(snapshot.revision > before.revision);
        let ready = detail
            .assemble_snapshot(*snapshot, None, TaskDetailCursor::default())
            .await
            .unwrap();
        assert_eq!(json!(TaskDetailState::of(ready))["browserPrepared"], true);

        detail
            .runtime
            .execute_mcp_tool(task, "get_browser_setup", json!({}))
            .await
            .unwrap();
        assert!(matches!(
            signals.try_recv(),
            Err(broadcast::error::TryRecvError::Empty)
        ));

        detail.runtime.browser = Some(BrowserUse::new(root.path()).unwrap());
        let (reopened, _) = detail.cached(task).await.unwrap();
        assert!(reopened.browser_prepared);
        assert!(without_conversation(&reopened).browser_prepared);
        assert!(!detail.browser_prepared("other-task"));
    }

    #[tokio::test]
    async fn canonical_snapshot_without_membership_is_rejected() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let thread: CodexThread = serde_json::from_value(
            task_thread_list("thread-unmanaged", root.path())["data"][0].clone(),
        )
        .expect("canonical thread");
        state
            .task_sessions
            .observe_thread_metadata(Conversation::from(&thread))
            .await;
        let snapshot = state
            .task_sessions
            .snapshot("thread-unmanaged")
            .await
            .expect("canonical snapshot");

        let error = state
            .detail
            .assemble_snapshot(snapshot, None, TaskDetailCursor::default())
            .await
            .expect_err("unmanaged canonical detail must not be exposed");

        assert!(matches!(
            error,
            ApiError::NotFound {
                code: "task_not_found",
                ..
            }
        ));
    }

    #[tokio::test(start_paused = true)]
    async fn task_detail_returns_cached_metadata_before_slow_resume_finishes() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-slow-detail-bootstrap";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::delayed_ok(
                "thread/resume",
                resumed_task(thread_id, root.path()),
                Duration::from_millis(250),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        cache_and_manage_test_thread(&state, thread_id, root.path()).await;

        let response = tokio::time::timeout(
            Duration::from_millis(50),
            test_task_detail(state, thread_id.to_string(), None),
        )
        .await
        .expect("task detail must not await a slow thread/resume")
        .expect("cached task detail remains available");

        assert_eq!(response.0.task_id, thread_id);
        assert_eq!(response.0.sync_state, TaskSyncState::Ready);
        assert_eq!(response.0.task.as_ref().unwrap().task_id, thread_id);
        assert!(response.0.history_loading);
        assert!(response.0.events_range.is_none());
        wait_for_mock_method(&client, "thread/resume").await;
    }

    #[tokio::test(start_paused = true)]
    async fn blank_history_cursor_returns_cached_task_detail_without_app_server_wait() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-blank-history-cursor";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::delayed_ok(
                "thread/resume",
                resumed_task(thread_id, root.path()),
                Duration::from_millis(250),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        cache_and_manage_test_thread(&state, thread_id, root.path()).await;

        let response = tokio::time::timeout(
            Duration::from_millis(50),
            test_task_detail(state, thread_id.to_string(), Some(String::new())),
        )
        .await
        .expect("a blank cursor must not wait for app-server pagination")
        .expect("cached task detail remains available");

        assert_eq!(response.0.task_id, thread_id);
        assert_eq!(response.0.sync_state, TaskSyncState::Ready);
        assert_eq!(response.0.task.as_ref().unwrap().task_id, thread_id);
        assert!(response.0.history_loading);
        assert!(response.0.events_range.is_none());
        wait_for_mock_method(&client, "thread/resume").await;
    }

    #[tokio::test(start_paused = true)]
    async fn history_timeout_does_not_replace_cached_task_detail() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-history-timeout-cache";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "cwd": root.path().display().to_string(),
                    "thread": {
                        "id": thread_id,
                        "preview": "Cached task detail regression",
                        "status": { "type": "idle" },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 2.0,
                        "turns": []
                    },
                    "initialTurnsPage": {
                        "data": [],
                        "nextCursor": "older-1",
                        "backwardsCursor": "latest-anchor"
                    }
                }),
            ),
            MockCodexResponse::error(
                "thread/turns/list",
                CodexThreadError::RequestTimeout {
                    method: "thread/turns/list",
                    request_id: 31,
                    timeout_ms: 120_000,
                },
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .update_display_name(thread_id, "Cached task detail regression")
            .unwrap();
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .expect("initial task subscription succeeds");

        let error = test_task_detail(
            state.clone(),
            thread_id.to_string(),
            Some("older-1".to_string()),
        )
        .await
        .expect_err("older history request should expose its timeout");
        assert!(matches!(
            error,
            ApiError::Timeout {
                code: "agent_timeout",
                ..
            }
        ));

        let response = tokio::time::timeout(
            Duration::from_millis(50),
            test_task_detail(state, thread_id.to_string(), None),
        )
        .await
        .expect("cached task detail must not wait after a history timeout")
        .expect("cached task detail remains available");

        assert_eq!(response.0.task.as_ref().unwrap().task_id, thread_id);
        assert_eq!(
            response.0.task.as_ref().unwrap().title,
            "Cached task detail regression"
        );
        assert_eq!(
            TaskDetailCursor::decode(response.0.events_page.next_cursor.as_deref().unwrap()),
            TaskDetailCursor {
                turns: Some("older-1".to_string()),
                before: None,
                ..TaskDetailCursor::default()
            }
        );
        assert!(!response.0.history_loading);
        assert_eq!(
            response.0.events_range,
            Some(TaskEventsRange {
                from: None,
                to: None
            }),
            "a current page with no history yet owns the whole projection"
        );
    }

    fn long_turn(turn_id: &str, items: usize) -> serde_json::Value {
        let mut turn_items = vec![json!({
            "id": format!("{turn_id}-prompt"),
            "type": "userMessage",
            "content": [{ "type": "text", "text": "Run the long turn" }]
        })];
        turn_items.extend((1..items).map(|index| {
            json!({
                "id": format!("{turn_id}-step-{index}"),
                "type": "agentMessage",
                "text": format!("Step {index}"),
                "phase": "final"
            })
        }));
        json!({
            "id": turn_id,
            "items": turn_items,
            "itemsView": "full",
            "status": "completed",
            "startedAt": 1.0,
            "completedAt": 2.0
        })
    }

    async fn walk_history(state: &TaskState, thread_id: &str) -> Vec<TaskDetailResponse> {
        let mut pages = Vec::new();
        let mut cursor = None;
        loop {
            let response = test_task_detail(state.clone(), thread_id.to_string(), cursor)
                .await
                .expect("history page loads")
                .0;
            cursor = response.events_page.next_cursor.clone();
            pages.push(response);
            if cursor.is_none() || pages.len() > 10 {
                return pages;
            }
        }
    }

    #[tokio::test]
    async fn first_viewer_after_a_bot_prompt_can_page_through_the_claude_transcript() {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().display().to_string();
        let task = "claude-worker";
        let (state, runner) = task_state_with_agents(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        state.task_runtime.watch_claude();

        let row = |id: &str, index: usize| {
            json!({
                "type": "user", "uuid": id, "promptSource": "sdk",
                "timestamp": format!("2026-08-20T10:00:{index:02}.000Z"),
                "message": {"role": "user", "content": id}
            })
            .to_string()
        };
        let mut ids = (0..TASK_DETAIL_TURNS_PAGE_SIZE)
            .map(|index| format!("prior-{index}"))
            .collect::<Vec<_>>();
        let mut transcript = ids
            .iter()
            .enumerate()
            .map(|(i, id)| row(id, i))
            .collect::<Vec<_>>();
        let claude = state.task_runtime.claude();
        claude.write_test_transcript(&cwd, task, &transcript.join("\n"));

        let latest = send_rename_request(
            &state,
            task,
            RunBy::Claude {
                cwd: cwd.clone(),
                config_dir: None,
            },
        )
        .await;
        transcript.push(row(&latest, ids.len()));
        ids.push(latest);
        claude.write_test_transcript(&cwd, task, &transcript.join("\n"));

        let mut events = state.task_events.subscribe();
        runner
            .say(
                task,
                json!({
                    "type": "result", "subtype": "success", "is_error": false,
                    "stop_reason": "end_turn", "session_id": task
                }),
            )
            .await;
        tokio::time::timeout(Duration::from_secs(5), async {
            while events.recv().await.unwrap().event.event_type != "turn_completed" {}
        })
        .await
        .unwrap();

        let mut stream = state.detail.stream(task).await.unwrap();
        let syncs = syncs_through_session_bootstrap(&mut stream).await;
        assert!(syncs[0].detail.history_loading);
        assert!(syncs[0].detail.events.is_empty());
        assert_eq!(syncs[1].reason, "stream-page");
        assert!(syncs[1].detail.history_loading);
        assert!(syncs[1].detail.events_range.is_none());
        assert!(syncs[1].detail.events_page.next_cursor.is_none());
        let page = &syncs.last().unwrap().detail;
        assert!(!page.history_loading);
        assert!(page.events_page.next_cursor.is_some());

        let pages = walk_history(&state, task).await;
        assert_eq!(pages.len(), 2);
        assert_eq!(event_ids(&pages[0]), event_ids(page));
        assert!(pages[1].events_page.next_cursor.is_none());
        let prompts = pages
            .iter()
            .rev()
            .flat_map(|page| &page.events)
            .filter(|event| event.event_type == "user_message")
            .filter_map(task_event_turn_id)
            .collect::<Vec<_>>();
        assert_eq!(prompts, ids);
    }

    #[tokio::test]
    async fn first_viewers_share_grok_history_while_the_bot_prompt_is_still_running() {
        let root = tempfile::tempdir().unwrap();
        let fs = RootedFs::new(root.path()).unwrap();
        let cwd = fs.root().display().to_string();
        let (state, leader, memory, _host) =
            task_state_with_grok(fs, CodexThreadClient::mock(vec![])).await;
        let task = state
            .task_runtime
            .grok()
            .start_conversation(&cwd, &GrokTurnOptions::default())
            .await
            .unwrap()
            .id;

        // The leader's log still ends at the previous turn.
        let stored = serde_json::from_str(include_str!(
            "../../agent/grok/fixtures/updates-result.json"
        ))
        .unwrap();
        memory.lock().unwrap().updates.insert(task.clone(), stored);
        let latest = send_rename_request(&state, &task, RunBy::Grok { cwd }).await;
        assert!(leader.requests("_x.ai/session/updates").is_empty());

        tokio::join!(
            state.detail.bootstrap(&task, 0, 0),
            state.detail.bootstrap(&task, 0, 0)
        );
        let page = state.detail.get(&task, None).await.unwrap();
        assert!(!page.history_loading);
        assert!(page.events_page.next_cursor.is_none());
        let turns = page
            .events
            .iter()
            .filter(|event| event.event_type == "turn_started")
            .filter_map(task_event_turn_id)
            .collect::<Vec<_>>();
        assert_eq!(turns.last(), Some(&latest.as_str()), "{turns:?}");
        assert_eq!(turns.len(), 6, "five recorded turns and the live one");
        assert_eq!(turns.iter().collect::<HashSet<_>>().len(), turns.len());
        assert_eq!(leader.requests("_x.ai/session/updates").len(), 1);
        assert_eq!(leader.requests("session/new").len(), 1);
        assert!(leader.requests("session/load").is_empty());
    }

    async fn send_rename_request(state: &TaskState, task: &str, run_by: RunBy) -> String {
        let worker = ManagedTask::new(task, run_by, None, None, None);
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_task(&worker)?;
                tables.insert_managed_task(&ManagedTask::new(
                    "pm",
                    RunBy::Codex,
                    None,
                    None,
                    None,
                ))?;
                tables.insert_bot("test-bot", "pm")
            })
            .unwrap();

        let sent = state
            .task_runtime
            .execute_mcp_tool(
                "pm",
                "send_task_prompt",
                json!({"taskId": task, "prompt": "Rename the Task."}),
            )
            .await
            .unwrap();
        let receipt: Value = serde_json::from_str(&sent).unwrap();
        receipt["turnId"].as_str().unwrap().to_owned()
    }

    #[tokio::test]
    async fn a_failed_first_history_read_can_retry_and_reuse_an_empty_page() {
        let root = tempfile::tempdir().unwrap();
        let task = "worker";
        let mut resume = resumed_task(task, root.path());
        resume["initialTurnsPage"] = json!(null);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resume),
            MockCodexResponse::ok(
                "turn/start",
                json!({
                    "turn": {"id": "live", "status": "inProgress", "items": []}
                }),
            ),
            MockCodexResponse::error(
                "thread/turns/list",
                CodexThreadError::Protocol("history unavailable".into()),
            ),
            MockCodexResponse::ok(
                "thread/turns/list",
                json!({
                    "data": [], "nextCursor": null, "backwardsCursor": null
                }),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        send_rename_request(&state, task, RunBy::Codex).await;

        let mut first = state.detail.stream(task).await.unwrap();
        assert!(next_sync(&mut first).await.detail.history_loading);
        assert_eq!(next_sync(&mut first).await.reason, "stream-page");
        let failure = next_sync(&mut first).await;
        assert_eq!(failure.reason, "canonical-source-error");
        assert!(failure.error.is_some());
        drop(first);

        let mut retry = state.detail.stream(task).await.unwrap();
        let syncs = syncs_through_session_bootstrap(&mut retry).await;
        let page = &syncs.last().unwrap().detail;
        assert!(!page.history_loading);
        assert!(page.events_page.next_cursor.is_none());
        assert_eq!(
            page.events
                .iter()
                .filter(|event| event.event_type == "user_message")
                .count(),
            1
        );

        state.detail.bootstrap(task, page.revision, 0).await;
        let requests = client.mock_requests().await;
        assert_eq!(
            requests
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            [
                "thread/resume",
                "turn/start",
                "thread/turns/list",
                "thread/turns/list"
            ]
        );
    }

    #[tokio::test]
    async fn a_long_current_turn_is_paged_from_the_session_without_the_app_server() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-long-current-turn";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "cwd": root.path().display().to_string(),
                    "thread": {
                        "id": thread_id,
                        "preview": "Long current turn",
                        "status": { "type": "idle" },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 2.0,
                        "turns": []
                    },
                    "initialTurnsPage": {
                        "data": [long_turn("turn-long", 450)],
                        "nextCursor": null,
                        "backwardsCursor": null
                    }
                }),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .expect("initial task subscription succeeds");

        let pages = walk_history(&state, thread_id).await;

        // turn_started, the prompt, 449 steps, and turn_completed: 452 events,
        // every answer but the last carrying the limit plus the two boundaries.
        let total: usize = 452;
        let expected_pages = total.div_ceil(TASK_DETAIL_EVENT_LIMIT);
        assert_eq!(pages.len(), expected_pages);
        assert!(
            pages[..expected_pages - 1]
                .iter()
                .all(|page| page.events.len() == TASK_DETAIL_EVENT_LIMIT + 2)
        );
        let last = pages.last().unwrap();
        assert_eq!(
            last.events.len(),
            total - (expected_pages - 1) * TASK_DETAIL_EVENT_LIMIT
        );
        let covered = pages
            .iter()
            .flat_map(|page| page.events.iter().map(|event| event.id.clone()))
            .collect::<HashSet<_>>();
        assert_eq!(covered.len(), total);
        assert!(
            pages[0]
                .events_range
                .is_some_and(|range| range.to.is_none())
        );
        assert!(
            pages[1]
                .events_range
                .is_some_and(|range| range.from.is_some() && range.to.is_some())
        );
        assert_eq!(last.events[0].event_type, "turn_started");
        assert!(last.events_page.next_cursor.is_none());
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume"],
            "walking the held page never asks the app-server"
        );
    }

    #[tokio::test]
    async fn evicted_turns_resume_from_the_same_provider_page_without_skipping_a_gap() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-evicted-page";
        let turns = (0..8)
            .map(|index| {
                let mut turn = long_turn(&format!("turn-{index}"), 70);
                turn["startedAt"] = json!((8 - index) * 10);
                turn["completedAt"] = json!((8 - index) * 10 + 1);
                turn
            })
            .collect::<Vec<_>>();
        let provider_page = json!({"data": turns, "nextCursor": null, "backwardsCursor": null});
        let mut responses = vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": root.path().display().to_string(),
                "thread": {
                    "id": thread_id, "preview": "Evicted turns", "status": {"type": "idle"},
                    "cwd": root.path().display().to_string(),
                    "createdAt": 1.0, "updatedAt": 81.0, "turns": []
                },
                "initialTurnsPage": provider_page.clone()
            }),
        )];
        responses.extend(
            (0..8).map(|_| MockCodexResponse::ok("thread/turns/list", provider_page.clone())),
        );
        let client = CodexThreadClient::mock(responses);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();

        let mut cursor = None;
        let mut covered = HashSet::new();
        let mut pages = 0;
        loop {
            let before_calls = client.mock_requests().await.len();
            let page = test_task_detail(state.clone(), thread_id.into(), cursor)
                .await
                .unwrap()
                .0;
            let after_calls = client.mock_requests().await.len();
            assert!(
                after_calls - before_calls <= 1,
                "one explicit page request never fills by scanning"
            );
            if pages == 0 {
                assert_eq!(
                    page.events.len(),
                    TASK_DETAIL_EVENT_LIMIT + 2,
                    "the latest answer keeps every turn it reads"
                );
                assert_eq!(
                    after_calls, 1,
                    "the latest response does not fill from history"
                );
                let next =
                    TaskDetailCursor::decode(page.events_page.next_cursor.as_deref().unwrap());
                assert_eq!(next.turn_id.as_deref(), Some("turn-1"));
                assert!(next.before.is_some(), "the answer continues inside turn-1");
                assert_eq!(
                    next.turns, None,
                    "the continuation stays on this native page"
                );
            }
            covered.extend(page.events.into_iter().map(|event| event.id));
            cursor = page.events_page.next_cursor;
            pages += 1;
            assert!(pages <= 10, "continuations must advance");
            if cursor.is_none() {
                break;
            }
        }
        assert_eq!(
            covered.len(),
            8 * 72,
            "all eight turns, items and boundaries are still readable"
        );
        let requests = client.mock_requests().await;
        assert!(requests.len() > 1, "eviction was exercised");
        for (method, params) in &requests[1..] {
            assert_eq!(method, "thread/turns/list");
            assert_eq!(params["limit"], 8);
            assert!(params["cursor"].is_null());
        }
    }

    #[tokio::test]
    async fn a_refresh_keeps_the_recent_turns_when_an_older_turn_exceeds_the_retention_budget() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-refresh-after-long-turn";
        let client =
            recent_turns_after_a_long_turn(thread_id, &root.path().display().to_string(), 0);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();

        let refresh = test_task_detail(state.clone(), thread_id.into(), None)
            .await
            .unwrap()
            .0;
        let turns = turn_ids(&refresh);
        assert!(
            RECENT_TURNS.iter().all(|id| turns.contains(id)),
            "a refresh shows the recent turns; got {turns:?}, continuing at {:?}",
            refresh.events_page.next_cursor
        );
    }

    #[tokio::test]
    async fn reading_inside_a_turn_larger_than_the_retention_budget_keeps_the_recent_turns_on_refresh()
     {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-refresh-after-reading-a-long-turn";
        let client =
            recent_turns_after_a_long_turn(thread_id, &root.path().display().to_string(), 2);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();

        let older = walk_history(&state, thread_id).await;
        assert!(
            older
                .iter()
                .any(|page| turn_ids(page).contains(&"turn-long")),
            "the older pages read inside the long turn"
        );

        let refresh = test_task_detail(state.clone(), thread_id.into(), None)
            .await
            .unwrap()
            .0;
        let turns = turn_ids(&refresh);
        assert!(
            RECENT_TURNS.iter().all(|id| turns.contains(id)),
            "a refresh after reading the long turn shows the recent turns; got {turns:?}, continuing at {:?}",
            refresh.events_page.next_cursor
        );
    }

    const RECENT_TURNS: [&str; 3] = ["turn-earlier", "turn-previous", "turn-latest"];

    fn recent_turns_after_a_long_turn(
        thread_id: &str,
        cwd: &str,
        older_reads: usize,
    ) -> CodexThreadClient {
        let turns = [
            ("turn-latest", 5),
            ("turn-previous", 5),
            ("turn-earlier", 5),
            ("turn-long", 400),
        ]
        .into_iter()
        .enumerate()
        .map(|(index, (id, items))| {
            let mut turn = long_turn(id, items);
            turn["startedAt"] = json!((4 - index) * 10);
            turn["completedAt"] = json!((4 - index) * 10 + 1);
            turn
        })
        .collect::<Vec<_>>();
        let page = json!({"data": turns, "nextCursor": null, "backwardsCursor": null});
        let mut responses = vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": cwd,
                "thread": {
                    "id": thread_id, "preview": "Recent turns after a long turn",
                    "status": {"type": "idle"}, "cwd": cwd,
                    "createdAt": 1.0, "updatedAt": 41.0, "turns": []
                },
                "initialTurnsPage": page.clone()
            }),
        )];
        responses.extend(
            (0..older_reads).map(|_| MockCodexResponse::ok("thread/turns/list", page.clone())),
        );
        CodexThreadClient::mock(responses)
    }

    fn turn_ids(detail: &TaskDetailResponse) -> Vec<&str> {
        let mut ids = Vec::new();
        for id in detail.events.iter().filter_map(task_event_turn_id) {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        ids
    }

    #[tokio::test]
    async fn an_unmatched_history_boundary_ends_only_that_request_without_rereading() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-unmatched-boundary";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": root.path().display().to_string(),
                "thread": {
                    "id": thread_id, "preview": "History identity", "status": {"type": "idle"},
                    "cwd": root.path().display().to_string(),
                    "createdAt": 1.0, "updatedAt": 2.0, "turns": []
                },
                "initialTurnsPage": {
                    "data": [long_turn("turn-long", 150)],
                    "nextCursor": null, "backwardsCursor": null
                }
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();

        let before = test_task_detail(state.clone(), thread_id.into(), None)
            .await
            .unwrap()
            .0;
        let mut cursor =
            TaskDetailCursor::decode(before.events_page.next_cursor.as_deref().unwrap());
        // Legacy history may name a different item at the same apparent position.
        // Position is not evidence that the native live ID means that history item.
        cursor.item_id = Some("unmatched-native-live-id".into());
        let error = test_task_detail(state.clone(), thread_id.into(), Some(cursor.encode()))
            .await
            .unwrap_err();
        assert!(matches!(error, ApiError::Agent(ref message)
            if message == "conversation history continuation is no longer available"));

        let after = test_task_detail(state, thread_id.into(), None)
            .await
            .unwrap()
            .0;
        assert_eq!(after.events, before.events);
        assert_eq!(
            after.events_page.next_cursor,
            before.events_page.next_cursor
        );
        assert_eq!(
            client.mock_requests().await.len(),
            1,
            "only the initial resume reads history"
        );
    }

    #[tokio::test]
    async fn a_long_older_turn_reuses_its_cached_items_for_every_slice() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-long-older-turn";
        let older_page = json!({
            "data": [long_turn("turn-older", 250)],
            "nextCursor": null,
            "backwardsCursor": null
        });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "cwd": root.path().display().to_string(),
                    "thread": {
                        "id": thread_id,
                        "preview": "Long older turn",
                        "status": { "type": "idle" },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 2.0,
                        "turns": []
                    },
                    "initialTurnsPage": {
                        "data": [],
                        "nextCursor": "older-1",
                        "backwardsCursor": "latest-anchor"
                    }
                }),
            ),
            MockCodexResponse::ok("thread/turns/list", older_page),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .expect("initial task subscription succeeds");

        let pages = walk_history(&state, thread_id).await;

        // The current page is empty and hands over to the older turn, whose
        // 252 events take one answer per limit-sized slice.
        let total: usize = 252;
        let slices = total.div_ceil(TASK_DETAIL_EVENT_LIMIT);
        assert_eq!(pages.len(), 1 + slices);
        assert_eq!(pages[0].events.len(), 0);
        assert!(
            pages[1..slices]
                .iter()
                .all(|page| page.events.len() == TASK_DETAIL_EVENT_LIMIT + 2)
        );
        assert_eq!(
            pages[slices].events.len(),
            total - (slices - 1) * TASK_DETAIL_EVENT_LIMIT
        );
        assert_eq!(
            TaskDetailCursor::decode(pages[1].events_page.next_cursor.as_deref().unwrap()).turns,
            Some("older-1".to_string()),
            "the earlier part of an older turn names the page it belongs to"
        );
        assert!(pages[slices].events_page.next_cursor.is_none());
        let turns_list_calls = client
            .mock_requests()
            .await
            .iter()
            .filter(|(method, _)| method == "thread/turns/list")
            .count();
        assert_eq!(
            turns_list_calls, 1,
            "all slices of the retained turn share one provider read"
        );
    }

    #[tokio::test]
    async fn thread_updates_do_not_claim_the_eight_turns_on_the_next_page() {
        let root = tempfile::tempdir().unwrap();
        let id = "paged-thread";
        let turn = |number: usize, items| {
            let mut turn = long_turn(&format!("turn-{number}"), items);
            turn["startedAt"] = json!(number * 10);
            turn["completedAt"] = json!(number * 10 + 1);
            turn
        };
        let recent = (9..=16)
            .rev()
            .map(|n| turn(n, if n == 16 { 11 } else { 8 }))
            .collect::<Vec<_>>();
        let earlier = (1..=8)
            .rev()
            .map(|n| turn(n, if n == 8 { 7 } else { 6 }))
            .collect::<Vec<_>>();
        let mut resume = resumed_task(id, root.path());
        resume["initialTurnsPage"] = json!({"data": recent, "nextCursor": "older"});
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resume),
            MockCodexResponse::ok(
                "thread/turns/list",
                json!({"data": earlier, "nextCursor": null}),
            ),
        ]);
        let (state, _viewer) = with_thread_updates(root.path(), id, client).await;

        let pages = walk_history(&state, id).await;
        assert_eq!(pages.len(), 2);
        let latest = &pages[0];
        let older = &pages[1];
        assert_eq!(latest.events.len(), 85);
        assert_eq!(latest.events[0].event_type, "thread_status_changed");
        assert_eq!(latest.events[1].event_type, "diff_updated");
        assert_eq!(json!(latest.events[0])["scope"], "identity");
        assert_eq!(json!(latest.events[1])["scope"], "identity");
        assert_eq!(json!(latest.events[2])["scope"], "history");
        assert_eq!(older.events.len(), 65);
        assert_eq!(
            pages
                .iter()
                .flat_map(|page| page.events.iter().map(|event| &event.id))
                .collect::<HashSet<_>>()
                .len(),
            85 + 65
        );
        assert_eq!(older.events_page.next_cursor, None);
        assert_eq!(
            latest.events_range.unwrap().from,
            Some(latest.events[2].position)
        );
        assert!(
            older.events_range.unwrap().to.unwrap().anchor_ms
                < latest.events_range.unwrap().from.unwrap().anchor_ms
        );

        let (reopened, _) = state.detail.cached(id).await.unwrap();
        assert_eq!(reopened.events_range, latest.events_range);
        assert_eq!(
            reopened.events_page.next_cursor,
            latest.events_page.next_cursor
        );
    }

    #[tokio::test]
    async fn thread_updates_do_not_spend_the_history_limit_or_supply_a_cursor() {
        for count in [0, 99, 100, 101] {
            let root = tempfile::tempdir().unwrap();
            let id = "bounded-thread";
            let mut resume = resumed_task(id, root.path());
            if count > 0 {
                resume["initialTurnsPage"]["data"] = json!([long_turn("turn", count - 2)]);
            }
            let client =
                CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/resume", resume)]);
            let (state, _viewer) = with_thread_updates(root.path(), id, client).await;

            let pages = walk_history(&state, id).await;
            assert_eq!(
                pages.len(),
                if count > TASK_DETAIL_EVENT_LIMIT {
                    2
                } else {
                    1
                }
            );
            let first = &pages[0];
            assert_eq!(first.events[0].event_type, "thread_status_changed");
            assert_eq!(first.events[1].event_type, "diff_updated");
            if count == 0 {
                assert_eq!(first.events_range, None);
                continue;
            }
            if let Some(cursor) = first.events_page.next_cursor.as_deref() {
                let cursor = TaskDetailCursor::decode(cursor);
                assert_eq!(cursor.turn_id.as_deref(), Some("turn"));
                assert_eq!(cursor.before, first.events_range.unwrap().from);
                assert_eq!(cursor.item_id.as_ref(), Some(&first.events[3].id));
            }
            let history = pages
                .iter()
                .flat_map(|page| {
                    let from = page.events_range.unwrap().from.unwrap();
                    page.events
                        .iter()
                        .skip_while(move |event| event.position != from)
                })
                .collect::<Vec<_>>();
            assert_eq!(history.len(), count);
            assert_eq!(
                history.iter().map(|e| &e.id).collect::<HashSet<_>>().len(),
                count
            );
            assert!(
                history
                    .iter()
                    .all(|e| task_event_turn_id(e) == Some("turn"))
            );
        }
    }

    #[tokio::test]
    async fn supplemental_approvals_cannot_cover_unread_turns_or_supply_a_cursor() {
        for count in [83, 99] {
            let root = tempfile::tempdir().unwrap();
            let id = "approval-history";
            let mut resume = resumed_task(id, root.path());
            let mut recent = long_turn("recent", count - 2);
            recent["startedAt"] = json!(90);
            recent["completedAt"] = json!(91);
            resume["initialTurnsPage"] = json!({"data": [recent], "nextCursor": "older"});
            let client = CodexThreadClient::mock(vec![
                MockCodexResponse::ok("thread/resume", resume),
                MockCodexResponse::ok(
                    "thread/turns/list",
                    json!({
                        "data": [long_turn("older", 63)], "nextCursor": null
                    }),
                ),
            ]);
            let (state, _viewer) = with_thread_updates(root.path(), id, client).await;
            publish_expired_approval(&state, id, None);

            let pages = walk_history(&state, id).await;
            assert_eq!(pages.len(), 2);
            assert_eq!(
                pages[0].events_range.unwrap().from,
                Some(TaskEventPosition::at(90_000))
            );
            assert_eq!(pages[0].events.len(), count + 4);
            assert_eq!(pages[1].events.len(), 65);
            assert!(pages[1].events_page.next_cursor.is_none());
        }
    }

    #[tokio::test]
    async fn a_pending_approval_in_the_latest_turn_does_not_cut_an_older_page() {
        let root = tempfile::tempdir().unwrap();
        let id = "approval-pages";
        let mut resume = resumed_task(id, root.path());
        let mut recent = long_turn("recent", 1);
        recent["startedAt"] = json!(90);
        recent["completedAt"] = json!(91);
        resume["initialTurnsPage"] = json!({"data": [recent], "nextCursor": "older"});
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resume),
            MockCodexResponse::ok(
                "thread/turns/list",
                json!({
                    "data": [long_turn("older", 98)], "nextCursor": null
                }),
            ),
        ]);
        let (state, _viewer) = with_thread_updates(root.path(), id, client.clone()).await;
        let update = request_approval(&state, root.path(), id, client).await;
        assert_eq!(update.event_type, "approval_requested");
        assert_eq!(json!(update)["scope"], "identity");

        let pages = walk_history(&state, id).await;
        assert_eq!(pages[0].pending_approvals.len(), 1);
        assert_eq!(json!(pages[0].pending_approvals[0])["scope"], "identity");
        assert_eq!(
            pages[0]
                .events
                .iter()
                .filter(|event| event.id == update.id)
                .count(),
            1
        );
        assert_eq!(pages.len(), 2);
        assert_eq!(pages[1].events.len(), 100);
        assert_eq!(
            pages[1].events_range.unwrap().from,
            Some(TaskEventPosition::at(1000))
        );
        assert!(pages[1].events_page.next_cursor.is_none());
    }

    #[tokio::test]
    async fn an_approval_alone_cannot_claim_an_empty_history() {
        let root = tempfile::tempdir().unwrap();
        let id = "pending-only";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task(id, root.path()),
        )]);
        let (state, _viewer) = with_viewer(root.path(), id, client.clone()).await;
        let update = request_approval(&state, root.path(), id, client).await;

        let (detail, _) = state.detail.cached(id).await.unwrap();
        assert_eq!(detail.pending_approvals.len(), 1);
        assert_eq!(detail.events.len(), 1);
        assert_eq!(detail.events[0].id, update.id);
        assert_eq!(detail.events_range, None);
        assert_eq!(detail.events_page.next_cursor, None);
    }

    #[tokio::test]
    async fn an_approval_belongs_with_its_turn_across_a_history_cut() {
        let root = tempfile::tempdir().unwrap();
        let id = "split-approval";
        let mut resume = resumed_task(id, root.path());
        let mut recent = long_turn("recent", 98);
        recent["startedAt"] = json!(90);
        recent["completedAt"] = json!(91);
        resume["initialTurnsPage"]["data"] = json!([recent, long_turn("older", 1)]);
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/resume", resume)]);
        let (state, _viewer) = with_viewer(root.path(), id, client).await;
        publish_expired_approval(&state, id, Some("older"));

        let pages = walk_history(&state, id).await;
        assert_eq!(pages.len(), 2);
        assert_eq!(pages[0].events.len(), 100);
        assert!(
            pages[0]
                .events
                .iter()
                .all(|event| task_event_turn_id(event) == Some("recent"))
        );
        assert_eq!(pages[1].events.len(), 5);
        assert!(
            pages[1]
                .events
                .iter()
                .all(|event| task_event_turn_id(event) == Some("older"))
        );
        assert!(pages[1].events_page.next_cursor.is_none());
    }

    fn publish_expired_approval(state: &TaskState, id: &str, turn_id: Option<&str>) {
        let request = ApprovalRequest {
            requires_human: true,
            id: "question".into(),
            turn_id: turn_id.map(str::to_string),
            item_id: None,
            title: "Run command".into(),
            reason: None,
            detail: ApprovalDetail::default(),
            decisions: vec![ApprovalDecision::Deny],
        };
        state
            .task_events
            .publish_local(approval_requested_event(id, &request, 30, None));
        let mut answer = approval_resolved_event(id, &request, ApprovalOutcome::Expired, None);
        answer.position = TaskEventPosition::at(40);
        answer.observed_ms = Some(40);
        state.task_events.publish_local(answer);
    }

    async fn request_approval(
        state: &TaskState,
        root: &Path,
        id: &str,
        client: CodexThreadClient,
    ) -> TaskEventRecord {
        let mut published = state.task_events.subscribe();
        state.task_runtime.spawn_test_bridge(client.clone(), 1);
        let question = codex::decode_server_request(
            json!(31),
            "item/permissions/requestApproval",
            json!({
                "threadId": id, "turnId": "recent", "itemId": "tool", "cwd": root,
                "permissions": {"network":{"enabled":true}}, "startedAtMs": 90_500
            }),
        )
        .unwrap();
        client.mock_publish_event(CodexRuntimeEvent::ServerRequest(question));
        let update = tokio::time::timeout(Duration::from_secs(2), published.recv())
            .await
            .unwrap()
            .unwrap();
        update.event
    }

    async fn with_thread_updates(
        root: &Path,
        id: &str,
        client: CodexThreadClient,
    ) -> (TaskState, ViewerLease) {
        let (state, viewer) = with_viewer(root, id, client).await;
        for (kind, at) in [("thread_status_changed", 10), ("diff_updated", 20)] {
            state
                .task_events
                .publish_provider_lifecycle(task_event_record(id, kind, kind, kind, None, at), 1);
        }
        (state, viewer)
    }

    async fn with_viewer(
        root: &Path,
        id: &str,
        client: CodexThreadClient,
    ) -> (TaskState, ViewerLease) {
        let state =
            task_state_with_codex_client(RootedFs::new(root).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, root).await;
        let viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, id)
            .await
            .unwrap();
        (state, viewer)
    }

    #[tokio::test]
    async fn an_older_history_page_owns_only_the_span_of_its_turns() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-older-page-extent";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "cwd": root.path().display().to_string(),
                    "thread": {
                        "id": thread_id,
                        "preview": "Older page extent",
                        "status": { "type": "idle" },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 2.0,
                        "turns": []
                    },
                    "initialTurnsPage": {
                        "data": [],
                        "nextCursor": "older-1",
                        "backwardsCursor": "latest-anchor"
                    }
                }),
            ),
            MockCodexResponse::ok(
                "thread/turns/list",
                json!({
                    "data": [{
                        "id": "turn-older",
                        "items": [
                            {
                                "id": "message-older",
                                "type": "userMessage",
                                "content": [{ "type": "text", "text": "The older prompt" }]
                            },
                            {
                                "id": "answer-older",
                                "type": "agentMessage",
                                "text": "The older answer",
                                "phase": "final"
                            }
                        ],
                        "itemsView": "full",
                        "status": "completed",
                        "startedAt": 1.0,
                        "completedAt": 1.5
                    }],
                    "nextCursor": null,
                    "backwardsCursor": null
                }),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .expect("initial task subscription succeeds");

        let response = test_task_detail(state, thread_id.to_string(), Some("older-1".to_string()))
            .await
            .expect("older history page loads");

        let range = response
            .0
            .events_range
            .expect("an older page declares its span");
        let first = response.0.events.first().expect("older page events");
        let last = response.0.events.last().expect("older page events");
        assert_eq!(range.from, Some(first.position));
        assert_eq!(range.to, Some(last.position));
        assert!(!response.0.history_loading);
    }

    #[tokio::test(start_paused = true)]
    async fn task_detail_returns_cached_metadata_while_connection_is_busy() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-busy-connection-detail";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(thread_id, root.path())),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let thread: CodexThread =
            serde_json::from_value(task_thread_list(thread_id, root.path())["data"][0].clone())
                .expect("cached thread metadata");
        state
            .task_sessions
            .observe_thread_metadata(Conversation::from(&thread))
            .await;

        let runtime = state.task_runtime.clone();
        let (locked_tx, locked_rx) = tokio::sync::oneshot::channel();
        let blocker = tokio::spawn(async move {
            runtime
                .hold_process_lock_for_test(locked_tx, Duration::from_millis(250))
                .await;
        });
        locked_rx.await.expect("runtime lock acquired");

        let response = tokio::time::timeout(
            Duration::from_millis(50),
            test_task_detail(state, thread_id.to_string(), None),
        )
        .await
        .expect("cached detail must not wait for app-server connection access")
        .expect("cached task detail remains available");

        assert_eq!(response.0.task.as_ref().unwrap().task_id, thread_id);
        blocker.await.expect("runtime blocker completes");
        wait_for_mock_method(&client, "thread/resume").await;
    }

    #[tokio::test(start_paused = true)]
    async fn task_stream_starts_before_slow_resume_finishes() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-slow-stream-bootstrap";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::delayed_ok(
                "thread/resume",
                resumed_task(thread_id, root.path()),
                Duration::from_millis(250),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let mut response = tokio::time::timeout(
            Duration::from_millis(50),
            test_task_stream(state, thread_id.to_string()),
        )
        .await
        .expect("task stream must not await a slow thread/resume")
        .expect("task stream starts from cached metadata");

        assert!(matches!(
            response.next().await,
            Some(DetailLiveEvent::Sync(sync)) if sync.reason == "stream-bootstrap"
        ));
        wait_for_mock_method(&client, "thread/resume").await;
    }

    #[tokio::test(start_paused = true)]
    async fn task_stream_starts_while_connection_is_busy() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-busy-connection-stream";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(thread_id, root.path())),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let thread: CodexThread =
            serde_json::from_value(task_thread_list(thread_id, root.path())["data"][0].clone())
                .expect("cached thread metadata");
        state
            .task_sessions
            .observe_thread_metadata(Conversation::from(&thread))
            .await;

        let runtime = state.task_runtime.clone();
        let (locked_tx, locked_rx) = tokio::sync::oneshot::channel();
        let blocker = tokio::spawn(async move {
            runtime
                .hold_process_lock_for_test(locked_tx, Duration::from_millis(250))
                .await;
        });
        locked_rx.await.expect("runtime lock acquired");

        let mut response = tokio::time::timeout(
            Duration::from_millis(50),
            test_task_stream(state, thread_id.to_string()),
        )
        .await
        .expect("task stream must not wait for app-server connection access")
        .expect("task stream starts from cached metadata");

        assert!(matches!(
            response.next().await,
            Some(DetailLiveEvent::Sync(sync)) if sync.reason == "stream-bootstrap"
        ));
        drop(response);
        blocker.await.expect("runtime blocker completes");
        wait_for_mock_method(&client, "thread/resume").await;
    }

    #[tokio::test(start_paused = true)]
    async fn direct_task_detail_returns_loading_snapshot_while_connection_is_busy() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-uncached-busy-detail";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(thread_id, root.path())),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let runtime = state.task_runtime.clone();
        let (locked_tx, locked_rx) = tokio::sync::oneshot::channel();
        let blocker = tokio::spawn(async move {
            runtime
                .hold_process_lock_for_test(locked_tx, Duration::from_millis(250))
                .await;
        });
        locked_rx.await.expect("runtime lock acquired");

        let response = tokio::time::timeout(
            Duration::from_millis(50),
            test_task_detail(state, thread_id.to_string(), None),
        )
        .await
        .expect("direct task detail must not wait for app-server connection access")
        .expect("direct task detail starts with a loading snapshot");

        assert_eq!(response.0.task_id, thread_id);
        assert_eq!(response.0.sync_state, TaskSyncState::Loading);
        assert!(response.0.task.is_none());
        assert!(response.0.history_loading);
        assert!(response.0.events_range.is_none());
        blocker.await.expect("runtime blocker completes");
        wait_for_mock_method(&client, "thread/resume").await;
    }

    #[tokio::test(start_paused = true)]
    async fn direct_task_stream_starts_while_connection_is_busy() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-uncached-busy-stream";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(thread_id, root.path())),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let runtime = state.task_runtime.clone();
        let (locked_tx, locked_rx) = tokio::sync::oneshot::channel();
        let blocker = tokio::spawn(async move {
            runtime
                .hold_process_lock_for_test(locked_tx, Duration::from_millis(250))
                .await;
        });
        locked_rx.await.expect("runtime lock acquired");

        let mut response = tokio::time::timeout(
            Duration::from_millis(50),
            test_task_stream(state, thread_id.to_string()),
        )
        .await
        .expect("direct task stream must not wait for app-server connection access")
        .expect("direct task stream starts from a loading snapshot");

        assert!(matches!(
            response.next().await,
            Some(DetailLiveEvent::Sync(sync)) if sync.reason == "stream-bootstrap"
        ));
        drop(response);
        blocker.await.expect("runtime blocker completes");
        wait_for_mock_method(&client, "thread/resume").await;
    }

    #[tokio::test]
    async fn a_blocked_bootstrap_can_retry_when_codex_is_ready() {
        let root = tempfile::tempdir().unwrap();
        let id = "update-in-progress";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task(id, root.path()),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, root.path()).await;
        state
            .task_runtime
            .set_test_readiness(codex::CodexReadiness::blocking(
                codex::CodexReadinessState::UpdateRequired,
                codex::CodexReadinessReason::VersionBelowMinimum,
                "Codex must be updated.",
                None,
            ))
            .await;

        let mut stream = state.detail.stream(id).await.unwrap();
        assert!(next_sync(&mut stream).await.detail.history_loading);
        let blocked = next_sync(&mut stream).await;
        assert!(blocked.error.is_some());
        assert!(client.mock_requests().await.is_empty());

        state
            .task_runtime
            .install_test_client(2, client.clone())
            .await;
        let page = state.detail.get(id, None).await.unwrap();
        assert_eq!(page.task.unwrap().task_id, id);
        assert_eq!(next_sync(&mut stream).await.revision, page.revision);
        assert_eq!(client.mock_requests().await.len(), 1);
    }

    #[tokio::test]
    async fn a_direct_retry_rechecks_the_writer_and_only_returns_fresh_detail() {
        let root = tempfile::tempdir().unwrap();
        let id = "writer-conflict";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::error(
                "thread/resume",
                CodexThreadError::Protocol("disconnected".into()),
            ),
            MockCodexResponse::error(
                "thread/resume",
                CodexThreadError::ThreadUnavailable("active writer".into()),
            ),
            MockCodexResponse::ok("thread/resume", resumed_task(id, root.path())),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        cache_and_manage_test_thread(&state, id, root.path()).await;

        let mut stream = state.detail.stream(id).await.unwrap();
        assert!(next_sync(&mut stream).await.detail.task.is_some());
        let failure = next_sync(&mut stream).await;
        assert!(failure.error.unwrap().message.contains("disconnected"));
        assert!(
            state
                .task_sessions
                .snapshot(id)
                .await
                .unwrap()
                .conversation
                .is_some()
        );

        let error = state.detail.get(id, None).await.unwrap_err();
        assert!(matches!(error, ApiError::Agent(message) if message.contains("active writer")));

        let ready = state.detail.get(id, Some(" ")).await.unwrap();
        assert_eq!(ready.task.unwrap().task_id, id);
        assert!(!ready.history_loading);
        assert!(
            state
                .task_sessions
                .snapshot(id)
                .await
                .unwrap()
                .last_error
                .is_none()
        );
        assert_eq!(client.mock_requests().await.len(), 3);
        let recovered = next_sync(&mut stream).await;
        assert_eq!(recovered.detail.revision, ready.revision);
        assert!(recovered.error.is_none());
    }

    #[tokio::test]
    async fn live_retry_waits_for_the_new_page_and_shares_it_with_a_direct_read() {
        let root = tempfile::tempdir().unwrap();
        let id = "writer-released";
        let (response, release) =
            MockCodexResponse::gated_ok("thread/resume", resumed_task(id, root.path()));
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::error(
                "thread/resume",
                CodexThreadError::ThreadUnavailable("active writer".into()),
            ),
            response,
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        cache_and_manage_test_thread(&state, id, root.path()).await;

        let mut first = state.detail.stream(id).await.unwrap();
        assert!(next_sync(&mut first).await.detail.task.is_some());
        let failed = next_sync(&mut first).await;
        assert_eq!(failed.reason, "canonical-source-error");
        assert!(failed.error.unwrap().message.contains("active writer"));
        drop(first);

        let mut retry = state.detail.stream(id).await.unwrap();
        let opening = next_sync(&mut retry).await;
        assert_eq!(opening.reason, "stream-bootstrap");
        assert!(opening.error.is_none());
        assert!(opening.detail.task.is_none());
        wait_for_mock_method_count(&client, "thread/resume", 2).await;
        let mut another = state.detail.stream(id).await.unwrap();
        assert!(next_sync(&mut another).await.detail.task.is_none());
        let read = state.detail.get(id, None);
        tokio::pin!(read);
        assert!(futures_util::poll!(&mut read).is_pending());
        release.send(()).unwrap();

        let ready = next_sync(&mut retry).await;
        assert_eq!(ready.reason, "session-bootstrap");
        assert_eq!(ready.detail.task.unwrap().task_id, id);
        assert_eq!(next_sync(&mut another).await.revision, ready.revision);
        assert_eq!(read.await.unwrap().revision, ready.revision);
        assert_eq!(client.mock_requests().await.len(), 2);
    }

    #[tokio::test]
    async fn revisiting_an_unleased_conversation_uses_the_replacement_connection() {
        let root = tempfile::tempdir().unwrap();
        let id = "closed-before-disconnect";
        let first = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task(id, root.path()),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), first.clone()).await;
        manage_test_thread(&state, id, root.path()).await;
        state
            .task_sessions
            .ensure_subscribed(&first.driver(), 1, id)
            .await
            .unwrap();
        state
            .task_sessions
            .codex_connection_lost(1, "reset".into())
            .await;

        let replacement = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task(id, root.path()),
        )]);
        state
            .task_runtime
            .install_test_client(2, replacement.clone())
            .await;
        let detail = test_task_detail(state.clone(), id.into(), None)
            .await
            .unwrap()
            .0;
        assert_eq!(detail.task.unwrap().task_id, id);
        assert!(!detail.history_loading);
        let recovered = state.task_sessions.snapshot(id).await.unwrap();
        assert_eq!(recovered.generation, 2);
        assert_eq!(recovered.lifecycle, SessionLifecycle::Subscribed);
        assert!(recovered.last_error.is_none());
        assert_eq!(replacement.mock_requests().await[0].0, "thread/resume");
    }

    #[tokio::test]
    async fn a_viewer_kept_open_through_reconnection_receives_the_idle_page() {
        let root = tempfile::tempdir().unwrap();
        let id = "idle-viewer";
        let first = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task(id, root.path()),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), first).await;
        manage_test_thread(&state, id, root.path()).await;

        let mut stream = state.detail.stream(id).await.unwrap();
        syncs_through_session_bootstrap(&mut stream).await;
        state.task_runtime.lost(1, "connection reset".into()).await;
        let lost = next_sync(&mut stream).await;
        assert_eq!(lost.reason, "canonical-source-error");

        let replacement = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(id, root.path())),
            MockCodexResponse::ok("thread/loaded/list", json!({"data":[],"nextCursor":null})),
        ]);
        state.task_runtime.install_test_client(2, replacement).await;
        state
            .task_runtime
            .restore_test_sessions(state.task_runtime.connection().await.unwrap());
        let recovered = next_sync(&mut stream).await;
        assert!(recovered.error.is_none());
        assert!(recovered.revision > lost.revision);
        assert_eq!(recovered.detail.task.unwrap().task_id, id);
        assert!(!recovered.detail.history_loading);
    }

    #[tokio::test]
    async fn an_open_viewer_sees_the_new_writer_refusal_then_recovers_on_retry() {
        let root = tempfile::tempdir().unwrap();
        let id = "busy-after-reconnect";
        let first = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task(id, root.path()),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), first).await;
        manage_test_thread(&state, id, root.path()).await;

        let mut stream = state.detail.stream(id).await.unwrap();
        syncs_through_session_bootstrap(&mut stream).await;
        state.task_runtime.lost(1, "connection reset".into()).await;
        assert!(
            next_sync(&mut stream)
                .await
                .error
                .unwrap()
                .message
                .contains("reset")
        );

        let replacement = CodexThreadClient::mock(vec![
            MockCodexResponse::error(
                "thread/resume",
                CodexThreadError::ThreadUnavailable("active writer".into()),
            ),
            MockCodexResponse::ok("thread/loaded/list", json!({"data":[],"nextCursor":null})),
            MockCodexResponse::ok("thread/resume", resumed_task(id, root.path())),
        ]);
        state
            .task_runtime
            .install_test_client(2, replacement.clone())
            .await;
        state
            .task_runtime
            .restore_test_sessions(state.task_runtime.connection().await.unwrap());
        let busy = next_sync(&mut stream).await;
        assert!(busy.error.unwrap().message.contains("active writer"));
        wait_for_mock_method(&replacement, "thread/loaded/list").await;

        let mut retry = state.detail.stream(id).await.unwrap();
        let ready = syncs_through_session_bootstrap(&mut retry)
            .await
            .pop()
            .unwrap();
        assert_eq!(ready.detail.task.unwrap().task_id, id);
        assert_eq!(next_sync(&mut stream).await.revision, ready.revision);
    }

    #[tokio::test]
    async fn unavailable_thread_refreshes_recovery_projection_without_removing_membership() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-unavailable-recovery-refresh";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(
            "thread/resume",
            CodexThreadError::ThreadUnavailable("Thread is archived in Codex".to_string()),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let refresh = tokio::spawn(test_wait_for_task_list_refresh(
            state.task_list_events.clone(),
        ));
        tokio::task::yield_now().await;

        let detail = test_task_detail(state.clone(), thread_id.to_string(), None)
            .await
            .expect("loading detail remains available");
        assert_eq!(detail.0.task_id, thread_id);
        wait_for_mock_method(&client, "thread/resume").await;

        tokio::time::timeout(Duration::from_millis(100), refresh)
            .await
            .expect("Task list refresh event")
            .expect("refresh listener completes");
        assert!(
            test_store_get(&state, thread_id)
                .await
                .expect("managed membership read")
                .is_some(),
            "detail unavailability must not delete Caffold ownership"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn resume_timeout_makes_task_detail_unavailable_but_keeps_the_connection() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-timeout-detail-bootstrap";
        let timeout = || {
            MockCodexResponse::error(
                "thread/resume",
                CodexThreadError::RequestTimeout {
                    method: "thread/resume",
                    request_id: 17,
                    timeout_ms: 120_000,
                },
            )
        };
        let client = CodexThreadClient::mock(vec![timeout(), timeout()]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        cache_and_manage_test_thread(&state, thread_id, root.path()).await;

        let mut updates = state.task_sync.subscribe_updates();
        let first = tokio::time::timeout(
            Duration::from_millis(50),
            test_task_detail(state.clone(), thread_id.to_string(), None),
        )
        .await
        .expect("task detail must not await a timed-out thread/resume")
        .expect("cached task detail remains available");
        assert_eq!(first.0.task.as_ref().unwrap().task_id, thread_id);
        assert!(first.0.history_loading);
        assert!(first.0.events_range.is_none());

        let TaskDetailPublication::Sync(failed) = updates.recv().await.unwrap() else {
            panic!("expected a source error");
        };
        assert_eq!(failed.reason, "canonical-source-error");

        let second = test_task_detail(state.clone(), thread_id.to_string(), None)
            .await
            .expect_err("task re-entry exposes the canonical source timeout");
        assert!(matches!(second, ApiError::Timeout { .. }));
        assert_eq!(client.mock_requests().await.len(), 2);

        let snapshot = state
            .task_sessions
            .snapshot(thread_id)
            .await
            .expect("cached session remains tracked");
        assert!(snapshot.conversation.is_some());
        assert!(snapshot.last_error.is_some());
        assert_eq!(state.task_runtime.diagnostics().await, (1, true));
    }

    #[tokio::test(start_paused = true)]
    async fn app_server_recovery_does_not_block_on_leased_thread_restoration() {
        let sessions = TaskSessions::default();
        let first_client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": "/tmp",
                "thread": {
                    "id": "thread-slow-recovery",
                    "preview": "Slow recovery regression",
                    "status": { "type": "idle" },
                    "cwd": "/tmp",
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": []
                },
                "initialTurnsPage": {
                    "data": [],
                    "nextCursor": null,
                    "backwardsCursor": null
                }
            }),
        )]);
        let _viewer = sessions
            .acquire_viewer(&first_client.driver(), 1, "thread-slow-recovery")
            .await
            .expect("viewer");
        let _ = sessions
            .codex_connection_lost(1, "process exited".to_string())
            .await;

        let recovered_client = CodexThreadClient::mock(vec![MockCodexResponse::delayed_ok(
            "thread/resume",
            json!({
                "cwd": "/tmp",
                "thread": {
                    "id": "thread-slow-recovery",
                    "preview": "Slow recovery regression",
                    "status": { "type": "idle" },
                    "cwd": "/tmp",
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": []
                },
                "initialTurnsPage": {
                    "data": [],
                    "nextCursor": null,
                    "backwardsCursor": null
                }
            }),
            Duration::from_millis(120),
        )]);
        let connection = CodexConnection {
            client: recovered_client.clone(),
            generation: 2,
        };
        let (shutdown, _) = broadcast::channel(1);
        let (claude, _runner) = agent::claude::ClaudeClient::mock();
        let runtime = TaskRuntime::for_tests(
            claude,
            agent::grok::GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            sessions.clone(),
            TaskEvents::default(),
            TaskStore::memory().unwrap(),
            shutdown,
        );

        let started = tokio::time::Instant::now();
        runtime.restore_test_sessions(connection);
        assert!(
            started.elapsed() < Duration::from_millis(20),
            "connection acquisition must not await session restoration"
        );

        wait_for_mock_method(&recovered_client, "thread/resume").await;
        tokio::time::sleep(Duration::from_millis(140)).await;
        let snapshot = sessions
            .snapshot("thread-slow-recovery")
            .await
            .expect("recovered snapshot");
        assert_eq!(snapshot.generation, 2);
        assert_eq!(snapshot.lifecycle, SessionLifecycle::Subscribed);
    }

    #[tokio::test]
    async fn task_detail_handler_releases_its_subscription_after_the_response() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-detail-handler";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "cwd": root.path().display().to_string(),
                    "thread": {
                        "id": thread_id,
                        "preview": "Handler lifecycle regression",
                        "status": { "type": "idle" },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 2.0,
                        "turns": []
                    },
                    "initialTurnsPage": {
                        "data": [],
                        "nextCursor": null,
                        "backwardsCursor": null
                    }
                }),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let before = test_store_get(&state, thread_id).await.unwrap().unwrap();

        let response = test_task_detail(state.clone(), thread_id.to_string(), None)
            .await
            .expect("task detail succeeds");

        assert_eq!(response.0.task_id, thread_id);
        assert_eq!(response.0.sync_state, TaskSyncState::Loading);
        assert!(
            response.0.task.is_none(),
            "detail must stay empty until the canonical resume snapshot arrives"
        );

        state.task_sessions.lapse_retention(thread_id).await;
        wait_for_mock_method(&client, "thread/unsubscribe").await;
        assert_eq!(
            test_store_get(&state, thread_id).await.unwrap().unwrap(),
            before,
            "detail GET bootstrap must not persist canonical observations"
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/resume", "thread/unsubscribe"]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn task_detail_and_stream_share_one_subscription_until_the_stream_closes() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-detail-stream-handler";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::delayed_ok(
                "thread/resume",
                json!({
                    "cwd": root.path().display().to_string(),
                    "thread": {
                        "id": thread_id,
                        "preview": "Shared handler lifecycle regression",
                        "status": { "type": "idle" },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 2.0,
                        "turns": []
                    },
                    "initialTurnsPage": {
                        "data": [],
                        "nextCursor": null,
                        "backwardsCursor": null
                    }
                }),
                Duration::from_millis(50),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let detail_state = state.clone();
        let detail = tokio::spawn(async move {
            test_task_detail(detail_state, thread_id.to_string(), None).await
        });
        let stream_state = state.clone();
        let stream =
            tokio::spawn(
                async move { test_task_stream(stream_state, thread_id.to_string()).await },
            );

        let detail_response = detail.await.unwrap().expect("task detail succeeds");
        let stream_response = stream.await.unwrap().expect("task stream succeeds");
        assert_eq!(detail_response.0.task_id, thread_id);
        assert_eq!(detail_response.0.sync_state, TaskSyncState::Loading);
        assert!(
            detail_response.0.task.is_none(),
            "detail must stay empty until the canonical resume snapshot arrives"
        );

        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/resume"]
        );

        drop(stream_response);
        state.task_sessions.lapse_retention(thread_id).await;
        wait_for_mock_method(&client, "thread/unsubscribe").await;
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/resume", "thread/unsubscribe"]
        );
    }

    #[tokio::test]
    async fn task_stream_reopens_while_detail_unsubscribe_is_in_flight() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-detail-stream-reopen";
        let resume = || {
            json!({
                "cwd": root.path().display().to_string(),
                "thread": {
                    "id": thread_id,
                    "preview": "Reopen lifecycle regression",
                    "status": { "type": "idle" },
                    "cwd": root.path().display().to_string(),
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": []
                },
                "initialTurnsPage": {
                    "data": [],
                    "nextCursor": null,
                    "backwardsCursor": null
                }
            })
        };
        let (closing, release) =
            MockCodexResponse::gated_ok("thread/unsubscribe", json!({ "status": "unsubscribed" }));
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resume()),
            closing,
            MockCodexResponse::ok("thread/resume", resume()),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let _detail_response = test_task_detail(state.clone(), thread_id.to_string(), None)
            .await
            .expect("task detail succeeds");
        let sessions = state.task_sessions.clone();
        let lapsing = tokio::spawn(async move { sessions.lapse_retention(thread_id).await });
        wait_for_mock_method(&client, "thread/unsubscribe").await;

        // The unsubscribe answer is held until the stream has opened, so a
        // stream that waits for it fails here instead of hanging the test.
        let stream_response = tokio::time::timeout(
            Duration::from_secs(5),
            test_task_stream(state.clone(), thread_id.to_string()),
        )
        .await
        .expect("task stream must not wait for the detail cleanup RPC")
        .expect("task stream succeeds");

        release.send(()).unwrap();
        wait_for_mock_method_count(&client, "thread/resume", 2).await;
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/resume", "thread/unsubscribe", "thread/resume"]
        );

        let snapshot = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let snapshot = state
                    .task_sessions
                    .snapshot(thread_id)
                    .await
                    .expect("thread session snapshot");
                if snapshot.lifecycle == SessionLifecycle::Subscribed {
                    return snapshot;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the reopened stream subscribes again");
        assert_eq!(snapshot.viewer_leases, 1);
        lapsing.await.unwrap();

        drop(stream_response);
        state.task_sessions.lapse_retention(thread_id).await;
        wait_for_mock_method_count(&client, "thread/unsubscribe", 2).await;
    }

    #[tokio::test]
    async fn a_task_reopened_after_its_subscription_lapsed_sends_its_page_once() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-reopened-after-lapse";
        let resume = || {
            let mut resumed = resumed_task(thread_id, root.path());
            resumed["initialTurnsPage"]["data"] = json!([turn_with_a_drawn_image()]);
            resumed
        };
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resume()),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
            MockCodexResponse::ok("thread/resume", resume()),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let images = state.task_events.generated_images().clone();

        let mut first = test_task_stream(state.clone(), thread_id.to_string())
            .await
            .unwrap();
        let opened = syncs_through_session_bootstrap(&mut first).await;
        assert_eq!(reasons(&opened), ["stream-bootstrap", "session-bootstrap"]);
        drop(first);

        state.task_sessions.lapse_retention(thread_id).await;
        assert_eq!(
            images.load(thread_id, "image-1").await,
            Err(GeneratedImageError::NotFound)
        );

        let mut reopened = test_task_stream(state.clone(), thread_id.to_string())
            .await
            .unwrap();
        let syncs = syncs_through_session_bootstrap(&mut reopened).await;
        assert_eq!(reasons(&syncs), ["stream-bootstrap", "session-bootstrap"]);
        let [loading, page] = syncs.as_slice() else {
            unreachable!("the reasons were checked above");
        };
        assert!(loading.detail.history_loading);
        assert!(loading.detail.events.is_empty());
        assert!(!page.detail.events.is_empty());
        assert_eq!(event_ids(&page.detail), event_ids(&opened[1].detail));
        assert!(images.load(thread_id, "image-1").await.is_ok());
    }

    async fn next_sync(stream: &mut DetailLiveStream) -> TaskDetailSync {
        loop {
            let event = tokio::time::timeout(Duration::from_secs(5), stream.next())
                .await
                .expect("the stream keeps sending")
                .expect("the stream stays open");
            if let DetailLiveEvent::Sync(sync) = event {
                return *sync;
            }
        }
    }

    /// What a stream sends up to and including the page read from the agent.
    async fn syncs_through_session_bootstrap(stream: &mut DetailLiveStream) -> Vec<TaskDetailSync> {
        let mut syncs = Vec::new();
        loop {
            let sync = next_sync(stream).await;
            let read = sync.reason == "session-bootstrap";
            syncs.push(sync);
            if read {
                return syncs;
            }
        }
    }

    fn reasons(syncs: &[TaskDetailSync]) -> Vec<&str> {
        syncs.iter().map(|sync| sync.reason).collect()
    }

    fn turn_with_a_drawn_image() -> serde_json::Value {
        json!({
            "id": "turn-1",
            "items": [
                {
                    "id": "prompt-1",
                    "type": "userMessage",
                    "content": [{ "type": "text", "text": "Draw one pixel" }]
                },
                {
                    "id": "image-1",
                    "type": "imageGeneration",
                    "status": "completed",
                    "result": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
                    "savedPath": null
                }
            ],
            "itemsView": "full",
            "status": "completed",
            "startedAt": 1.0,
            "completedAt": 2.0
        })
    }

    #[test]
    fn a_held_conversation_opens_with_the_task_and_then_its_page() {
        let opening = opening_messages(
            "thread-bootstrap",
            readable_detail("thread-bootstrap"),
            None,
        )
        .into_iter()
        .map(|message| serde_json::to_value(message).unwrap())
        .collect::<Vec<_>>();

        let [bootstrap, page] = opening.as_slice() else {
            panic!("a held conversation opens with two messages");
        };
        let context = json!({ "usedTokens": 32_147, "windowTokens": 200_000 });
        assert_eq!(bootstrap["type"], "task-sync");
        assert_eq!(bootstrap["payload"]["reason"], "stream-bootstrap");
        assert_eq!(bootstrap["payload"]["taskId"], "thread-bootstrap");
        assert_eq!(bootstrap["payload"]["revision"], 7);
        let head = &bootstrap["payload"]["detail"];
        assert_eq!(head["task"]["title"], "Bootstrap regression");
        assert_eq!(head["model"], "gpt-test");
        assert_eq!(head["context"], context);
        assert_eq!(head["events"], json!([]));
        assert_eq!(head["pendingApprovals"], json!([]));
        assert_eq!(head["eventsRange"], json!(null));
        assert_eq!(head["eventRevision"], 0);
        assert_eq!(head["historyLoading"], true);

        assert_eq!(page["type"], "task-sync");
        assert_eq!(page["payload"]["reason"], "stream-page");
        assert_eq!(page["payload"]["revision"], 7);
        let detail = &page["payload"]["detail"];
        assert_eq!(detail["eventRevision"], 11);
        assert_eq!(detail["historyLoading"], false);
        assert_eq!(detail["events"][0]["type"], "assistant_message");
        assert_eq!(
            detail["events"][0]["summary"],
            "canonical assistant response"
        );
        assert_eq!(detail["context"], context);
    }

    #[test]
    fn a_conversation_not_yet_read_or_unreadable_opens_with_one_message() {
        let mut history_loading = readable_detail("thread-bootstrap");
        history_loading.events.clear();
        history_loading.events_range = None;
        history_loading.history_loading = true;
        let unreadable = Some(ApiError::Agent("no history".to_string()).into_error_body());

        for (detail, error) in [
            (loading_detail("thread-bootstrap", 3, None), None),
            (history_loading, None),
            (readable_detail("thread-bootstrap"), unreadable),
        ] {
            let opening = Vec::from(opening_messages(
                "thread-bootstrap",
                detail.clone(),
                error.clone(),
            ));
            let [DetailLiveEvent::Sync(bootstrap)] = opening.as_slice() else {
                panic!("one bootstrap");
            };
            assert_eq!(bootstrap.reason, "stream-bootstrap");
            assert_eq!(bootstrap.detail.events.len(), detail.events.len());
            assert_eq!(bootstrap.error.is_some(), error.is_some());
        }
    }

    fn readable_detail(thread_id: &str) -> TaskDetailResponse {
        TaskDetailResponse {
            browser_prepared: false,
            preview_count: 0,
            worktree_continuation: None,
            workspace_access: None,
            provider: Some(TaskProvider::Codex),
            task_id: thread_id.to_string(),
            sync_state: TaskSyncState::Ready,
            revision: 7,
            event_revision: 11,
            event_reset_revision: 0,
            event_epoch: None,
            task: Some(TaskRecord {
                bot_id: None,
                id: thread_id.to_string(),
                task_id: thread_id.to_string(),
                conversation_available: true,
                title: "Bootstrap regression".to_string(),
                preview: "canonical assistant response".to_string(),
                thread_status: ThreadStatus::Idle,
                background_work: false,
                background_blocks_archive: false,
                latest_turn_status: Some(TurnStatus::Completed),
                active_turn: None,
                cwd: "/tmp".to_string(),
                cwd_path: None,
                relative_cwd: ".".to_string(),
                worktree: None,
                created_ms: 1,
                updated_ms: 2,
                recency_ms: None,
                last_completed_ms: None,
                last_event_summary: Some("canonical assistant response".to_string()),
                unseen: false,
                claude_config_dir: None,
            }),
            events: vec![task_event_record(
                thread_id,
                "turn-1:assistant-1",
                "assistant_message",
                "canonical assistant response",
                Some(json!({ "text": "canonical assistant response" })),
                2,
            )],
            file_links: Vec::new(),
            events_page: TaskEventsPage { next_cursor: None },
            events_range: Some(TaskEventsRange {
                from: None,
                to: None,
            }),
            pending_approvals: Vec::new(),
            history_loading: false,
            permission_mode: Some("askForApproval".to_string()),
            model: Some("gpt-test".to_string()),
            reasoning_effort: Some("xhigh".to_string()),
            speed: "priority".to_string(),
            context: Some(ContextUsage {
                used_tokens: 32_147,
                window_tokens: 200_000,
            }),
            commands: Vec::new(),
        }
    }

    #[tokio::test]
    async fn older_pages_own_their_span_again_after_the_connection_is_replaced() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-replaced-connection";
        let turns = (0..8)
            .map(|index| {
                let mut turn = long_turn(&format!("turn-{index}"), 20);
                turn["startedAt"] = json!((8 - index) * 10);
                turn["completedAt"] = json!((8 - index) * 10 + 1);
                turn
            })
            .collect::<Vec<_>>();
        let resume = || {
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "cwd": root.path().display().to_string(),
                    "thread": {
                        "id": thread_id, "preview": "Replaced connection",
                        "status": {"type": "idle"},
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0, "updatedAt": 81.0, "turns": []
                    },
                    "initialTurnsPage": {
                        "data": turns, "nextCursor": "older-turns", "backwardsCursor": null
                    }
                }),
            )
        };
        let client = CodexThreadClient::mock(vec![resume(), resume()]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let _first = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();
        let (latest, older) = latest_and_older_page(&state, thread_id).await;
        assert!(latest.events_range.is_some());
        assert!(older.events_range.is_some());

        // The app-server connection is lost and replaced, as the runtime reports it.
        state
            .task_sessions
            .codex_connection_lost(1, "Codex runtime is restarting.".into())
            .await;
        state.task_events.invalidate_continuity(thread_id);
        state
            .task_runtime
            .install_test_client(2, client.clone())
            .await;
        let _second = state
            .task_sessions
            .acquire_viewer(&client.driver(), 2, thread_id)
            .await
            .unwrap();

        let (replaced_latest, replaced_older) = latest_and_older_page(&state, thread_id).await;
        assert_eq!(replaced_latest.events_range, latest.events_range);
        assert_eq!(replaced_older.events_range, older.events_range);
        assert_eq!(event_ids(&replaced_older), event_ids(&older));
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume", "thread/resume"],
            "the replacement's own page is the only read"
        );
    }

    #[tokio::test]
    async fn a_turn_attached_mid_run_owns_its_span_once_its_completed_history_is_read() {
        const EARLIER_ANSWER: &str = "Read the embedding examples.";
        const LATER_ANSWER: &str = "Checked the embedding examples.";
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-attached-mid-run";
        let cwd = root.path().display().to_string();

        let resume = |status: &str, completed_at: serde_json::Value, answers: &[(&str, &str)]| {
            let mut items = vec![json!({
                "id": "turn-attached-prompt",
                "type": "userMessage",
                "content": [{ "type": "text", "text": "Run the embedding examples" }]
            })];
            items.extend(answers.iter().map(|(id, text)| {
                json!({ "id": id, "type": "agentMessage", "text": text, "phase": "final" })
            }));
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "cwd": cwd,
                    "thread": {
                        "id": thread_id, "preview": "Attached mid-run", "status": {"type": "idle"},
                        "cwd": cwd, "createdAt": 1.0, "updatedAt": 3.0, "turns": []
                    },
                    "initialTurnsPage": {
                        "data": [{
                            "id": "turn-attached", "items": items, "itemsView": "full",
                            "status": status, "startedAt": 1.0, "completedAt": completed_at
                        }],
                        "nextCursor": null, "backwardsCursor": null
                    }
                }),
            )
        };

        let client = CodexThreadClient::mock(vec![
            resume(
                "inProgress",
                serde_json::Value::Null,
                &[("item-1", EARLIER_ANSWER)],
            ),
            resume(
                "completed",
                json!(3.0),
                &[("item-1", EARLIER_ANSWER), ("item-2", LATER_ANSWER)],
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();
        let mut task_events = state.task_events.subscribe();
        state.task_runtime.spawn_test_bridge(client.clone(), 1);

        // Legacy history lists this live `msg_live` answer as `item-2`.
        client.mock_publish_event(CodexRuntimeEvent::Notification(
            CodexNotification::ItemCompleted {
                thread_id: thread_id.to_string(),
                turn_id: "turn-attached".to_string(),
                item: json!({
                    "id": "msg_live", "type": "agentMessage", "text": LATER_ANSWER, "phase": "final"
                }),
                completed_at_ms: 2_500,
            },
        ));
        client.mock_publish_event(CodexRuntimeEvent::Notification(
            CodexNotification::TurnCompleted {
                thread_id: thread_id.to_string(),
                turn: serde_json::from_value(json!({
                    "id": "turn-attached", "status": "completed", "startedAt": 1.0, "completedAt": 3.0
                }))
                .unwrap(),
            },
        ));
        let (mut live_answer, mut turn_end) = (false, false);
        while !(live_answer && turn_end) {
            let event = tokio::time::timeout(Duration::from_secs(1), task_events.recv())
                .await
                .expect("the live reports reach the conversation")
                .expect("Task event channel remains open")
                .event;
            live_answer |= event.id.ends_with(":msg_live");
            turn_end |= event.event_type == "turn_completed";
        }
        state
            .task_sessions
            .refresh_subscription(&client.driver(), 1, thread_id)
            .await
            .unwrap();

        let refresh = test_task_detail(state.clone(), thread_id.into(), None)
            .await
            .unwrap()
            .0;
        assert!(
            refresh.events_range.is_some(),
            "the completed turn's history owns its span again"
        );
        let history_copy = format!("{thread_id}:turn-attached:item-2");
        let later_answers = refresh
            .events
            .iter()
            .filter(|event| {
                event
                    .payload
                    .as_ref()
                    .is_some_and(|payload| payload["text"] == LATER_ANSWER)
            })
            .map(|event| event.id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(
            later_answers,
            [history_copy.as_str()],
            "the history copy replaces the live copy it lists under its own id"
        );
    }

    #[tokio::test]
    async fn a_turn_already_running_at_resume_keeps_paging_its_earlier_events() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-resumed-mid-turn";
        let mut running = long_turn("turn-running", 120);
        running["status"] = json!("inProgress");
        running["completedAt"] = serde_json::Value::Null;
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": root.path().display().to_string(),
                "thread": {
                    "id": thread_id, "preview": "Resumed mid-turn",
                    "status": {"type": "idle"},
                    "cwd": root.path().display().to_string(),
                    "createdAt": 1.0, "updatedAt": 2.0, "turns": []
                },
                "initialTurnsPage": {
                    "data": [running], "nextCursor": null, "backwardsCursor": null
                }
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();

        // The app-server keeps reporting the running turn after the resume read.
        state.task_events.publish_provider_lifecycle(
            task_event_record(
                thread_id,
                "turn-running:live-1",
                "command_execution",
                "live step",
                Some(json!({
                    "turnId": "turn-running", "itemId": "live-1", "command": "echo live"
                })),
                3,
            ),
            7,
        );

        let (latest, older) = latest_and_older_page(&state, thread_id).await;
        assert!(latest.events_range.is_some());
        assert!(
            older.events_range.is_some(),
            "the earlier events of the running turn own their span"
        );
        assert!(
            older
                .events
                .iter()
                .all(|event| task_event_turn_id(event) == Some("turn-running"))
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume"],
            "paging the running turn reads nothing more"
        );
    }

    async fn latest_and_older_page(
        state: &TaskState,
        thread_id: &str,
    ) -> (TaskDetailResponse, TaskDetailResponse) {
        let latest = test_task_detail(state.clone(), thread_id.to_string(), None)
            .await
            .expect("latest page loads")
            .0;
        let cursor = latest.events_page.next_cursor.clone();
        assert!(
            TaskDetailCursor::decode(cursor.as_deref().unwrap())
                .before
                .is_some(),
            "the latest page is bounded inside its own turns"
        );
        let older = test_task_detail(state.clone(), thread_id.to_string(), cursor)
            .await
            .expect("older page loads")
            .0;
        (latest, older)
    }

    fn event_ids(detail: &TaskDetailResponse) -> Vec<String> {
        detail.events.iter().map(|event| event.id.clone()).collect()
    }
}

#[cfg(test)]
mod serialization_tests {
    use serde_json::Value as JsonValue;

    use super::*;

    #[test]
    fn loading_detail_serializes_without_a_synthetic_task() {
        let detail = loading_detail("thread-loading", 7, None);
        let value = serde_json::to_value(detail).unwrap();
        assert_eq!(value["taskId"], "thread-loading");
        assert_eq!(value["syncState"], "loading");
        assert_eq!(value["eventRevision"], 0);
        assert_eq!(value["task"], JsonValue::Null);
        assert_eq!(value["eventsRange"], JsonValue::Null);
    }
}

#[cfg(test)]
mod continuity_tests {
    use crate::app::{auth::VerifiedDevice, live_updates};
    use std::time::Duration;

    use axum::{Extension, body::Body, http::Request};
    use futures_util::StreamExt;
    use serde_json::json;
    use tower::ServiceExt;

    use super::{
        DetailLiveEvent, TaskDetailPublication, TaskDetailState, TaskDetailSync, loading_detail,
    };
    use crate::{
        agent::{
            TurnPage,
            codex::{CodexThreadClient, MockCodexResponse, TurnsPage},
        },
        app::tasks::{
            TaskLiveSource, TaskState,
            events::task_event_record,
            test_support::{manage_test_thread, resumed_task, task_state_with_codex_client},
        },
        fs::RootedFs,
        watch::WatchHub,
    };

    #[derive(Clone, Copy)]
    enum Overflow {
        Events,
        Snapshots,
    }

    // No socket timing or provider process is involved. Stop polling one actual
    // Detail stream, overrun exactly one broadcast receiver with other Tasks'
    // traffic, and then resume it. The shared cache still knows the missing turn.
    async fn assert_lag_recovers_in_place(overflow: Overflow) {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-slow-viewer";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task(thread_id, root.path()),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();

        let mut slow = state.detail.stream(thread_id).await.unwrap();
        assert!(matches!(
            slow.next().await,
            Some(DetailLiveEvent::Sync(sync)) if sync.reason == "stream-bootstrap"
        ));
        assert!(matches!(
            slow.next().await,
            Some(DetailLiveEvent::Sync(sync)) if sync.reason == "stream-page"
        ));

        let snapshot = state.task_sessions.snapshot(thread_id).await.unwrap();
        let conversation = snapshot.conversation.as_ref().unwrap();
        let missing = task_event_record(
            thread_id,
            "turn-2:answer",
            "assistant_message",
            "Answer for turn 2",
            Some(json!({
                "turnId": "turn-2", "itemId": "answer-2",
                "text": "Answer for turn 2", "phase": "final"
            })),
            2_000,
        );
        match overflow {
            Overflow::Events => {
                state.task_events.publish_provider_lifecycle(missing, 2);
                // TaskEvents' shared queue holds 256 publications. An unrelated
                // busy Task can overrun a slow receiver even for a short turn.
                for index in 0..512 {
                    state.task_events.publish_provider_lifecycle(
                        task_event_record(
                            "other-task",
                            &format!("noise-{index}"),
                            "reasoning",
                            "Other task activity",
                            None,
                            2_001 + index,
                        ),
                        3 + index,
                    );
                }
            }
            Overflow::Snapshots => {
                // Canonical history can discover an unseen turn without replaying
                // its live deltas. Only its full Detail publication is queued.
                let page: TurnsPage = serde_json::from_value(json!({
                    "data": [{
                        "id": "turn-2", "status": "completed",
                        "startedAt": 2.0, "completedAt": 3.0,
                        "items": [{
                            "type": "agentMessage", "id": "answer-2",
                            "text": "Answer for turn 2", "phase": "final_answer"
                        }]
                    }],
                    "nextCursor": null, "backwardsCursor": null
                }))
                .unwrap();
                state.task_events.accept_history_page(
                    conversation,
                    &TurnPage::from(&page),
                    snapshot.revision,
                    None,
                );
                let (detail, _) = state.detail.cached(thread_id).await.unwrap();
                assert!(detail.events.iter().any(|event| {
                    event
                        .payload
                        .as_ref()
                        .is_some_and(|payload| payload["turnId"] == "turn-2")
                }));
                state
                    .task_sync
                    .publish(TaskDetailPublication::Sync(Box::new(TaskDetailSync {
                        task_id: thread_id.into(),
                        revision: detail.revision,
                        detail,
                        reason: "app-server-notification",
                        error: None,
                    })));
                // TaskSync's shared queue holds 64 snapshots.
                for revision in 1..=128 {
                    state
                        .task_sync
                        .publish(TaskDetailPublication::Sync(Box::new(TaskDetailSync {
                            task_id: "other-task".into(),
                            revision,
                            detail: loading_detail("other-task", revision, None),
                            reason: "app-server-notification",
                            error: None,
                        })));
                }
            }
        }

        // Release the setup demand: the stalled stream is the only viewer.
        drop(viewer);
        tokio::time::timeout(Duration::from_secs(1), async {
            while state
                .task_sessions
                .snapshot(thread_id)
                .await
                .unwrap()
                .viewer_leases
                != 1
            {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        let recovery = tokio::time::timeout(Duration::from_secs(1), slow.next())
            .await
            .expect("lag recovery must not hang");
        let Some(DetailLiveEvent::Sync(sync)) = recovery else {
            panic!("lag recovery must retain the viewer and deliver a cached snapshot");
        };
        assert_eq!(sync.reason, "stream-recovery");
        assert_missing_turn(&sync);
        assert_eq!(
            state
                .task_sessions
                .snapshot(thread_id)
                .await
                .unwrap()
                .viewer_leases,
            1
        );

        // The replacement receivers remain subscribed after snapshot capture.
        state.task_events.publish_provider_lifecycle(
            task_event_record(
                "other-task",
                "ignored",
                "reasoning",
                "Other task",
                None,
                3_900,
            ),
            599,
        );
        state.task_events.publish_provider_lifecycle(
            task_event_record(
                thread_id,
                "turn-3:answer",
                "assistant_message",
                "Answer for turn 3",
                Some(json!({
                    "turnId": "turn-3", "itemId": "answer-3",
                    "text": "Answer for turn 3", "phase": "final"
                })),
                4_000,
            ),
            600,
        );
        let follow_up = tokio::time::timeout(Duration::from_secs(1), slow.next())
            .await
            .expect("the same stream must keep delivering events");
        assert!(matches!(follow_up, Some(DetailLiveEvent::Event(event))
            if event.event.id == format!("{thread_id}:turn-3:answer")));
        let (detail, _) = state.detail.cached(thread_id).await.unwrap();
        state
            .task_sync
            .publish(TaskDetailPublication::Sync(Box::new(TaskDetailSync {
                task_id: thread_id.into(),
                revision: detail.revision,
                detail,
                reason: "app-server-notification",
                error: None,
            })));
        let normal_sync = tokio::time::timeout(Duration::from_secs(1), slow.next())
            .await
            .unwrap();
        assert!(matches!(normal_sync, Some(DetailLiveEvent::Sync(sync))
            if sync.reason == "app-server-notification"));

        // A change beside the conversation reaches the viewer as the Task
        // state alone, and only for its own Task.
        let (detail, _) = state.detail.cached(thread_id).await.unwrap();
        let revision = detail.revision;
        let mut other = loading_detail("other-task", revision, None);
        other.task = detail.task.clone();
        state
            .task_sync
            .publish(TaskDetailPublication::State(Box::new(TaskDetailState::of(
                other,
            ))));
        let publication = TaskDetailPublication::State(Box::new(TaskDetailState::of(detail)));
        assert_eq!(publication.task_id(), thread_id);
        assert_eq!(publication.revision(), revision);
        assert!(publication.task().is_some());
        state.task_sync.publish(publication);
        let state_update = tokio::time::timeout(Duration::from_secs(1), slow.next())
            .await
            .unwrap();
        assert!(matches!(state_update, Some(DetailLiveEvent::State(update))
            if update.task_id == thread_id && update.task.is_some()));
        assert_no_history_reread(&client).await;
    }

    fn assert_missing_turn(sync: &TaskDetailSync) {
        assert!(
            sync.detail.events.iter().any(|event| {
                event
                    .payload
                    .as_ref()
                    .is_some_and(|payload| payload["turnId"] == "turn-2")
            }),
            "lag recovery must include the missing turn"
        );
    }

    async fn assert_no_history_reread(client: &CodexThreadClient) {
        let requests = client.mock_requests().await;
        assert_eq!(
            requests
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume"],
            "a viewer gap with retained server history must not repeat thread/resume or call thread/turns/list"
        );
    }

    async fn assert_cached_reconnect(state: &TaskState, thread_id: &str) {
        let mut stream = state.detail.stream(thread_id).await.unwrap();
        let Some(DetailLiveEvent::Sync(bootstrap)) = stream.next().await else {
            panic!("a replacement viewer must receive a bootstrap");
        };
        // The bootstrap is the Task beside its conversation; the page follows.
        assert_eq!(bootstrap.reason, "stream-bootstrap");
        assert!(bootstrap.error.is_none());
        let head = &bootstrap.detail;
        assert_eq!(head.task.as_ref().unwrap().task_id, thread_id);
        assert!(head.events.is_empty() && head.pending_approvals.is_empty());
        assert!(head.events_range.is_none() && head.events_page.next_cursor.is_none());
        assert_eq!(head.event_revision, 0);
        assert!(head.history_loading);

        let Some(DetailLiveEvent::Sync(page)) = stream.next().await else {
            panic!("the page must follow the bootstrap");
        };
        assert_eq!(page.reason, "stream-page");
        assert_eq!(page.revision, bootstrap.revision);
        assert!(!page.detail.history_loading);
        assert!(page.detail.event_revision > 0);
        assert_missing_turn(&page);

        // Await the canonical bootstrap path too: checking just the first cached
        // frame would miss an unnecessary provider read in its background work.
        state
            .detail
            .bootstrap(thread_id, bootstrap.revision, 0)
            .await;
    }

    #[tokio::test]
    async fn event_queue_overflow_recovers_the_only_viewer_in_place() {
        assert_lag_recovers_in_place(Overflow::Events).await;
    }

    #[tokio::test]
    async fn snapshot_queue_overflow_recovers_the_only_viewer_in_place() {
        assert_lag_recovers_in_place(Overflow::Snapshots).await;
    }

    #[tokio::test]
    async fn reconnecting_viewers_reuse_retained_history_without_provider_reads() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-cached-reconnect";
        let mut resume = resumed_task(thread_id, root.path());
        resume["initialTurnsPage"]["data"] = json!([{
            "id": "turn-2", "status": "completed",
            "startedAt": 2.0, "completedAt": 3.0,
            "items": [{
                "type": "agentMessage", "id": "answer-2",
                "text": "Answer for turn 2", "phase": "final_answer"
            }]
        }]);
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/resume", resume)]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        // Another device keeps the provider subscription alive while this viewer
        // repeatedly reconnects. Only the browser's delivery lifetime changes.
        let _other_viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();

        for _ in 0..3 {
            assert_cached_reconnect(&state, thread_id).await;
            assert_no_history_reread(&client).await;
        }
    }

    #[tokio::test]
    async fn a_task_reopened_after_its_last_viewer_left_reuses_retained_history() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-retained-reopen";
        let mut resume = resumed_task(thread_id, root.path());
        resume["initialTurnsPage"]["data"] = json!([{
            "id": "turn-2", "status": "completed",
            "startedAt": 2.0, "completedAt": 3.0,
            "items": [{
                "type": "agentMessage", "id": "answer-2",
                "text": "Answer for turn 2", "phase": "final_answer"
            }]
        }]);
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/resume", resume)]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        drop(
            state
                .task_sessions
                .acquire_viewer(&client.driver(), 1, thread_id)
                .await
                .unwrap(),
        );

        for _ in 0..3 {
            // Back on the Task a little later, as after looking at another one.
            tokio::time::sleep(Duration::from_millis(300)).await;
            assert_cached_reconnect(&state, thread_id).await;
            assert_no_history_reread(&client).await;
        }
    }

    #[tokio::test]
    async fn detail_eof_notifies_the_live_gateway_without_closing_it() {
        assert_gateway_delivery(false).await;
    }

    #[tokio::test]
    async fn lag_recovery_and_follow_up_cross_the_same_http_gateway() {
        assert_gateway_delivery(true).await;
    }

    async fn assert_gateway_delivery(recover: bool) {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-detail-eof";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task(thread_id, root.path()),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();

        // Give the real gateway its own lifetime so ending the Task source cannot
        // accidentally pass by shutting down the entire physical connection.
        let (gateway_shutdown, _) = tokio::sync::broadcast::channel(1);
        let app = live_updates::router(
            TaskLiveSource::new(&state),
            WatchHub::new(state.fs.clone(), gateway_shutdown.clone()),
            tokio::sync::watch::channel(None).1,
            gateway_shutdown.clone(),
        )
        .layer(Extension(VerifiedDevice::fixture()));
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/live")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let mut frames = Box::pin(response.into_body().into_data_stream().filter_map(
            |frame| async move {
                let frame = frame.unwrap();
                let text = std::str::from_utf8(&frame).unwrap();
                text.lines()
                    .find_map(|line| line.strip_prefix("data: "))
                    .map(|data| serde_json::from_str::<serde_json::Value>(data).unwrap())
            },
        ));
        let ready = frames.next().await.unwrap();
        let connection_id = ready["connectionId"].as_str().unwrap();

        let accepted = app
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/live/{connection_id}/subscriptions"))
                    .header("host", "localhost:5178")
                    .header("origin", "http://localhost:5178")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "controlRevision": 1, "taskList": null,
                            "taskDetail": {"generation": 7, "taskId": thread_id},
                            "watches": []
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(accepted.status(), axum::http::StatusCode::NO_CONTENT);
        tokio::time::timeout(Duration::from_secs(1), async {
            let mut reasons = Vec::new();
            while reasons.last() != Some(&"stream-page".to_string()) {
                let frame = frames.next().await.expect("gateway remains open");
                if frame["type"] == "task-sync" {
                    reasons.push(frame["payload"]["reason"].as_str().unwrap().to_string());
                }
            }
            assert_eq!(reasons, ["stream-bootstrap", "stream-page"]);
        })
        .await
        .expect("the real gateway must forward the bootstrap and then the page");

        if recover {
            // No await in this burst: on the current-thread test runtime the
            // actual gateway producer cannot drain its receiver before overflow.
            state.task_events.publish_provider_lifecycle(task_event_record(
                thread_id, "turn-2:answer", "assistant_message", "Answer for turn 2",
                Some(json!({"turnId": "turn-2", "itemId": "answer-2", "text": "Answer for turn 2"})), 2_000,
            ), 2);
            for index in 0..512 {
                state.task_events.publish_provider_lifecycle(
                    task_event_record(
                        "other-task",
                        &format!("noise-{index}"),
                        "reasoning",
                        "noise",
                        None,
                        3_000 + index,
                    ),
                    3 + index,
                );
            }

            tokio::time::timeout(Duration::from_secs(1), async {
                loop {
                    let frame = frames.next().await.expect("gateway remains open");
                    if frame["type"] == "task-sync"
                        && frame["payload"]["reason"] == "stream-recovery"
                    {
                        assert_eq!(frame["generation"], 7);
                        assert!(
                            frame["payload"]["detail"]["events"]
                                .as_array()
                                .unwrap()
                                .iter()
                                .any(|event| event["payload"]["turnId"] == "turn-2")
                        );
                        break;
                    }
                }
            })
            .await
            .expect("cached recovery must cross the actual HTTP body");

            state.task_events.publish_provider_lifecycle(task_event_record(
                thread_id, "turn-3:answer", "assistant_message", "Answer for turn 3",
                Some(json!({"turnId": "turn-3", "itemId": "answer-3", "text": "Answer for turn 3"})), 4_000,
            ), 600);
            tokio::time::timeout(Duration::from_secs(1), async {
                loop {
                    let frame = frames.next().await.expect("same gateway remains open");
                    if frame["type"] == "task-event" {
                        assert_eq!(frame["generation"], 7);
                        assert_eq!(frame["payload"]["event"]["payload"]["turnId"], "turn-3");
                        assert_eq!(frame["payload"]["event"]["scope"], "history");
                        break;
                    }
                }
            })
            .await
            .expect("follow-up must use the recovered channel");
            assert_no_history_reread(&client).await;
            return;
        }

        state.shutdown.send(()).unwrap();
        let error = tokio::time::timeout(Duration::from_secs(1), frames.next())
            .await
            .expect(
                "Detail EOF was hidden by the live gateway; the browser received no retry signal",
            )
            .expect("Detail EOF must leave the shared physical gateway available");
        assert_eq!(error["channel"], "task-detail");
        assert_eq!(error["generation"], 7);
        assert_eq!(error["type"], "channel-error");
        assert_no_history_reread(&client).await;
    }
}
