//! What Caffold knows about a Task while somebody is watching it.
//!
//! The agent owns the conversation. Caffold owns watching it, and watching
//! carries costs and races the agent knows nothing about. They live here.
//!
//! **Who needs the subscription.** Viewers and in-flight requests own separate
//! scoped leases. Provider observations own the runtime lease. A subscription
//! may close when all three are absent. A short handoff grace reuses an idle
//! subscription between requests; expiry never makes a conversation unusable.
//!
//! **How much a reader has already seen.** Every change advances a revision, so
//! a reader holding an older one can be handed a whole snapshot instead of a
//! stream of changes it cannot place. Status and title carry revisions of their
//! own, because a reader watching only the badge should not redraw for every
//! item the agent writes.
//!
//! **Which connection said it.** A connection is replaced on restart, crash, or
//! upgrade. An answer from the previous one must not overwrite what its
//! replacement established, so a change carries the generation it came from and
//! is dropped once the session has moved past it.
//!
//! **A slow read against a live stream.** Re-reading a conversation takes long
//! enough that the agent reports more work while the read is in flight. The
//! revision at the moment the read began settles which of the two is stale.
//!
//! None of that belongs to one agent. A Claude Task is watched by the same
//! viewers, read by the same browser, and cut off by the same restarts. What
//! does belong to an agent is the three questions this asks one: open a
//! conversation, read an older page of its turns, stop watching.
//!
//! This is not where a Task is kept — that is `task_store` — and not what a
//! Task has said — that is `events`. It lives for as long as the process does.

mod control;
mod metadata;
mod prompt;
mod reconciliation;
mod recovery;
mod session_events;
mod subscription;
mod turns;

use crate::agent::BackgroundWork;
use std::{
    collections::HashMap,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use tokio::{sync::Mutex as AsyncMutex, time::Instant};

use control::SubscriptionTransition;

use super::events::TaskEvents;
use crate::agent::{
    AgentCommand, AgentError, ContextUsage, Conversation, Driver, NORMAL_SPEED, ThreadStatus,
    TurnPage, TurnState,
};

pub(super) const INITIAL_TURNS_PAGE_SIZE: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) enum SessionLifecycle {
    Unloaded,
    Subscribing,
    Subscribed,
    Unsubscribing,
    Error,
}

#[derive(Debug, Clone)]
pub(in crate::app::tasks) struct SessionSnapshot {
    pub(in crate::app::tasks) lifecycle: SessionLifecycle,
    pub(in crate::app::tasks) conversation: Option<Conversation>,
    pub(in crate::app::tasks) turns_page: Option<SessionTurnPage>,
    pub(in crate::app::tasks) active_turn_id: Option<String>,
    pub(in crate::app::tasks) active_turn_cwd: Option<String>,
    pub(in crate::app::tasks) viewer_leases: usize,
    #[allow(dead_code)]
    pub(in crate::app::tasks) runtime_lease: bool,
    pub(in crate::app::tasks) generation: u64,
    pub(in crate::app::tasks) revision: u64,
    /// Revision at creation or at the start of the latest provider history
    /// read. A prompt can populate `turns_page` before either is observed.
    pub(in crate::app::tasks) history_base_revision: Option<u64>,
    #[allow(dead_code)]
    pub(in crate::app::tasks) last_sync_ms: Option<u64>,
    pub(in crate::app::tasks) last_error: Option<String>,
    pub(in crate::app::tasks) permission_mode: Option<String>,
    pub(in crate::app::tasks) model: Option<String>,
    pub(in crate::app::tasks) reasoning_effort: Option<String>,
    pub(in crate::app::tasks) speed: String,
    pub(in crate::app::tasks) context: Option<ContextUsage>,
    pub(in crate::app::tasks) commands: Vec<AgentCommand>,
}

/// Canonical lifecycle metadata from the latest turn read. Conversation items
/// are held only by TaskEvents; this page cannot replace their membership.
#[derive(Debug, Clone, Default, PartialEq)]
pub(in crate::app::tasks) struct SessionTurnPage {
    pub(in crate::app::tasks) turns: Vec<TurnState>,
    pub(in crate::app::tasks) next_cursor: Option<String>,
    pub(in crate::app::tasks) backwards_cursor: Option<String>,
}

impl From<&TurnPage> for SessionTurnPage {
    fn from(page: &TurnPage) -> Self {
        Self {
            turns: page.turns.iter().map(TurnState::from).collect(),
            next_cursor: page.next_cursor.clone(),
            backwards_cursor: page.backwards_cursor.clone(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(in crate::app::tasks) struct SessionEventOutcome {
    /// Whether this connection generation was allowed to speak for the session.
    pub(in crate::app::tasks) accepted: bool,
    /// Revision assigned to a report that advanced reader-visible session state.
    pub(in crate::app::tasks) revision: Option<u64>,
    pub(in crate::app::tasks) canonical_state_changed: bool,
    pub(in crate::app::tasks) terminal: Option<TerminalTurnApplyOutcome>,
    /// The final answer already observed when a current turn completed.
    pub(in crate::app::tasks) completed_answer: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::app::tasks) struct TerminalTurnApplyOutcome {
    /// True only when this event first terminates the current in-progress turn.
    pub(in crate::app::tasks) first_current_transition: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::app::tasks) struct ConversationSettings {
    pub(in crate::app::tasks) permission_mode: Option<String>,
    pub(in crate::app::tasks) model: Option<String>,
    pub(in crate::app::tasks) reasoning_effort: Option<String>,
    pub(in crate::app::tasks) speed: String,
}

impl Default for ConversationSettings {
    fn default() -> Self {
        Self {
            permission_mode: None,
            model: None,
            reasoning_effort: None,
            speed: NORMAL_SPEED.to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct SessionDiagnostics {
    pub(in crate::app::tasks) task_id: String,
    pub(in crate::app::tasks) lifecycle: SessionLifecycle,
    pub(in crate::app::tasks) viewer_leases: usize,
    pub(in crate::app::tasks) request_leases: usize,
    pub(in crate::app::tasks) runtime_lease: bool,
    pub(in crate::app::tasks) generation: u64,
    pub(in crate::app::tasks) revision: u64,
    pub(in crate::app::tasks) last_sync_ms: Option<u64>,
    pub(in crate::app::tasks) last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct SessionsDiagnostics {
    pub(in crate::app::tasks) tracked_sessions: usize,
    pub(in crate::app::tasks) subscribed_sessions: usize,
    pub(in crate::app::tasks) viewer_leases: usize,
    pub(in crate::app::tasks) request_leases: usize,
    pub(in crate::app::tasks) runtime_leases: usize,
    pub(in crate::app::tasks) active_sessions: Vec<SessionDiagnostics>,
}

#[derive(Debug, Clone)]
pub(in crate::app::tasks) enum PromptTarget {
    Start { cwd: String },
    Steer { turn_id: String },
}

#[derive(Clone, Default)]
pub(in crate::app) struct TaskSessions {
    entries: Arc<AsyncMutex<HashMap<String, Arc<SessionEntry>>>>,
    events: TaskEvents,
}

/// Which agent a session is run by, as against how it is reached.
///
/// Leases and generations say a Task is being watched and how recently; neither
/// says whose it is. Codex serves every thread it has from one connection and
/// counts them, so both are answers about Codex — and a Claude session, which
/// is its own process on its own connection, has to be told apart from them
/// rather than swept along.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionAgent {
    Codex,
    Claude,
    Grok,
    Antigravity,
    Goose,
    Copilot,
    Muse,
}

impl From<&Driver> for SessionAgent {
    fn from(driver: &Driver) -> Self {
        match driver {
            Driver::Codex(_) => Self::Codex,
            Driver::Claude(_) => Self::Claude,
            Driver::Grok(_) => Self::Grok,
            Driver::Antigravity(_) => Self::Antigravity,
            Driver::Goose(_) => Self::Goose,
            Driver::Copilot(_) => Self::Copilot,
            Driver::Muse(_) => Self::Muse,
        }
    }
}

impl SessionState {
    fn has_demand(&self) -> bool {
        self.viewer_leases > 0
            || self.request_leases > 0
            || self.runtime_lease
            // The navigator gets Muse's badge from this subscription. Keep it
            // current even after the last viewer leaves an otherwise idle Task.
            || self.conversation.as_ref().is_some_and(|c| c.background_work.requires_subscription())
    }

    /// Record the connection this session is now being watched on.
    fn on_connection(&mut self, driver: &Driver, generation: u64) {
        if self.lifecycle == SessionLifecycle::Subscribing || self.generation != generation {
            self.observation_epoch = self.observation_epoch.saturating_add(1);
        }
        self.generation = generation;
        self.agent = Some(SessionAgent::from(driver));
    }

    /// Whether a Codex connection speaks for this session.
    fn is_codex(&self) -> bool {
        self.agent == Some(SessionAgent::Codex)
    }

    fn same_observation(&self, generation: u64, epoch: u64) -> bool {
        self.generation == generation && self.observation_epoch == epoch
    }

    fn withdraw_history(&mut self, task_id: &str) {
        self.observation_epoch = self.observation_epoch.saturating_add(1);
        self.history_base_revision = None;
        self.events.invalidate_continuity(task_id);
    }
}

struct SessionEntry {
    history_reads: turns::HistoryReads,
    state: AsyncMutex<SessionState>,
    operation: AsyncMutex<()>,
    /// Provider mutations that must not cross for one conversation.
    ///
    /// Resuming a subscription is an internal observation operation. A prompt
    /// and a fork are different: if they overlap, an idle source can become
    /// active between the fork precondition read and `thread/fork`. This lock is
    /// held through the provider mutation, while the narrower `operation` lock
    /// continues to serialize subscription work inside the session owner.
    mutation: Arc<AsyncMutex<()>>,
}

struct SessionState {
    lifecycle: SessionLifecycle,
    /// What the agent last said this conversation is, in Caffold's shape.
    ///
    /// Its turns are not the history: the agent reports the conversation and a
    /// page of its turns as two answers, and `turns_page` is the second.
    conversation: Option<Conversation>,
    turns_page: Option<SessionTurnPage>,
    events: TaskEvents,
    active_turn_id: Option<String>,
    active_turn_cwd: Option<String>,
    terminal_candidate_turn_id: Option<String>,
    viewer_leases: usize,
    request_leases: usize,
    /// Keep the subscription until then after the last demand ends, so
    /// demand that returns before it reuses what is held.
    retained_until: Option<Instant>,
    runtime_lease: bool,
    /// The agent this session is being watched through, kept so the last
    /// viewer to leave can say so without being handed one.
    driver: Option<Driver>,
    /// Which agent runs this session.
    ///
    /// Kept apart from `driver` because a driver is dropped the moment a
    /// connection goes away, and this outlives that. What may sweep a session —
    /// a Codex connection lost, a Codex connection coming back — turns on the
    /// answer, and asking it of a driver that has just been dropped would
    /// answer nothing about every session that most needs it.
    agent: Option<SessionAgent>,
    generation: u64,
    /// Distinguishes reads across detach/reattach even if the provider generation is unchanged.
    observation_epoch: u64,
    revision: u64,
    /// Creation or read-start revision of the current history baseline.
    history_base_revision: Option<u64>,
    status_revision: u64,
    name_revision: u64,
    pending_thread_status: Option<ThreadStatus>,
    /// Background work reported before the conversation was read, held like
    /// `pending_thread_status` and moved with the status.
    pending_background_work: Option<BackgroundWork>,
    last_sync_ms: Option<u64>,
    last_error: Option<AgentError>,
    /// Detail requests already waiting on the same open share its failure.
    /// A later visit can try again, even on the same connection.
    failed_opens: u64,
    permission_mode: Option<String>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    speed: String,
    /// What the agent last said its context holds, until it says again.
    context: Option<ContextUsage>,
    /// The commands the agent last said it offers, until it says again.
    commands: Vec<AgentCommand>,
}

impl Default for SessionState {
    fn default() -> Self {
        Self {
            lifecycle: SessionLifecycle::Unloaded,
            agent: None,
            conversation: None,
            turns_page: None,
            events: TaskEvents::default(),
            active_turn_id: None,
            active_turn_cwd: None,
            terminal_candidate_turn_id: None,
            viewer_leases: 0,
            request_leases: 0,
            retained_until: None,
            runtime_lease: false,
            driver: None,
            generation: 0,
            observation_epoch: 0,
            revision: 0,
            history_base_revision: None,
            status_revision: 0,
            name_revision: 0,
            pending_thread_status: None,
            pending_background_work: None,
            last_sync_ms: None,
            last_error: None,
            failed_opens: 0,
            permission_mode: None,
            model: None,
            reasoning_effort: None,
            speed: NORMAL_SPEED.to_string(),
            context: None,
            commands: Vec::new(),
        }
    }
}

pub(in crate::app::tasks) struct ViewerLease {
    sessions: TaskSessions,
    thread_id: String,
    entry: Arc<SessionEntry>,
}

/// Demand owned by one backend request, independent of provider activity.
pub(in crate::app::tasks) struct RequestLease {
    sessions: TaskSessions,
    thread_id: String,
    entry: Arc<SessionEntry>,
}

impl TaskSessions {
    pub(in crate::app::tasks) fn new(events: TaskEvents) -> Self {
        Self {
            events,
            ..Self::default()
        }
    }

    pub(in crate::app::tasks) async fn diagnostics(&self) -> SessionsDiagnostics {
        let entries = self
            .entries
            .lock()
            .await
            .iter()
            .map(|(task_id, entry)| (task_id.clone(), entry.clone()))
            .collect::<Vec<_>>();

        let mut subscribed_sessions = 0;
        let mut viewer_leases = 0;
        let mut request_leases = 0;
        let mut runtime_leases = 0;
        let mut active_sessions = Vec::new();

        for (task_id, entry) in &entries {
            let state = entry.state.lock().await;
            if state.lifecycle == SessionLifecycle::Subscribed {
                subscribed_sessions += 1;
            }
            viewer_leases += state.viewer_leases;
            request_leases += state.request_leases;
            runtime_leases += usize::from(state.runtime_lease);
            if state.has_demand()
                || matches!(
                    state.lifecycle,
                    SessionLifecycle::Subscribing
                        | SessionLifecycle::Unsubscribing
                        | SessionLifecycle::Error
                )
            {
                active_sessions.push(SessionDiagnostics {
                    task_id: task_id.clone(),
                    lifecycle: state.lifecycle,
                    viewer_leases: state.viewer_leases,
                    request_leases: state.request_leases,
                    runtime_lease: state.runtime_lease,
                    generation: state.generation,
                    revision: state.revision,
                    last_sync_ms: state.last_sync_ms,
                    last_error: state.last_error.as_ref().map(ToString::to_string),
                });
            }
        }
        active_sessions.sort_by(|left, right| left.task_id.cmp(&right.task_id));

        SessionsDiagnostics {
            tracked_sessions: entries.len(),
            subscribed_sessions,
            viewer_leases,
            request_leases,
            runtime_leases,
            active_sessions,
        }
    }

    pub(in crate::app::tasks) async fn snapshot(&self, task_id: &str) -> Option<SessionSnapshot> {
        let entry = self.existing_entry(task_id).await?;
        let state = entry.state.lock().await;
        Some(snapshot(&state))
    }

    /// Advance the revision for Caffold-owned metadata beside the conversation.
    /// A loading session's first readable snapshot includes that metadata.
    pub(in crate::app::tasks) async fn record_local_state_change(
        &self,
        task_id: &str,
    ) -> Option<SessionSnapshot> {
        let entry = self.existing_entry(task_id).await?;
        let mut state = entry.state.lock().await;
        state.conversation.as_ref()?;
        state.revision = state.revision.saturating_add(1);
        Some(snapshot(&state))
    }

    /// Whether the agent says it is working on this Task, with a turn open or
    /// none.
    pub(in crate::app::tasks) async fn working(&self, task_id: &str) -> bool {
        self.snapshot(task_id)
            .await
            .and_then(|snapshot| snapshot.conversation)
            .is_some_and(|conversation| matches!(conversation.status, ThreadStatus::Active { .. }))
    }

    pub(in crate::app::tasks) async fn forget_thread(&self, task_id: &str) {
        let mut entries = self.entries.lock().await;
        if let Some(entry) = entries.remove(task_id) {
            let mut state = entry.state.lock().await;
            state.transition(SubscriptionTransition::Reset);
            state.observation_epoch = state.observation_epoch.saturating_add(1);
            state.driver = None;
        }
        self.events.remove_thread(task_id);
    }

    /// Release an active Task's provider observation while retaining its
    /// mutation lock. Moving a workspace or deleting a bot must not replace
    /// the lock while requests are waiting on it.
    pub(in crate::app::tasks) async fn end_observation(&self, task_id: &str) {
        if let Some(entry) = self.existing_entry(task_id).await {
            let mut state = entry.state.lock().await;
            state.transition(SubscriptionTransition::Reset);
            state.observation_epoch = state.observation_epoch.saturating_add(1);
            state.driver = None;
            state.agent = None;
            state.revision = state.revision.saturating_add(1);
        }
        self.events.remove_thread(task_id);
    }

    pub(in crate::app) async fn reserve_mutation(
        &self,
        task_id: &str,
    ) -> tokio::sync::OwnedMutexGuard<()> {
        self.entry(task_id)
            .await
            .mutation
            .clone()
            .lock_owned()
            .await
    }

    /// Wait for a mutation that overlaps a live report without creating a session.
    pub(in crate::app::tasks) async fn pending_mutation(
        &self,
        task_id: &str,
    ) -> Option<impl Future<Output = ()> + use<>> {
        let entry = self.existing_entry(task_id).await?;
        if entry.mutation.try_lock().is_ok() {
            return None;
        }
        Some(async move { drop(entry.mutation.lock().await) })
    }

    async fn entry(&self, task_id: &str) -> Arc<SessionEntry> {
        let mut entries = self.entries.lock().await;
        entries
            .entry(task_id.to_string())
            .or_insert_with(|| {
                Arc::new(SessionEntry {
                    history_reads: turns::HistoryReads::default(),
                    state: AsyncMutex::new(SessionState {
                        events: self.events.clone(),
                        ..SessionState::default()
                    }),
                    operation: AsyncMutex::new(()),
                    mutation: Arc::new(AsyncMutex::new(())),
                })
            })
            .clone()
    }

    async fn existing_entry(&self, task_id: &str) -> Option<Arc<SessionEntry>> {
        self.entries.lock().await.get(task_id).cloned()
    }
}

fn snapshot(state: &SessionState) -> SessionSnapshot {
    SessionSnapshot {
        lifecycle: state.lifecycle,
        conversation: state.conversation.clone(),
        turns_page: state.turns_page.clone(),
        active_turn_id: state.active_turn_id.clone(),
        active_turn_cwd: state.active_turn_cwd.clone(),
        viewer_leases: state.viewer_leases,
        runtime_lease: state.runtime_lease,
        generation: state.generation,
        revision: state.revision,
        history_base_revision: state.history_base_revision,
        last_sync_ms: state.last_sync_ms,
        last_error: state.last_error.as_ref().map(ToString::to_string),
        permission_mode: state.permission_mode.clone(),
        model: state.model.clone(),
        reasoning_effort: state.reasoning_effort.clone(),
        speed: state.speed.clone(),
        context: state.context,
        commands: state.commands.clone(),
    }
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis() as u64)
}

#[cfg(test)]
pub(super) mod test_support {
    pub(super) use std::{collections::BTreeMap, time::Duration};

    pub(super) use serde_json::json;

    pub(super) use super::{
        INITIAL_TURNS_PAGE_SIZE, PromptTarget, TaskSessions, TerminalTurnApplyOutcome,
    };
    pub(super) use crate::agent::codex::{
        CodexThread, CodexThreadClient, CodexThreadError, CodexTurn, MockCodexResponse,
        ThreadResumeResponse,
    };
    pub(super) use crate::agent::{
        ActivityStatus, Conversation, ConversationItem, ItemKind, SessionEvent, SessionEventKind,
        ThreadStatus, TurnOptions, TurnState, TurnStatus,
    };

    /// A fixture written in Caffold's vocabulary and read back as Codex's.
    ///
    /// The two serialize identically today, which the driver's contract test
    /// asserts directly. Going through the wire form is what keeps these tests
    /// exercising the adapter rather than asserting against a shape it would
    /// have rejected.
    pub(super) fn decoded<T: serde::de::DeserializeOwned>(value: serde_json::Value) -> T {
        serde_json::from_value(value).expect("the fixture decodes the way the agent sends it")
    }

    /// One report from the live stream, the way every reader of it sees it.
    pub(super) fn session_event(thread_id: &str, kind: SessionEventKind) -> SessionEvent {
        SessionEvent {
            thread_id: thread_id.to_string(),
            kind,
        }
    }

    /// The bootstrap snapshot a subscription replays, as the session reads it.
    pub(super) fn conversation_started(thread: &CodexThread) -> SessionEventKind {
        SessionEventKind::ConversationStarted {
            conversation: Conversation::from(thread),
        }
    }

    /// An item arriving mid-turn. The session does not read what is in one, so
    /// these say only which turn it belongs to and when it arrived.
    pub(super) fn item_changed(turn_id: &str, item_id: &str, at_ms: u64) -> SessionEventKind {
        SessionEventKind::ItemChanged {
            turn_id: turn_id.to_string(),
            item: ConversationItem {
                id: item_id.to_string(),
                observed_at_ms: None,
                status: ActivityStatus::Completed,
                kind: ItemKind::Reasoning {
                    summary: vec!["Read the current behavior.".to_string()],
                    content: Vec::new(),
                },
            },
            at_ms,
        }
    }

    /// A turn the way the session keeps it, for what the live stream reports.
    pub(super) fn turn(id: &str, status: TurnStatus) -> TurnState {
        TurnState::from(&wire_turn(id, status))
    }

    /// A turn the way Codex sends it, for what a mocked call returns.
    pub(super) fn wire_turn(id: &str, status: TurnStatus) -> CodexTurn {
        wire_turn_at(id, status, 1.0)
    }

    pub(super) fn wire_turn_at(id: &str, status: TurnStatus, started_at: f64) -> CodexTurn {
        decoded(json!({
            "id": id,
            "items": [],
            "itemsView": "full",
            "status": status,
            "startedAt": started_at,
        }))
    }

    pub(super) fn thread(status: ThreadStatus, turns: Vec<CodexTurn>) -> CodexThread {
        decoded(json!({
            "id": "thread-1",
            "preview": "Task",
            "status": status,
            "cwd": "Workspace/rust/codger",
            "createdAt": 1.0,
            "updatedAt": 1.0,
            "turns": turns,
        }))
    }

    /// A page the way Codex answers with it, for what a mocked call returns.
    pub(super) fn wire_page(
        turns: Vec<CodexTurn>,
        next_cursor: Option<&str>,
        backwards_cursor: Option<&str>,
    ) -> serde_json::Value {
        json!({
            "data": turns,
            "nextCursor": next_cursor,
            "backwardsCursor": backwards_cursor,
        })
    }

    pub(super) fn resume_response(
        status: ThreadStatus,
        thread_turns: Vec<CodexTurn>,
        page_turns: Vec<CodexTurn>,
    ) -> ThreadResumeResponse {
        let thread = thread(status, thread_turns);
        ThreadResumeResponse {
            cwd: thread.cwd.clone(),
            thread,
            initial_turns_page: Some(decoded(wire_page(page_turns, None, Some("latest-anchor")))),
            extra: BTreeMap::new(),
        }
    }

    pub(super) async fn methods(client: &CodexThreadClient) -> Vec<String> {
        client
            .mock_requests()
            .await
            .into_iter()
            .map(|(method, _)| method)
            .collect()
    }

    pub(super) async fn wait_for_unsubscribe(client: &CodexThreadClient) {
        wait_for_method_count(client, "thread/unsubscribe", 1).await;
    }

    pub(super) async fn wait_for_method_count(
        client: &CodexThreadClient,
        method: &str,
        expected: usize,
    ) {
        for _ in 0..100 {
            if methods(client)
                .await
                .iter()
                .filter(|candidate| candidate.as_str() == method)
                .count()
                >= expected
            {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("expected {expected} {method} request(s)");
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::{BackgroundWork, SessionState};

    #[test]
    fn session_bound_work_keeps_the_idle_subscription_until_it_finishes() {
        let mut conversation = Conversation::from(&thread(ThreadStatus::Idle, vec![]));
        conversation.background_work = BackgroundWork::SessionBound;
        let mut state = SessionState {
            conversation: Some(conversation),
            ..Default::default()
        };

        assert!(state.has_demand());
        assert!(!state.runtime_lease);
        assert!(state.active_turn_id.is_none());

        state.conversation.as_mut().unwrap().background_work = BackgroundWork::None;
        assert!(!state.has_demand());
    }

    #[tokio::test]
    async fn diagnostics_include_only_leased_or_failed_sessions_as_active() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, Vec::new(), Vec::new()),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let sessions = TaskSessions::default();
        let viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .expect("viewer");

        let active = sessions.diagnostics().await;
        assert_eq!(active.active_sessions.len(), 1);
        assert_eq!(active.viewer_leases, 1);

        drop(viewer);
        tokio::time::sleep(Duration::from_millis(20)).await;
        let inactive = sessions.diagnostics().await;
        assert!(inactive.active_sessions.is_empty());
    }

    #[tokio::test]
    async fn forgotten_thread_releases_its_ephemeral_session_entry() {
        let sessions = TaskSessions::default();
        sessions
            .observe_thread_metadata(Conversation::from(&thread(ThreadStatus::Idle, Vec::new())))
            .await;
        assert!(sessions.snapshot("thread-1").await.is_some());

        sessions.forget_thread("thread-1").await;

        assert!(sessions.snapshot("thread-1").await.is_none());
        assert_eq!(sessions.diagnostics().await.tracked_sessions, 0);
    }

    #[tokio::test]
    async fn being_seen_moves_only_a_conversation_holding_session_to_its_next_revision() {
        let sessions = TaskSessions::default();
        assert!(
            sessions
                .record_local_state_change("thread-1")
                .await
                .is_none()
        );
        assert!(
            sessions.snapshot("thread-1").await.is_none(),
            "a Task nobody has opened gets no session for being seen"
        );

        // Listed on a new connection, the session lets its conversation go.
        sessions.track_listed_codex_thread(1, "thread-1").await;
        let loading = sessions.snapshot("thread-1").await.unwrap();
        assert!(loading.conversation.is_none());
        assert!(
            sessions
                .record_local_state_change("thread-1")
                .await
                .is_none()
        );
        assert_eq!(
            sessions.snapshot("thread-1").await.unwrap().revision,
            loading.revision
        );

        sessions
            .observe_thread_metadata(Conversation::from(&thread(ThreadStatus::Idle, Vec::new())))
            .await;
        let before = sessions.snapshot("thread-1").await.unwrap().revision;
        let seen = sessions
            .record_local_state_change("thread-1")
            .await
            .expect("a session holding the conversation tells its viewers");

        assert_eq!(seen.revision, before + 1);
        assert_eq!(
            sessions.snapshot("thread-1").await.unwrap().revision,
            seen.revision
        );
    }
}
