use super::{
    SessionLifecycle, SessionSnapshot, SubscriptionTransition, TaskSessions, snapshot,
    turns::{active_turn_id, update_active_turn},
};
use crate::agent::{AgentError, Conversation, TurnOptions, driver::REVIEWED_PERMISSION_MODE};
use crate::task_store::ManagedTask;

impl SessionSnapshot {
    /// Display, selection and submission all compare the same values. A resumed
    /// model owns its effort even when the agent reports no specific level.
    pub(in crate::app::tasks) fn composer_settings(&self, task: &ManagedTask) -> TurnOptions {
        let mut effort = self.reasoning_effort.clone();
        if self.model.is_none() && effort.is_none() {
            effort.clone_from(&task.reasoning_effort);
        }

        TurnOptions {
            model: self.model.clone().or_else(|| task.model.clone()),
            effort,
            speed: self.speed.clone(),
            permission_mode: self
                .permission_mode
                .clone()
                .or_else(|| task.permission_mode.clone()),
        }
    }
}

impl TaskSessions {
    pub(in crate::app::tasks) async fn record_setting(
        &self,
        task: &str,
        generation: u64,
        options: TurnOptions,
    ) -> Option<SessionSnapshot> {
        let entry = self.entry(task).await;
        let mut state = entry.state.lock().await;
        if state.generation != generation || state.lifecycle != SessionLifecycle::Subscribed {
            return None;
        }

        state.model = options.model;
        state.reasoning_effort = options.effort;
        state.speed = options.speed;
        state.permission_mode = options.permission_mode;
        state.revision = state.revision.saturating_add(1);

        Some(snapshot(&state))
    }

    /// Note that this thread was listed on the current Codex connection.
    ///
    /// Codex's bookkeeping only: the generation is Codex's count of its own
    /// connections, and stamping it onto a thread another agent runs would
    /// sweep that thread's session on the first listing after a Codex restart —
    /// and then drop its every report as belonging to an old connection. The
    /// caller filters by who runs the thread, which is the store's to say.
    pub(in crate::app::tasks) async fn track_listed_codex_thread(
        &self,
        generation: u64,
        thread_id: &str,
    ) {
        let entry = self.entry(thread_id).await;
        let _operation = entry.operation.lock().await;
        let mut state = entry.state.lock().await;
        if generation < state.generation {
            return;
        }
        if state.generation != generation {
            if state.has_demand() {
                return;
            }
            state.transition(SubscriptionTransition::Reset);
            state.conversation = None;
            state.turns_page = None;
            state.history_base_revision = None;
            state.active_turn_id = None;
            state.active_turn_cwd = None;
            state.terminal_candidate_turn_id = None;
            state.driver = None;
            state.pending_thread_status = None;
            state.pending_background_work = None;
            state.last_sync_ms = None;
            state.revision = state.revision.saturating_add(1);
            state.status_revision = state.revision;
            state.name_revision = state.revision;
        }
        state.generation = generation;
    }

    /// Put back the two choices a session has to carry before its conversation
    /// opens: the speed, which travels into the open, and the Caffold-owned
    /// approval mode, which the open's answer would otherwise replace.
    ///
    /// No agent can name that mode — asked what it is running under, it answers
    /// with the mode it was mapped to — so the Task's own record is what it is
    /// taken back to. The model, the effort, and every other approval mode are
    /// the agent's to report.
    pub(in crate::app::tasks) async fn restore_managed_composer_settings(
        &self,
        task_id: &str,
        speed: &str,
        permission_mode: Option<&str>,
    ) {
        let entry = self.entry(task_id).await;
        let mut state = entry.state.lock().await;
        if state.lifecycle != SessionLifecycle::Subscribed {
            state.speed = speed.to_string();
            if permission_mode == Some(REVIEWED_PERMISSION_MODE) {
                state.permission_mode = Some(REVIEWED_PERMISSION_MODE.to_string());
            }
        }
    }

    pub(in crate::app::tasks) async fn observe_thread_metadata(&self, mut thread: Conversation) {
        self.observe_thread_metadata_inner(&mut thread, None).await;
    }

    pub(in crate::app::tasks) async fn observe_listed_thread_metadata(
        &self,
        generation: u64,
        mut thread: Conversation,
    ) {
        self.observe_thread_metadata_inner(&mut thread, Some(generation))
            .await;
    }

    async fn observe_thread_metadata_inner(
        &self,
        thread: &mut Conversation,
        generation: Option<u64>,
    ) {
        let entry = self.entry(&thread.id).await;
        let mut state = entry.state.lock().await;
        // A list row cannot confirm that opening the conversation succeeded.
        if let Some(generation) = generation
            && state.generation != generation
        {
            return;
        }

        let status_changed = state.conversation.is_none() && state.pending_thread_status.is_none();
        if let Some(current) = state.conversation.as_ref() {
            *thread = Conversation {
                status: current.status.clone(),
                background_work: current.background_work,
                turns: current.turns.clone(),
                ..thread.clone()
            };
        } else {
            if let Some(status) = state.pending_thread_status.clone() {
                thread.status = status;
            }
            if let Some(background_work) = state.pending_background_work {
                thread.background_work = background_work;
            }
        }
        if state.conversation.as_ref() == Some(thread) {
            return;
        }

        let next_active_turn_id = active_turn_id(thread, state.turns_page.as_ref());
        update_active_turn(&mut state, next_active_turn_id, Some(thread.cwd.clone()));
        state.conversation = Some(thread.clone());
        state.pending_thread_status = None;
        state.pending_background_work = None;
        state.revision = state.revision.saturating_add(1);
        state.name_revision = state.revision;
        if status_changed {
            state.status_revision = state.revision;
        }
    }

    pub(in crate::app::tasks) async fn fail_external_sync(
        &self,
        task_id: &str,
        error: &AgentError,
    ) {
        let entry = self.entry(task_id).await;
        let mut state = entry.state.lock().await;
        state.record_open_failure(error);
        state.revision = state.revision.saturating_add(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::BackgroundWork;
    use crate::agent::NORMAL_SPEED;
    use crate::app::tasks::sessions::test_support::*;

    /// A resume whose reviewer setting names one of Codex's own modes, so the
    /// reported mode is what Codex says rather than the derivation's default.
    fn reviewing_resume_response() -> ThreadResumeResponse {
        let mut response = resume_response(ThreadStatus::Idle, Vec::new(), Vec::new());
        response
            .extra
            .insert("approvalsReviewer".to_string(), json!("auto_review"));
        response
    }

    #[tokio::test]
    async fn restored_fast_task_resumes_with_an_explicit_priority_tier() {
        let mut response = resume_response(ThreadStatus::Idle, Vec::new(), Vec::new());
        response
            .extra
            .insert("serviceTier".to_string(), json!("priority"));
        let client =
            CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/resume", response)]);
        let sessions = TaskSessions::default();
        sessions
            .restore_managed_composer_settings("thread-1", "priority", None)
            .await;

        let snapshot = sessions
            .ensure_subscribed(&client.driver(), 1, "thread-1")
            .await
            .expect("subscribe");
        let requests = client.mock_requests().await;

        assert_eq!(requests[0].1["serviceTier"], "priority");
        assert_eq!(snapshot.speed, "priority");
    }

    #[tokio::test]
    async fn a_restored_reviewed_task_keeps_that_mode_when_the_agent_names_its_own() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            reviewing_resume_response(),
        )]);
        let sessions = TaskSessions::default();
        sessions
            .restore_managed_composer_settings(
                "thread-1",
                NORMAL_SPEED,
                Some(REVIEWED_PERMISSION_MODE),
            )
            .await;

        let snapshot = sessions
            .ensure_subscribed(&client.driver(), 1, "thread-1")
            .await
            .expect("subscribe");

        assert_eq!(
            snapshot.permission_mode.as_deref(),
            Some(REVIEWED_PERMISSION_MODE)
        );
    }

    #[tokio::test]
    async fn a_task_under_an_agent_mode_takes_the_mode_that_agent_reports() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            reviewing_resume_response(),
        )]);
        let sessions = TaskSessions::default();
        sessions
            .restore_managed_composer_settings("thread-1", NORMAL_SPEED, Some("askForApproval"))
            .await;

        let snapshot = sessions
            .ensure_subscribed(&client.driver(), 1, "thread-1")
            .await
            .expect("subscribe");

        assert_eq!(snapshot.permission_mode.as_deref(), Some("approveForMe"));
    }

    #[tokio::test]
    async fn a_subscribed_session_is_not_taken_back_to_what_the_store_remembers() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            reviewing_resume_response(),
        )]);
        let sessions = TaskSessions::default();
        sessions
            .ensure_subscribed(&client.driver(), 1, "thread-1")
            .await
            .expect("subscribe");

        sessions
            .restore_managed_composer_settings(
                "thread-1",
                "priority",
                Some(REVIEWED_PERMISSION_MODE),
            )
            .await;

        let snapshot = sessions.snapshot("thread-1").await.expect("snapshot");
        assert_eq!(snapshot.permission_mode.as_deref(), Some("approveForMe"));
        assert_eq!(snapshot.speed, NORMAL_SPEED);
    }

    #[tokio::test]
    async fn stale_active_metadata_does_not_revive_a_turn_after_an_idle_report() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resume_response(
                ThreadStatus::Active {
                    active_flags: Vec::new(),
                },
                Vec::new(),
                vec![wire_turn("turn-stale", TurnStatus::InProgress)],
            ),
        )]);
        let sessions = TaskSessions::default();
        let _viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .expect("viewer");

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

        let mut updated_metadata = thread(
            ThreadStatus::Active {
                active_flags: Vec::new(),
            },
            Vec::new(),
        );
        updated_metadata.updated_at = 2.0;
        sessions
            .observe_thread_metadata(Conversation::from(&updated_metadata))
            .await;
        let snapshot = sessions.snapshot("thread-1").await.expect("snapshot");

        assert_eq!(snapshot.active_turn_id, None);
        assert!(!snapshot.runtime_lease);
        assert!(
            snapshot
                .conversation
                .as_ref()
                .is_some_and(|thread| thread.status == ThreadStatus::Idle)
        );
        assert_eq!(
            snapshot.turns_page.as_ref().expect("history").turns[0].status,
            TurnStatus::InProgress
        );
    }

    #[tokio::test]
    async fn listed_metadata_does_not_overwrite_the_live_background_work() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resume_response(ThreadStatus::Idle, Vec::new(), Vec::new()),
        )]);
        let sessions = TaskSessions::default();
        let _viewer = sessions
            .acquire_viewer(&client.driver(), 1, "thread-1")
            .await
            .expect("viewer");
        sessions
            .apply_session_event(
                1,
                &session_event(
                    "thread-1",
                    SessionEventKind::BackgroundWorkChanged {
                        background_work: BackgroundWork::Detached,
                    },
                ),
            )
            .await;

        let mut updated_metadata = thread(ThreadStatus::Idle, Vec::new());
        updated_metadata.updated_at = 2.0;
        sessions
            .observe_thread_metadata(Conversation::from(&updated_metadata))
            .await;

        let snapshot = sessions.snapshot("thread-1").await.expect("snapshot");
        assert!(
            snapshot
                .conversation
                .is_some_and(|thread| thread.background_work.is_active())
        );
    }

    #[tokio::test]
    async fn listed_metadata_takes_up_background_work_reported_before_the_conversation_was_read() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::delayed_ok(
            "thread/resume",
            resume_response(ThreadStatus::Idle, Vec::new(), Vec::new()),
            Duration::from_millis(100),
        )]);
        let sessions = TaskSessions::default();
        let _viewer = sessions.reserve_viewer("thread-1").await;
        let subscribing_sessions = sessions.clone();
        let subscribing_client = client.clone();
        let subscription = tokio::spawn(async move {
            subscribing_sessions
                .ensure_subscribed(&subscribing_client.driver(), 1, "thread-1")
                .await
        });
        wait_for_method_count(&client, "thread/resume", 1).await;
        sessions
            .apply_session_event(
                1,
                &session_event(
                    "thread-1",
                    SessionEventKind::BackgroundWorkChanged {
                        background_work: BackgroundWork::Detached,
                    },
                ),
            )
            .await;

        sessions
            .observe_listed_thread_metadata(1, listed_thread("thread-1", ThreadStatus::Idle))
            .await;
        subscription
            .await
            .expect("subscription task joins")
            .expect("subscription baseline succeeds");

        let snapshot = sessions.snapshot("thread-1").await.expect("snapshot");
        assert!(
            snapshot
                .conversation
                .is_some_and(|thread| thread.background_work.is_active())
        );
    }

    fn listed_thread(id: &str, status: ThreadStatus) -> Conversation {
        Conversation {
            id: id.to_string(),
            title: None,
            preview: id.to_string(),
            status,
            background_work: BackgroundWork::None,
            cwd: "/tmp".to_string(),
            transcript_path: None,
            created_at_ms: 1_000,
            updated_at_ms: 2_000,
            recency_at_ms: None,
            turns: Vec::new(),
        }
    }

    fn active_status() -> ThreadStatus {
        serde_json::from_value(serde_json::json!({
            "type": "active",
            "activeFlags": [],
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn a_list_cannot_confirm_a_failed_open_or_move_a_task_back_to_an_old_connection() {
        let sessions = TaskSessions::default();
        let id = "thread-1";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(
            "thread/resume",
            CodexThreadError::ThreadUnavailable("active writer".into()),
        )]);
        assert!(
            sessions
                .ensure_subscribed(&client.driver(), 2, id)
                .await
                .is_err()
        );

        sessions.track_listed_codex_thread(2, id).await;
        sessions
            .observe_listed_thread_metadata(2, listed_thread(id, ThreadStatus::Idle))
            .await;
        sessions.track_listed_codex_thread(1, id).await;
        sessions
            .observe_listed_thread_metadata(1, listed_thread(id, active_status()))
            .await;
        let current = sessions.snapshot(id).await.unwrap();
        assert_eq!(current.generation, 2);
        assert!(current.last_error.unwrap().contains("active writer"));
        assert_eq!(current.lifecycle, SessionLifecycle::Error);
        assert_eq!(current.conversation.unwrap().status, ThreadStatus::Idle);
    }

    #[tokio::test]
    async fn new_generation_listing_drops_unleased_status_from_the_old_connection() {
        let sessions = TaskSessions::default();
        sessions.track_listed_codex_thread(1, "thread-1").await;
        sessions
            .observe_listed_thread_metadata(1, listed_thread("thread-1", active_status()))
            .await;

        sessions.track_listed_codex_thread(2, "thread-1").await;
        sessions
            .observe_listed_thread_metadata(2, listed_thread("thread-1", ThreadStatus::Idle))
            .await;

        let snapshot = sessions.snapshot("thread-1").await.unwrap();
        assert_eq!(snapshot.generation, 2);
        assert_eq!(snapshot.conversation.unwrap().status, ThreadStatus::Idle);
    }

    #[tokio::test]
    async fn a_current_generation_report_wins_over_an_older_list_page() {
        let sessions = TaskSessions::default();
        sessions.track_listed_codex_thread(3, "thread-1").await;
        sessions
            .apply_session_event(
                3,
                &session_event(
                    "thread-1",
                    SessionEventKind::StatusChanged {
                        status: active_status(),
                    },
                ),
            )
            .await;
        sessions
            .observe_listed_thread_metadata(3, listed_thread("thread-1", ThreadStatus::Idle))
            .await;

        assert!(matches!(
            sessions
                .snapshot("thread-1")
                .await
                .unwrap()
                .conversation
                .unwrap()
                .status,
            ThreadStatus::Active { .. }
        ));
    }

    #[tokio::test]
    async fn current_activity_waits_for_and_then_wins_over_older_metadata() {
        let sessions = TaskSessions::default();
        sessions.track_listed_codex_thread(3, "thread-1").await;
        let activity = session_event(
            "thread-1",
            SessionEventKind::ActivityChanged {
                status: active_status(),
            },
        );

        let first = sessions
            .apply_session_event_with_outcome(3, &activity)
            .await;
        assert!(first.canonical_state_changed);
        let duplicate = sessions
            .apply_session_event_with_outcome(3, &activity)
            .await;
        assert!(!duplicate.accepted, "the same pending activity is not new");

        sessions
            .observe_listed_thread_metadata(3, listed_thread("thread-1", ThreadStatus::Idle))
            .await;

        assert!(matches!(
            sessions
                .snapshot("thread-1")
                .await
                .unwrap()
                .conversation
                .unwrap()
                .status,
            ThreadStatus::Active { .. }
        ));
    }
}
