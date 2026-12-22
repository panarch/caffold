use super::SubscriptionTransition;

use std::sync::Arc;
use std::time::Duration;

use tokio::{
    sync::MutexGuard,
    time::{Instant, sleep_until},
};

use crate::agent::AgentError;
use crate::agent::{Conversation, Driver, ThreadStatus, TurnPage};

use super::{
    ConversationSettings, RequestLease, SessionEntry, SessionLifecycle, SessionSnapshot,
    SessionState, SessionTurnPage, TaskSessions, ViewerLease, now_unix_ms, snapshot,
};
use super::{
    reconciliation::{apply_opened_conversation, apply_prompt_resume, apply_stale_refresh},
    turns::{active_turn_id, history_connection_changed, update_active_turn},
};

/// How long a conversation stays subscribed after the last viewer, request, or
/// running turn lets go of it. After that its turns and items are let go too:
/// opening it again rereads it and sends its whole page, which a slow link
/// pays for.
const UNUSED_SUBSCRIPTION_RETENTION: Duration = Duration::from_secs(30 * 60);

impl Drop for ViewerLease {
    fn drop(&mut self) {
        let sessions = self.sessions.clone();
        let task_id = self.thread_id.clone();
        let entry = self.entry.clone();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                sessions.release_viewer(&task_id, &entry).await;
            });
        }
    }
}

impl Drop for RequestLease {
    fn drop(&mut self) {
        let sessions = self.sessions.clone();
        let task_id = self.thread_id.clone();
        let entry = self.entry.clone();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                let deadline = {
                    let mut state = entry.state.lock().await;
                    state.request_leases -= 1;
                    state.defer_unsubscribe()
                };
                sessions.unsubscribe_after(&task_id, &entry, deadline).await;
            });
        }
    }
}

impl TaskSessions {
    pub(in crate::app::tasks) async fn reserve_request(&self, task_id: &str) -> RequestLease {
        let entry = self.entry(task_id).await;
        entry.state.lock().await.request_leases += 1;
        RequestLease {
            sessions: self.clone(),
            thread_id: task_id.to_string(),
            entry,
        }
    }

    pub(in crate::app::tasks) async fn acquire_viewer(
        &self,
        driver: &Driver,
        generation: u64,
        task_id: &str,
    ) -> Result<ViewerLease, AgentError> {
        let viewer = self.reserve_viewer(task_id).await;
        if let Err(error) = self.ensure_subscribed(driver, generation, task_id).await {
            drop(viewer);
            return Err(error);
        }
        Ok(viewer)
    }

    pub(in crate::app::tasks) async fn reserve_viewer(&self, task_id: &str) -> ViewerLease {
        let entry = self.entry(task_id).await;
        {
            let mut state = entry.state.lock().await;
            state.viewer_leases += 1;
        }
        ViewerLease {
            sessions: self.clone(),
            thread_id: task_id.to_string(),
            entry,
        }
    }

    pub(in crate::app::tasks) async fn ensure_subscribed(
        &self,
        driver: &Driver,
        generation: u64,
        task_id: &str,
    ) -> Result<SessionSnapshot, AgentError> {
        self.open_subscription(driver, generation, task_id, OpenKind::History(None))
            .await
    }

    pub(in crate::app::tasks) async fn failed_opens(&self, task_id: &str) -> u64 {
        self.entry(task_id).await.state.lock().await.failed_opens
    }

    pub(in crate::app::tasks) async fn open_for_detail(
        &self,
        driver: &Driver,
        generation: u64,
        task_id: &str,
        failed_opens: u64,
    ) -> Result<SessionSnapshot, AgentError> {
        self.open_subscription(
            driver,
            generation,
            task_id,
            OpenKind::History(Some(failed_opens)),
        )
        .await
    }

    pub(in crate::app::tasks) async fn load_metadata(
        &self,
        driver: &Driver,
        generation: u64,
        task_id: &str,
    ) -> Result<SessionSnapshot, AgentError> {
        self.ensure_subscribed(driver, generation, task_id).await
    }

    pub(in crate::app::tasks) async fn refresh_subscription(
        &self,
        driver: &Driver,
        generation: u64,
        task_id: &str,
    ) -> Result<SessionSnapshot, AgentError> {
        self.open_subscription(driver, generation, task_id, OpenKind::Refresh)
            .await
    }

    pub(super) async fn resume_for_prompt(
        &self,
        driver: &Driver,
        generation: u64,
        task_id: &str,
    ) -> Result<SessionSnapshot, AgentError> {
        self.open_subscription(driver, generation, task_id, OpenKind::Prompt)
            .await
    }

    /// A tool check can outlive its proxy. A follow-up read may refresh
    /// that subscription, but must never open one on a retired connection.
    pub(super) async fn recheck_subscription(
        &self,
        driver: &Driver,
        generation: u64,
        task_id: &str,
    ) -> Result<SessionSnapshot, AgentError> {
        self.open_subscription(driver, generation, task_id, OpenKind::Recheck)
            .await
    }

    pub(super) async fn resubscribe_for_tools(
        &self,
        driver: &Driver,
        generation: u64,
        task_id: &str,
        revision: u64,
    ) -> Result<SessionSnapshot, AgentError> {
        let reopened = self
            .open_subscription(
                driver,
                generation,
                task_id,
                OpenKind::RefreshTools { revision },
            )
            .await?;
        // The detach's notLoaded notification can arrive during the new
        // resume. Resolve it with the same bounded refresh as a cold prompt.
        if reopened
            .conversation
            .as_ref()
            .is_some_and(|thread| thread.status == ThreadStatus::NotLoaded)
        {
            return self.recheck_subscription(driver, generation, task_id).await;
        }
        Ok(reopened)
    }

    async fn open_subscription(
        &self,
        driver: &Driver,
        generation: u64,
        task_id: &str,
        kind: OpenKind,
    ) -> Result<SessionSnapshot, AgentError> {
        let entry = self.entry(task_id).await;
        let driver = driver.clone();
        let task_id = task_id.to_string();
        // Dropping an HTTP request cannot cancel a provider mutation already
        // sent. Keep its operation lock and completion alive until the RPC ends.
        tokio::spawn(async move {
            let _operation = entry.operation.lock().await;
            let (preserve_subscription, base_revision, speed, observation_epoch) = {
                let mut state = match kind {
                    OpenKind::RefreshTools { revision } => {
                        entry
                            .detach_for_tools(&driver, generation, &task_id, revision)
                            .await?
                    }
                    _ => entry.state.lock().await,
                };
                if generation < state.generation {
                    return Err(history_connection_changed(&task_id));
                }
                if let OpenKind::History(Some(before)) = kind
                    && state.generation == generation
                    && state.failed_opens != before
                    && let Some(error) = &state.last_error
                {
                    return Err(error.clone());
                }

                let subscribed = state.generation == generation
                    && state.lifecycle == SessionLifecycle::Subscribed;
                // A prompt can start watching without requesting history. Live
                // turns alone cannot tell a viewer where the older page begins.
                // A failed refresh also needs a successful read before reuse.
                if subscribed
                    && matches!(kind, OpenKind::History(_))
                    && (state.history_base_revision.is_none() || state.last_error.is_some())
                {
                    return entry
                        .read_latest_turns(&task_id, state)
                        .await?
                        .ok_or_else(|| history_connection_changed(&task_id));
                }
                if subscribed && !matches!(kind, OpenKind::Refresh | OpenKind::Recheck) {
                    return Ok(snapshot(&state));
                }

                if !subscribed {
                    if kind == OpenKind::Recheck {
                        return Err(AgentError::Failed(format!(
                            "conversation {task_id} changed connection during tool check"
                        )));
                    }
                    if state.generation != generation {
                        state.events.invalidate_continuity(&task_id);
                    }
                    state.transition(SubscriptionTransition::BeginOpen);
                    state.on_connection(&driver, generation);
                    state.terminal_candidate_turn_id = None;
                }

                (
                    subscribed,
                    state.revision,
                    state.speed.clone(),
                    state.observation_epoch,
                )
            };

            let opened = driver
                .open_conversation(&task_id, kind != OpenKind::Prompt, &speed)
                .await;
            let commands = driver.commands_of(&task_id).await;

            let mut state = entry.state.lock().await;
            if !state.same_observation(generation, observation_epoch) {
                return Err(AgentError::Failed(format!(
                    "conversation {task_id} changed connection while being opened"
                )));
            }
            match opened {
                Ok(opened) => {
                    if kind == OpenKind::Prompt {
                        apply_prompt_resume(&mut state, &driver, generation, opened, base_revision);
                    } else if state.revision == base_revision {
                        apply_opened_conversation(
                            &mut state,
                            &driver,
                            generation,
                            opened,
                            !matches!(kind, OpenKind::History(_)),
                            base_revision,
                        );
                    } else {
                        apply_stale_refresh(&mut state, &driver, generation, opened, base_revision);
                    }
                    state.commands = commands;
                    Ok(snapshot(&state))
                }
                Err(error) => {
                    if !preserve_subscription {
                        state.transition(SubscriptionTransition::Failed);
                        state.revision = state.revision.saturating_add(1);
                    }
                    state.record_open_failure(&error);
                    Err(error)
                }
            }
        })
        .await
        .map_err(|error| AgentError::Failed(format!("subscription operation failed: {error}")))?
    }

    pub(in crate::app::tasks) async fn register_created_thread(
        &self,
        driver: &Driver,
        generation: u64,
        thread: Conversation,
        turns_page: Option<TurnPage>,
        settings: ConversationSettings,
    ) {
        let commands = driver.commands_of(&thread.id).await;
        let entry = self.entry(&thread.id).await;
        let _operation = entry.operation.lock().await;
        let mut state = entry.state.lock().await;

        if let Some(page) = turns_page.as_ref() {
            state
                .events
                .accept_history_page(&thread, page, state.revision, None);
            state.events.trim(&thread.id);
        }
        let turns_page = turns_page.as_ref().map(SessionTurnPage::from);

        state.transition(SubscriptionTransition::Registered);
        state.driver = Some(driver.clone());
        state.on_connection(driver, generation);
        let next_active_turn_id = active_turn_id(&thread, turns_page.as_ref());
        update_active_turn(
            &mut state,
            next_active_turn_id.clone(),
            Some(thread.cwd.clone()),
        );
        state.terminal_candidate_turn_id = next_active_turn_id;
        state.conversation = Some(thread);
        state.pending_thread_status = None;
        state.pending_background_work = None;
        state.permission_mode = settings.permission_mode;
        state.model = settings.model;
        state.reasoning_effort = settings.reasoning_effort;
        state.speed = settings.speed;
        state.commands = commands;
        state.turns_page = turns_page;
        // A new conversation starts empty. A fork supplies its inherited page.
        state.history_base_revision = Some(state.revision);
        state.runtime_lease = false;

        state.revision = state.revision.saturating_add(1);
        state.status_revision = state.revision;
        state.name_revision = state.revision;
        state.last_sync_ms = Some(now_unix_ms());
        state.last_error = None;
    }

    async fn release_viewer(&self, task_id: &str, entry: &Arc<SessionEntry>) {
        let deadline = {
            let mut state = entry.state.lock().await;
            state.viewer_leases -= 1;
            state.defer_unsubscribe()
        };
        self.unsubscribe_after(task_id, entry, deadline).await;
    }

    pub(super) async fn unsubscribe_after(
        &self,
        task_id: &str,
        entry: &Arc<SessionEntry>,
        deadline: Instant,
    ) {
        sleep_until(deadline).await;
        self.unsubscribe_if_unused(task_id, entry).await;
    }

    pub(super) async fn unsubscribe_if_unused(&self, task_id: &str, entry: &Arc<SessionEntry>) {
        let entry = entry.clone();
        let task_id = task_id.to_string();
        if let Err(error) = tokio::spawn(async move {
            // The provider must finish detaching before a new consumer resumes.
            // New demand may be recorded meanwhile; it cannot cancel an RPC that
            // the provider has already accepted.
            let _operation = entry.operation.lock().await;
            let (driver, generation, observation_epoch) = {
                let mut state = entry.state.lock().await;
                if state.lifecycle != SessionLifecycle::Subscribed
                    || state.has_demand()
                    || state
                        .retained_until
                        .is_some_and(|until| until > Instant::now())
                {
                    return;
                }
                let Some(driver) = state.driver.clone() else {
                    return;
                };
                let generation = state.generation;
                state.transition(SubscriptionTransition::BeginClose);
                (driver, generation, state.observation_epoch)
            };

            let result = driver.stop_watching(&task_id).await;
            let mut state = entry.state.lock().await;
            if !state.same_observation(generation, observation_epoch)
                || state.lifecycle != SessionLifecycle::Unsubscribing
            {
                return;
            }
            match result {
                Ok(()) => {
                    state.transition(SubscriptionTransition::Closed);
                    state.driver = None;
                    state.terminal_candidate_turn_id = None;
                    state.last_error = None;
                    state.turns_page = None;
                    state.history_base_revision = None;
                    state.events.remove_thread(&task_id);
                }
                Err(error) => {
                    state.transition(SubscriptionTransition::Failed);
                    state.last_error = Some(error);
                }
            }
        })
        .await
        {
            eprintln!("subscription cleanup failed: {error}");
        }
    }
}

impl SessionEntry {
    /// Keep the state locked until the caller begins the new observation.
    /// If the idle snapshot no longer holds, keep the current subscription.
    async fn detach_for_tools(
        &self,
        driver: &Driver,
        generation: u64,
        task_id: &str,
        revision: u64,
    ) -> Result<MutexGuard<'_, SessionState>, AgentError> {
        let mut state = self.state.lock().await;
        if state.generation != generation || state.lifecycle != SessionLifecycle::Subscribed {
            return Err(AgentError::Failed(format!(
                "conversation {task_id} changed connection before tool refresh"
            )));
        }
        // Seen markers and other local metadata advance the session
        // revision without changing the thread's ability to detach.
        if state.status_revision > revision
            || state.runtime_lease
            || state.terminal_candidate_turn_id.is_some()
            || state.active_turn_id.is_some()
            || !state
                .conversation
                .as_ref()
                .is_some_and(|thread| thread.status == ThreadStatus::Idle)
        {
            return Ok(state);
        }

        state.transition(SubscriptionTransition::BeginClose);
        let epoch = state.observation_epoch;
        drop(state);

        let result = driver.stop_watching(task_id).await;
        let mut state = self.state.lock().await;
        if !state.same_observation(generation, epoch)
            || state.lifecycle != SessionLifecycle::Unsubscribing
        {
            return Err(AgentError::Failed(format!(
                "conversation {task_id} changed connection during tool refresh"
            )));
        }

        // Even a missing reply can mean the subscription ended. Reopen
        // before allowing the prompt to use this session.
        match result {
            Ok(()) => state.transition(SubscriptionTransition::Closed),
            Err(error) => {
                tracing::warn!(%error, task_id, "could not confirm tool refresh detachment");
                state.transition(SubscriptionTransition::Failed);
            }
        }
        state.driver = None;
        state.history_base_revision = None;
        state.events.invalidate_continuity(task_id);
        Ok(state)
    }
}

impl SessionState {
    pub(super) fn record_open_failure(&mut self, error: &AgentError) {
        self.failed_opens = self.failed_opens.saturating_add(1);
        self.last_error = Some(error.clone());
    }

    pub(super) fn defer_unsubscribe(&mut self) -> Instant {
        let deadline = Instant::now() + UNUSED_SUBSCRIPTION_RETENTION;
        self.retained_until = Some(deadline);
        deadline
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum OpenKind {
    History(Option<u64>),
    Refresh,
    Recheck,
    RefreshTools { revision: u64 },
    Prompt,
}

#[cfg(test)]
impl TaskSessions {
    /// Let a conversation go as soon as nothing needs it, for a test that
    /// checks the release rather than the thirty minutes before it.
    pub(in crate::app::tasks) async fn lapse_retention(&self, task_id: &str) {
        let entry = self
            .existing_entry(task_id)
            .await
            .expect("tracked conversation");
        tokio::time::timeout(Duration::from_secs(5), async {
            while entry.state.lock().await.has_demand() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("nothing needs the conversation");
        entry.state.lock().await.retained_until = None;
        self.unsubscribe_if_unused(task_id, &entry).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{AgentCommand, claude::ClaudeClient};
    use crate::app::tasks::events::TaskEvents;
    use crate::app::tasks::generated_images::GeneratedImageError;
    use crate::app::tasks::sessions::test_support::*;

    #[tokio::test]
    async fn a_failed_open_returns_the_viewers_lease() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(
            "thread/resume",
            CodexThreadError::ProcessUnavailable,
        )]);
        let sessions = TaskSessions::default();

        assert!(
            sessions
                .acquire_viewer(&client.driver(), 1, "thread-1")
                .await
                .is_err()
        );
        tokio::time::timeout(Duration::from_secs(1), async {
            while sessions.diagnostics().await.viewer_leases != 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("failed opens release viewer demand");
        assert_eq!(
            sessions.snapshot("thread-1").await.unwrap().lifecycle,
            SessionLifecycle::Error
        );
        assert_eq!(methods(&client).await, ["thread/resume"]);
    }

    #[tokio::test]
    async fn overlapping_detail_opens_share_a_refusal_but_a_new_visit_can_retry() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::error(
                "thread/resume",
                CodexThreadError::ThreadUnavailable("active writer".into()),
            ),
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![]),
            ),
        ]);
        let sessions = TaskSessions::default();
        let driver = client.driver();
        let id = "thread-1";

        let before = sessions.failed_opens(id).await;
        let (left, right) = tokio::join!(
            sessions.open_for_detail(&driver, 1, id, before),
            sessions.open_for_detail(&driver, 1, id, before),
        );
        for result in [left, right] {
            assert!(
                matches!(result, Err(AgentError::ConversationGone(message)) if message.contains("active writer"))
            );
        }
        assert_eq!(methods(&client).await, ["thread/resume"]);

        let retry = sessions.failed_opens(id).await;
        let current = sessions
            .open_for_detail(&driver, 1, id, retry)
            .await
            .unwrap();
        assert_eq!(current.lifecycle, SessionLifecycle::Subscribed);
        assert!(current.last_error.is_none());
        assert_eq!(methods(&client).await, ["thread/resume", "thread/resume"]);
    }

    #[tokio::test]
    async fn a_detail_retry_reads_a_failed_page_on_the_existing_subscription() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![]),
            ),
            MockCodexResponse::error(
                "thread/turns/list",
                CodexThreadError::Protocol("read interrupted".into()),
            ),
            MockCodexResponse::ok("thread/turns/list", wire_page(vec![], None, None)),
        ]);
        let sessions = TaskSessions::default();
        let id = "thread-1";
        let driver = client.driver();
        let _viewer = sessions.acquire_viewer(&driver, 1, id).await.unwrap();
        assert!(sessions.refresh_latest_turns(1, id).await.is_err());

        let retry = sessions.failed_opens(id).await;
        let recovered = sessions
            .open_for_detail(&driver, 1, id, retry)
            .await
            .unwrap();
        assert!(recovered.last_error.is_none());
        assert!(recovered.history_base_revision.is_some());
        assert_eq!(
            methods(&client).await,
            ["thread/resume", "thread/turns/list", "thread/turns/list"]
        );
    }

    #[tokio::test]
    async fn a_late_open_cannot_move_back_to_a_retired_connection() {
        let old = CodexThreadClient::mock(vec![]);
        let replacement = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resume_response(ThreadStatus::Idle, vec![], vec![]),
        )]);
        let sessions = TaskSessions::default();
        let driver = old.driver();
        let id = "thread-1";
        sessions
            .ensure_subscribed(&replacement.driver(), 2, id)
            .await
            .unwrap();

        assert!(sessions.ensure_subscribed(&driver, 1, id).await.is_err());
        assert!(methods(&old).await.is_empty());
        let current = sessions.snapshot(id).await.unwrap();
        assert_eq!(current.generation, 2);
        assert_eq!(current.lifecycle, SessionLifecycle::Subscribed);
        assert!(current.last_error.is_none());
    }

    #[tokio::test]
    async fn late_tool_checks_cannot_replace_a_recovered_connection() -> anyhow::Result<()> {
        let idle = resume_response(ThreadStatus::Idle, vec![], vec![]);
        let old = CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/resume", &idle)]);
        let replacement =
            CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/resume", idle)]);
        let sessions = TaskSessions::default();
        let driver = old.driver();
        let before = sessions.ensure_subscribed(&driver, 1, "thread-1").await?;
        sessions.codex_connection_lost(1, "lost".into()).await;
        sessions
            .ensure_subscribed(&replacement.driver(), 2, "thread-1")
            .await?;

        let check = sessions.recheck_subscription(&driver, 1, "thread-1").await;
        assert!(check.is_err());
        assert_eq!(methods(&old).await, ["thread/resume"]);

        let reopen = sessions
            .resubscribe_for_tools(&driver, 1, "thread-1", before.revision)
            .await;
        assert!(reopen.is_err());
        assert_eq!(methods(&old).await, ["thread/resume"]);
        let current = sessions.snapshot("thread-1").await.unwrap();
        assert_eq!(current.generation, 2);
        assert_eq!(current.lifecycle, SessionLifecycle::Subscribed);
        Ok(())
    }

    #[tokio::test]
    async fn a_newer_turn_blocks_detachment_for_an_earlier_idle_prompt() -> anyhow::Result<()> {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resume_response(ThreadStatus::Idle, vec![], vec![]),
        )]);
        let sessions = TaskSessions::default();
        let driver = client.driver();
        let _request = sessions.reserve_request("thread-1").await;
        let idle = sessions.ensure_subscribed(&driver, 1, "thread-1").await?;

        let event = session_event(
            "thread-1",
            SessionEventKind::StatusChanged {
                status: ThreadStatus::Active {
                    active_flags: vec![],
                },
            },
        );
        sessions.apply_session_event(1, &event).await;
        let current = sessions
            .resubscribe_for_tools(&driver, 1, "thread-1", idle.revision)
            .await?;
        assert!(matches!(
            current.conversation.unwrap().status,
            ThreadStatus::Active { .. }
        ));
        assert_eq!(methods(&client).await, ["thread/resume"]);
        Ok(())
    }

    #[tokio::test]
    async fn local_metadata_does_not_defer_an_idle_tool_refresh() -> anyhow::Result<()> {
        let idle = resume_response(ThreadStatus::Idle, vec![], vec![]);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", &idle),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status": "unsubscribed"})),
            MockCodexResponse::ok("thread/resume", idle),
        ]);
        let sessions = TaskSessions::default();
        let driver = client.driver();
        let _request = sessions.reserve_request("thread-1").await;
        let before = sessions.ensure_subscribed(&driver, 1, "thread-1").await?;

        // A viewer can mark the Task seen while the driver checks for work.
        sessions
            .record_local_state_change("thread-1")
            .await
            .unwrap();
        let refreshed = sessions
            .resubscribe_for_tools(&driver, 1, "thread-1", before.revision)
            .await?;
        assert_eq!(refreshed.lifecycle, SessionLifecycle::Subscribed);
        assert_eq!(
            methods(&client).await,
            ["thread/resume", "thread/unsubscribe", "thread/resume"]
        );
        Ok(())
    }

    #[tokio::test]
    async fn early_idle_does_not_detach_an_unfinished_turn() -> anyhow::Result<()> {
        let active = ThreadStatus::Active {
            active_flags: vec![],
        };
        let turn = wire_turn("still-running", TurnStatus::InProgress);
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resume_response(active, vec![], vec![turn]),
        )]);
        let sessions = TaskSessions::default();
        let driver = client.driver();
        let _request = sessions.reserve_request("thread-1").await;
        sessions.ensure_subscribed(&driver, 1, "thread-1").await?;

        let idle = session_event(
            "thread-1",
            SessionEventKind::StatusChanged {
                status: ThreadStatus::Idle,
            },
        );
        sessions.apply_session_event(1, &idle).await;
        let reported = sessions.snapshot("thread-1").await.unwrap();
        assert!(reported.active_turn_id.is_none());

        sessions
            .resubscribe_for_tools(&driver, 1, "thread-1", reported.revision)
            .await?;
        let current = sessions
            .with_current_turn("thread-1", |_, turn| turn.to_owned())
            .await;
        assert_eq!(current.as_deref(), Some("still-running"));
        assert_eq!(methods(&client).await, ["thread/resume"]);
        Ok(())
    }

    #[tokio::test]
    async fn connection_loss_during_tool_detachment_prevents_a_late_reopen() -> anyhow::Result<()> {
        let (closing, release) =
            MockCodexResponse::gated_ok("thread/unsubscribe", json!({"status":"unsubscribed"}));
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![]),
            ),
            closing,
        ]);
        let sessions = TaskSessions::default();
        let driver = client.driver();
        let idle = sessions.ensure_subscribed(&driver, 1, "thread-1").await?;

        let reopen = sessions.resubscribe_for_tools(&driver, 1, "thread-1", idle.revision);
        let disconnect = async {
            wait_for_unsubscribe(&client).await;
            sessions
                .codex_connection_lost(1, "connection lost".into())
                .await;
            release.send(()).unwrap();
        };
        let (result, ()) = tokio::join!(reopen, disconnect);
        assert!(result.is_err());
        let failed = sessions.snapshot("thread-1").await.unwrap();
        assert_eq!(failed.lifecycle, SessionLifecycle::Error);
        assert_eq!(failed.last_error.as_deref(), Some("connection lost"));
        assert_eq!(
            methods(&client).await,
            ["thread/resume", "thread/unsubscribe"]
        );
        Ok(())
    }

    #[tokio::test]
    async fn an_uncertain_detach_requires_a_successful_resume() -> anyhow::Result<()> {
        let idle = resume_response(ThreadStatus::Idle, vec![], vec![]);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", &idle),
            MockCodexResponse::error("thread/unsubscribe", CodexThreadError::ProcessUnavailable),
            MockCodexResponse::error("thread/resume", CodexThreadError::ProcessUnavailable),
            MockCodexResponse::ok("thread/resume", idle),
        ]);
        let sessions = TaskSessions::default();
        let driver = client.driver();
        let _viewer = sessions.acquire_viewer(&driver, 1, "thread-1").await?;

        let initial = sessions.snapshot("thread-1").await.unwrap();
        let result = sessions
            .resubscribe_for_tools(&driver, 1, "thread-1", initial.revision)
            .await;
        assert!(result.is_err());
        let failed = sessions.snapshot("thread-1").await.unwrap();
        assert_eq!(failed.lifecycle, SessionLifecycle::Error);
        assert_eq!(failed.viewer_leases, 1);

        let target = sessions.prepare_prompt(&driver, 1, "thread-1").await?;
        assert!(matches!(target, PromptTarget::Start { .. }));
        assert_eq!(
            methods(&client).await,
            [
                "thread/resume",
                "thread/unsubscribe",
                "thread/resume",
                "thread/resume"
            ]
        );
        Ok(())
    }

    #[tokio::test]
    async fn late_not_loaded_retries_resume_without_detaching_again() -> anyhow::Result<()> {
        let idle = resume_response(ThreadStatus::Idle, vec![], vec![]);
        let (reopening, release) = MockCodexResponse::gated_ok("thread/resume", &idle);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", &idle),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
            reopening,
            MockCodexResponse::ok("thread/resume", idle),
        ]);
        let sessions = TaskSessions::default();
        let driver = client.driver();
        let _request = sessions.reserve_request("thread-1").await;
        let current = sessions.ensure_subscribed(&driver, 1, "thread-1").await?;

        let reopen = sessions.resubscribe_for_tools(&driver, 1, "thread-1", current.revision);
        let notify = async {
            wait_for_method_count(&client, "thread/resume", 2).await;
            let event = session_event(
                "thread-1",
                SessionEventKind::StatusChanged {
                    status: ThreadStatus::NotLoaded,
                },
            );
            sessions.apply_session_event(1, &event).await;
            release.send(()).unwrap();
        };
        let (result, ()) = tokio::join!(reopen, notify);
        let refreshed = result?;
        assert_eq!(refreshed.conversation.unwrap().status, ThreadStatus::Idle);
        assert_eq!(
            methods(&client).await,
            [
                "thread/resume",
                "thread/unsubscribe",
                "thread/resume",
                "thread/resume"
            ]
        );
        Ok(())
    }

    #[tokio::test]
    async fn a_late_unsubscribe_cannot_erase_connection_loss() {
        let (closing, release) =
            MockCodexResponse::gated_ok("thread/unsubscribe", json!({"status":"unsubscribed"}));
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![]),
            ),
            closing,
        ]);
        let sessions = TaskSessions::default();
        sessions
            .ensure_subscribed(&client.driver(), 1, "thread-1")
            .await
            .unwrap();

        let closing = {
            let sessions = sessions.clone();
            let entry = sessions.entry("thread-1").await;
            tokio::spawn(async move {
                sessions.unsubscribe_if_unused("thread-1", &entry).await;
            })
        };
        wait_for_unsubscribe(&client).await;
        sessions
            .codex_connection_lost(1, "connection lost".to_string())
            .await;
        release.send(()).unwrap();
        closing.await.unwrap();
        let snapshot = sessions.snapshot("thread-1").await.unwrap();
        assert_eq!(snapshot.lifecycle, SessionLifecycle::Error);
        assert_eq!(snapshot.last_error.as_deref(), Some("connection lost"));
    }

    #[tokio::test]
    async fn opening_history_cannot_restore_evidence_after_its_observation_ends() {
        use crate::app::tasks::test_support::wait_for_mock_method_count;
        // The same admission rule owns initial open, explicit reopen, and a
        // refresh of an already subscribed conversation.
        for mode in 0..3 {
            let (pending, release) = MockCodexResponse::gated_ok(
                "thread/resume",
                resume_response(
                    ThreadStatus::Idle,
                    vec![],
                    vec![wire_turn("stale", TurnStatus::Completed)],
                ),
            );
            let mut responses = Vec::new();
            if mode == 2 {
                responses.push(MockCodexResponse::ok(
                    "thread/resume",
                    resume_response(
                        ThreadStatus::Idle,
                        vec![],
                        vec![wire_turn("kept", TurnStatus::Completed)],
                    ),
                ));
            }
            responses.push(pending);
            let client = CodexThreadClient::mock(responses);
            let sessions = TaskSessions::default();
            if mode == 2 {
                sessions
                    .ensure_subscribed(&client.driver(), 1, "thread-1")
                    .await
                    .unwrap();
            }

            let before = sessions.events.for_thread("thread-1");
            let opening = {
                let sessions = sessions.clone();
                let driver = client.driver();
                tokio::spawn(async move {
                    if mode == 0 {
                        sessions.ensure_subscribed(&driver, 1, "thread-1").await
                    } else {
                        sessions.refresh_subscription(&driver, 1, "thread-1").await
                    }
                })
            };
            wait_for_mock_method_count(&client, "thread/resume", if mode == 2 { 2 } else { 1 })
                .await;
            sessions
                .codex_connection_lost(1, "observation ended".into())
                .await;
            release.send(()).unwrap();

            assert!(opening.await.unwrap().is_err());
            assert_eq!(sessions.events.for_thread("thread-1"), before);
            let state = sessions.snapshot("thread-1").await.unwrap();
            assert_eq!(state.lifecycle, SessionLifecycle::Error);
            assert_eq!(state.last_error.as_deref(), Some("observation ended"));
        }
    }

    #[tokio::test]
    async fn the_first_history_read_after_a_prompt_cannot_cross_a_connection_loss() {
        let mut resume = resume_response(
            ThreadStatus::Idle,
            vec![wire_turn("inline", TurnStatus::Completed)],
            vec![],
        );
        resume.initial_turns_page = None;
        let (pending, release) = MockCodexResponse::gated_ok(
            "thread/turns/list",
            wire_page(vec![wire_turn("stale", TurnStatus::Completed)], None, None),
        );
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resume),
            pending,
        ]);
        let sessions = TaskSessions::default();
        sessions
            .prepare_prompt(&client.driver(), 1, "thread-1")
            .await
            .unwrap();

        let before = sessions.events.for_thread("thread-1");
        let opening = {
            let sessions = sessions.clone();
            let driver = client.driver();
            tokio::spawn(async move { sessions.ensure_subscribed(&driver, 1, "thread-1").await })
        };
        wait_for_method_count(&client, "thread/turns/list", 1).await;
        sessions
            .codex_connection_lost(1, "disconnected".into())
            .await;
        release.send(()).unwrap();

        assert!(opening.await.unwrap().is_err());
        assert!(
            sessions
                .refresh_latest_turns(1, "thread-1")
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            methods(&client).await,
            ["thread/resume", "thread/turns/list"]
        );
        assert_eq!(sessions.events.for_thread("thread-1"), before);
        let state = sessions.snapshot("thread-1").await.unwrap();
        assert_eq!(state.history_base_revision, None);
        assert_eq!(state.last_error.as_deref(), Some("disconnected"));
    }

    #[tokio::test]
    async fn opening_a_conversation_takes_the_commands_its_session_offers() {
        let (claude, runner) = ClaudeClient::mock();
        runner
            .greet_next_session_as(json!({ "response": {
                "session_state": "idle",
                "commands": [{ "name": "compact", "description": "Free up context", "argumentHint": "" }],
            } }))
            .await;
        let sessions = TaskSessions::default();

        let snapshot = sessions
            .ensure_subscribed(
                &claude.driver("/Users/example/project", None),
                1,
                "claude-1",
            )
            .await
            .expect("the Claude session subscribes");

        assert_eq!(
            snapshot.commands,
            [AgentCommand {
                name: "compact".to_string(),
                description: "Free up context".to_string(),
                argument_hint: None,
            }]
        );
    }

    #[tokio::test]
    async fn initial_subscription_bootstraps_only_from_resume() {
        let initial_turns = (0..INITIAL_TURNS_PAGE_SIZE)
            .map(|index| {
                wire_turn_at(
                    &format!("turn-{index}"),
                    TurnStatus::Completed,
                    index as f64,
                )
            })
            .collect::<Vec<_>>();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resume_response(ThreadStatus::Idle, Vec::new(), initial_turns.clone()),
        )]);
        let sessions = TaskSessions::default();

        let _viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .expect("subscribe viewer");
        let snapshot = sessions.snapshot("thread-1").await.expect("snapshot");
        let requests = client.mock_requests().await;

        assert_eq!(methods(&client).await, vec!["thread/resume"]);
        assert_eq!(requests[0].1["serviceTier"], "default");
        assert_eq!(snapshot.lifecycle, SessionLifecycle::Subscribed);
        assert_eq!(snapshot.history_base_revision, Some(0));
        assert_eq!(snapshot.turns_page.expect("initial page").turns.len(), 8);
    }

    #[tokio::test]
    async fn metadata_load_shares_the_in_flight_subscription_bootstrap() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::delayed_ok(
            "thread/resume",
            resume_response(ThreadStatus::Idle, Vec::new(), Vec::new()),
            Duration::from_millis(250),
        )]);
        let sessions = TaskSessions::default();
        let subscribing_sessions = sessions.clone();
        let subscribing_client = client.clone();
        let subscription = tokio::spawn(async move {
            subscribing_sessions
                .ensure_subscribed(&subscribing_client.driver(), 1, "thread-1")
                .await
        });

        for _ in 0..100 {
            if methods(&client).await == vec!["thread/resume"] {
                break;
            }
            tokio::time::sleep(Duration::from_millis(2)).await;
        }

        let snapshot = tokio::time::timeout(
            Duration::from_millis(500),
            sessions.load_metadata(&client.driver(), 1, "thread-1"),
        )
        .await
        .expect("metadata request shares the subscription bootstrap")
        .expect("metadata request succeeds");

        assert_eq!(
            snapshot.conversation.expect("thread metadata").id,
            "thread-1"
        );
        assert_eq!(methods(&client).await, vec!["thread/resume"]);
        subscription
            .await
            .expect("subscription task joins")
            .expect("subscription eventually succeeds");
    }

    #[tokio::test]
    async fn metadata_load_bootstraps_from_resume_without_thread_read() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resume_response(
                ThreadStatus::Idle,
                Vec::new(),
                vec![wire_turn("turn-latest", TurnStatus::Completed)],
            ),
        )]);
        let sessions = TaskSessions::default();

        let snapshot = sessions
            .load_metadata(&client.driver(), 1, "thread-1")
            .await
            .expect("metadata bootstrap succeeds");

        assert_eq!(methods(&client).await, vec!["thread/resume"]);
        assert_eq!(snapshot.lifecycle, SessionLifecycle::Subscribed);
        assert_eq!(
            snapshot
                .turns_page
                .expect("initial turns page")
                .turns
                .first()
                .map(|turn| turn.id.as_str()),
            Some("turn-latest")
        );
    }

    #[tokio::test(start_paused = true)]
    async fn viewers_share_one_subscription_and_last_viewer_unsubscribes() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, Vec::new(), Vec::new()),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let sessions = TaskSessions::default();

        let first = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .expect("first viewer");
        let second = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .expect("second viewer");
        assert_eq!(methods(&client).await, vec!["thread/resume"]);

        drop(first);
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases != 1 {
            tokio::task::yield_now().await;
        }
        drop(second);
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases != 0 {
            tokio::task::yield_now().await;
        }

        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION - Duration::from_millis(1)).await;
        assert_eq!(methods(&client).await, vec!["thread/resume"]);
        tokio::time::advance(Duration::from_millis(1)).await;
        wait_for_unsubscribe(&client).await;
        assert_eq!(
            methods(&client).await,
            vec!["thread/resume", "thread/unsubscribe"]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_viewer_returning_within_the_retention_reuses_the_subscription() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resume_response(ThreadStatus::Idle, vec![], vec![]),
        )]);
        let sessions = TaskSessions::default();
        let viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        drop(viewer);
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases != 0 {
            tokio::task::yield_now().await;
        }

        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION - Duration::from_millis(1)).await;
        let _stream = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        tokio::time::advance(Duration::from_millis(1)).await;
        assert_eq!(methods(&client).await, ["thread/resume"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_created_tasks_request_hands_its_subscription_to_the_first_viewer() {
        let client = CodexThreadClient::mock(vec![]);
        let sessions = TaskSessions::default();
        let request = sessions.reserve_request("thread-1").await;
        sessions
            .register_created_thread(
                &client.driver(),
                1,
                Conversation::from(&thread(ThreadStatus::Idle, vec![])),
                None,
                ConversationSettings::default(),
            )
            .await;
        drop(request);
        while sessions.diagnostics().await.request_leases != 0 {
            tokio::task::yield_now().await;
        }

        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION - Duration::from_millis(1)).await;
        let _viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        tokio::time::advance(Duration::from_millis(1)).await;
        let target = sessions
            .prepare_prompt(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        assert!(matches!(target, PromptTarget::Start { .. }));
        assert!(methods(&client).await.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn an_earlier_release_cannot_shorten_a_later_retention() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![]),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
        ]);
        let sessions = TaskSessions::default();
        let first = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        drop(first);
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases != 0 {
            tokio::task::yield_now().await;
        }

        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION / 2).await;
        let second = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        drop(second);
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases != 0 {
            tokio::task::yield_now().await;
        }

        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION - Duration::from_millis(1)).await;
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
        assert_eq!(methods(&client).await, ["thread/resume"]);
        tokio::time::advance(Duration::from_millis(1)).await;
        wait_for_unsubscribe(&client).await;
        assert_eq!(
            methods(&client).await,
            ["thread/resume", "thread/unsubscribe"]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn an_idle_observation_neither_cuts_short_nor_extends_the_retention() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![]),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
        ]);
        let sessions = TaskSessions::default();
        let viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        drop(viewer);
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases != 0 {
            tokio::task::yield_now().await;
        }

        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION / 2).await;
        let before = tokio::time::Instant::now();
        sessions
            .apply_session_event(
                1,
                &session_event(
                    "thread-1",
                    SessionEventKind::StatusChanged {
                        status: ThreadStatus::Idle,
                    },
                ),
            )
            .await;
        assert_eq!(before.elapsed(), Duration::ZERO);
        assert_eq!(methods(&client).await, ["thread/resume"]);

        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION / 2 - Duration::from_millis(1)).await;
        assert_eq!(methods(&client).await, ["thread/resume"]);
        tokio::time::advance(Duration::from_millis(1)).await;
        wait_for_unsubscribe(&client).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_turn_that_ends_unwatched_keeps_the_subscription_for_the_retention() {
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
        sessions
            .apply_session_event(
                1,
                &session_event(
                    "thread-1",
                    SessionEventKind::TurnStarted {
                        turn: turn("turn-live", TurnStatus::InProgress),
                    },
                ),
            )
            .await;
        drop(viewer);
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases != 0 {
            tokio::task::yield_now().await;
        }

        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION / 2).await;
        sessions
            .apply_session_event(
                1,
                &session_event(
                    "thread-1",
                    SessionEventKind::TurnEnded {
                        turn: turn("turn-live", TurnStatus::Completed),
                    },
                ),
            )
            .await;
        assert!(!sessions.snapshot("thread-1").await.unwrap().runtime_lease);

        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION - Duration::from_millis(1)).await;
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
        assert_eq!(methods(&client).await, ["thread/resume"]);
        tokio::time::advance(Duration::from_millis(1)).await;
        wait_for_unsubscribe(&client).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_viewer_returning_after_the_retention_resumes_again() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![]),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![]),
            ),
        ]);
        let sessions = TaskSessions::default();
        let viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        drop(viewer);
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases != 0 {
            tokio::task::yield_now().await;
        }

        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION).await;
        while sessions.snapshot("thread-1").await.unwrap().lifecycle != SessionLifecycle::Unloaded {
            tokio::task::yield_now().await;
        }

        let _stream = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        assert_eq!(
            methods(&client).await,
            ["thread/resume", "thread/unsubscribe", "thread/resume"]
        );
        assert_eq!(
            sessions.snapshot("thread-1").await.unwrap().lifecycle,
            SessionLifecycle::Subscribed
        );
    }

    #[tokio::test(start_paused = true)]
    async fn what_was_held_of_a_conversation_goes_with_its_subscription() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![turn_with_a_drawn_image()]),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
        ]);
        let events = TaskEvents::default();
        let sessions = TaskSessions::new(events.clone());
        let viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        let held = sessions.snapshot("thread-1").await.unwrap();
        assert!(held.turns_page.is_some());
        assert!(!events.for_thread("thread-1").is_empty());
        assert!(
            events
                .generated_images()
                .load("thread-1", "image-1")
                .await
                .is_ok()
        );

        drop(viewer);
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases != 0 {
            tokio::task::yield_now().await;
        }
        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION - Duration::from_millis(1)).await;
        assert!(
            sessions
                .snapshot("thread-1")
                .await
                .unwrap()
                .turns_page
                .is_some()
        );
        assert!(!events.for_thread("thread-1").is_empty());

        tokio::time::advance(Duration::from_millis(1)).await;
        while sessions.snapshot("thread-1").await.unwrap().lifecycle != SessionLifecycle::Unloaded {
            tokio::task::yield_now().await;
        }
        let let_go = sessions.snapshot("thread-1").await.unwrap();
        assert!(let_go.turns_page.is_none());
        assert_eq!(let_go.history_base_revision, None);
        assert_eq!(let_go.conversation, held.conversation);
        assert_eq!(let_go.revision, held.revision);
        assert!(events.for_thread("thread-1").is_empty());
        assert_eq!(
            events.generated_images().load("thread-1", "image-1").await,
            Err(GeneratedImageError::NotFound)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_subscription_that_fails_to_close_keeps_what_it_held() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![turn_with_a_drawn_image()]),
            ),
            MockCodexResponse::error("thread/unsubscribe", CodexThreadError::ProcessUnavailable),
        ]);
        let events = TaskEvents::default();
        let sessions = TaskSessions::new(events.clone());
        let viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();

        drop(viewer);
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases != 0 {
            tokio::task::yield_now().await;
        }
        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION).await;
        while sessions.snapshot("thread-1").await.unwrap().lifecycle != SessionLifecycle::Error {
            tokio::task::yield_now().await;
        }
        assert!(
            sessions
                .snapshot("thread-1")
                .await
                .unwrap()
                .turns_page
                .is_some()
        );
        assert!(!events.for_thread("thread-1").is_empty());
        assert!(
            events
                .generated_images()
                .load("thread-1", "image-1")
                .await
                .is_ok()
        );
    }

    fn turn_with_a_drawn_image() -> CodexTurn {
        decoded(json!({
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
        }))
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_viewer_resumes_after_the_in_flight_unsubscribe_finishes() {
        let (closing, release) =
            MockCodexResponse::gated_ok("thread/unsubscribe", json!({"status":"unsubscribed"}));
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![]),
            ),
            closing,
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![]),
            ),
        ]);
        let sessions = TaskSessions::default();
        let viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        drop(viewer);
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases != 0 {
            tokio::task::yield_now().await;
        }
        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION).await;
        wait_for_unsubscribe(&client).await;

        let opening = {
            let sessions = sessions.clone();
            let driver = client.driver();
            tokio::spawn(async move { sessions.acquire_viewer(&driver, 1, "thread-1").await })
        };
        while sessions.snapshot("thread-1").await.unwrap().viewer_leases == 0 {
            tokio::task::yield_now().await;
        }
        assert!(!opening.is_finished());
        assert_eq!(
            methods(&client).await,
            ["thread/resume", "thread/unsubscribe"]
        );

        release.send(()).unwrap();
        let _viewer = opening.await.unwrap().unwrap();
        let snapshot = sessions.snapshot("thread-1").await.unwrap();
        assert_eq!(snapshot.lifecycle, SessionLifecycle::Subscribed);
        assert_eq!(snapshot.viewer_leases, 1);
        assert_eq!(
            methods(&client).await,
            ["thread/resume", "thread/unsubscribe", "thread/resume"]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn idle_and_title_observations_cannot_release_an_unfinished_prompt_request() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, vec![], vec![]),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
        ]);
        let sessions = TaskSessions::default();
        let request = sessions.reserve_request("thread-1").await;
        let target = sessions
            .prepare_prompt(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        assert!(matches!(target, PromptTarget::Start { .. }));

        for kind in [
            SessionEventKind::TitleChanged {
                title: Some("accepted title".into()),
            },
            SessionEventKind::StatusChanged {
                status: ThreadStatus::Idle,
            },
        ] {
            sessions
                .apply_session_event(1, &session_event("thread-1", kind))
                .await;
            let snapshot = sessions.snapshot("thread-1").await.unwrap();
            assert_eq!(sessions.diagnostics().await.request_leases, 1);
            assert!(!snapshot.runtime_lease);
            assert_eq!(snapshot.lifecycle, SessionLifecycle::Subscribed);
            assert_eq!(methods(&client).await, ["thread/resume"]);
        }

        drop(request);
        while sessions.diagnostics().await.request_leases != 0 {
            tokio::task::yield_now().await;
        }
        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION).await;
        wait_for_unsubscribe(&client).await;
    }

    #[tokio::test(start_paused = true)]
    async fn cancelling_a_request_keeps_its_resume_ordered_until_cleanup() {
        let (opening, release) = MockCodexResponse::gated_ok(
            "thread/resume",
            resume_response(ThreadStatus::Idle, vec![], vec![]),
        );
        let client = CodexThreadClient::mock(vec![
            opening,
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
        ]);
        let sessions = TaskSessions::default();
        let request = {
            let sessions = sessions.clone();
            let driver = client.driver();
            tokio::spawn(async move {
                let _request = sessions.reserve_request("thread-1").await;
                sessions.prepare_prompt(&driver, 1, "thread-1").await
            })
        };
        wait_for_method_count(&client, "thread/resume", 1).await;

        request.abort();
        assert!(request.await.unwrap_err().is_cancelled());
        assert_eq!(methods(&client).await, ["thread/resume"]);

        release.send(()).unwrap();
        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION).await;
        wait_for_unsubscribe(&client).await;
        let snapshot = sessions.snapshot("thread-1").await.unwrap();
        assert_eq!(sessions.diagnostics().await.request_leases, 0);
        assert!(!snapshot.runtime_lease);
    }

    #[tokio::test(start_paused = true)]
    async fn a_conversation_forgotten_during_its_retention_is_not_released_afterwards() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resume_response(ThreadStatus::Idle, vec![], vec![]),
        )]);
        let sessions = TaskSessions::default();
        let viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .unwrap();
        let entry = viewer.entry.clone();
        drop(viewer);
        while entry.state.lock().await.viewer_leases != 0 {
            tokio::task::yield_now().await;
        }

        sessions.forget_thread("thread-1").await;
        tokio::time::advance(UNUSED_SUBSCRIPTION_RETENTION).await;
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
        assert_eq!(methods(&client).await, ["thread/resume"]);
        assert!(sessions.snapshot("thread-1").await.is_none());
    }

    #[tokio::test]
    async fn an_old_viewer_cannot_release_a_replacement_sessions_lease() {
        let sessions = TaskSessions::default();
        let old = sessions.reserve_viewer("thread-1").await;
        let old_entry = old.entry.clone();
        sessions.forget_thread("thread-1").await;
        let _new = sessions.reserve_viewer("thread-1").await;
        drop(old);
        while old_entry.state.lock().await.viewer_leases != 0 {
            tokio::task::yield_now().await;
        }
        assert_eq!(
            sessions.snapshot("thread-1").await.unwrap().viewer_leases,
            1
        );
    }

    #[tokio::test]
    async fn refresh_failure_keeps_canonical_state_and_can_recover() {
        let recovered = wire_turn("turn-recovered", TurnStatus::InProgress);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(ThreadStatus::Idle, Vec::new(), Vec::new()),
            ),
            MockCodexResponse::error("thread/resume", CodexThreadError::ProcessUnavailable),
            MockCodexResponse::ok(
                "thread/resume",
                resume_response(
                    ThreadStatus::Active {
                        active_flags: Vec::new(),
                    },
                    Vec::new(),
                    vec![recovered],
                ),
            ),
        ]);
        let sessions = TaskSessions::default();
        let _viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .expect("viewer");

        assert!(
            sessions
                .refresh_subscription(&client.driver(), 1, "thread-1")
                .await
                .is_err()
        );
        let failed = sessions
            .snapshot("thread-1")
            .await
            .expect("failed snapshot");
        assert!(
            failed
                .conversation
                .is_some_and(|thread| thread.status == ThreadStatus::Idle)
        );

        let recovered = sessions
            .refresh_subscription(&client.driver(), 1, "thread-1")
            .await
            .expect("recover refresh");
        assert_eq!(recovered.active_turn_id.as_deref(), Some("turn-recovered"));
        assert!(recovered.last_error.is_none());
    }

    #[tokio::test]
    async fn registered_created_thread_is_subscribed_without_a_runtime_lease() {
        let client = CodexThreadClient::mock(Vec::new());
        let sessions = TaskSessions::default();
        sessions
            .register_created_thread(
                &client.driver(),
                1,
                Conversation::from(&thread(ThreadStatus::Idle, Vec::new())),
                None,
                ConversationSettings {
                    permission_mode: Some("askForApproval".to_string()),
                    model: Some("gpt-test".to_string()),
                    reasoning_effort: Some("xhigh".to_string()),
                    speed: "priority".to_string(),
                },
            )
            .await;

        let snapshot = sessions.snapshot("thread-1").await.expect("snapshot");
        assert_eq!(snapshot.lifecycle, SessionLifecycle::Subscribed);
        assert!(!snapshot.runtime_lease);
        assert!(snapshot.active_turn_id.is_none());
        assert_eq!(snapshot.model.as_deref(), Some("gpt-test"));
        assert_eq!(snapshot.reasoning_effort.as_deref(), Some("xhigh"));
        assert_eq!(snapshot.speed, "priority");
        assert!(methods(&client).await.is_empty());
    }
}
