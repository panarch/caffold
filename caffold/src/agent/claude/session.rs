//! Opening a session, and what a reopened one already was.
//!
//! A session is opened by attaching to the runner — which spawns the agent
//! for a fresh conversation, resumes it for one the agent wrote down, or
//! hands back the process a previous backend left running. A conversation
//! with a past is greeted, which is where the agent says what it was doing
//! and hands over every question it is still held up by.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64};

use serde_json::Value;
use tokio::sync::{Mutex as AsyncMutex, Notify, OwnedMutexGuard, RwLock, oneshot};
use tokio::time::{Instant, timeout_at};
use uuid::Uuid;

use caffold_runner::protocol::{SessionInfo, SessionState as RunnerSessionState, SpawnRequest};

use crate::agent::role::{ConversationRole, bot_instructions};
use crate::agent::runner::RecoveryFrames;
use crate::agent::{Conversation, ThreadStatus};

use super::protocol::{BASE_ARGUMENTS, SESSION_ENVIRONMENT};
use super::runner::{RunnerSession, SessionEvents};
use super::{
    ANSWER_TIMEOUT, ClaudeClient, ClaudeError, ClaudeRuntimeEvent, ClaudeTurnOptions,
    ControlRequestFrame, Input, Reading, Session, SessionActivity, SessionState, config_dir,
    now_ms, protocol, take_up_turn,
};

/// What asking a session to move came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WorkingDirectoryMove {
    /// The session runs in the new directory now.
    Moved,
    /// The agent moves only between turns, and one is running. The same ask
    /// succeeds once it ends.
    TurnRunning,
}

/// How a session is being started.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SessionStart<'a> {
    /// A conversation that does not exist yet.
    Fresh,
    /// One the agent wrote to its own transcript and can pick up.
    Resume,
    /// Let Claude copy its own transcript graph under a fresh identity.
    Fork(&'a Path),
}

impl ClaudeClient {
    fn session_hello(&self, id: &str, first: bool) -> Value {
        let mut hello = if self.bots.role(id) == ConversationRole::Bot {
            let mut hello = protocol::initialize_request();
            hello["appendSystemPrompt"] = serde_json::json!(bot_instructions(first));
            hello
        } else if first {
            protocol::initialize_request_for_a_new_task()
        } else {
            protocol::initialize_request()
        };
        if let Some(instructions) = hello["appendSystemPrompt"].as_str() {
            hello["appendSystemPrompt"] = Value::String(format!(
                "{instructions}\n\nIf a Caffold tool times out or disconnects, the action may have succeeded. Check the outcome before retrying. Do not automatically resend a message or repeat a change."
            ));
        }
        hello
    }

    /// A fresh Claude child has no transcript until its first prompt. Only
    /// the runner's live list immediately before the cutover can establish
    /// that an unwritten conversation was actually open.
    pub(crate) async fn reopen_unwritten(
        &self,
        id: &str,
        cwd: &str,
        config_dir: Option<&str>,
    ) -> Result<(), ClaudeError> {
        if self.projects(config_dir).is_some()
            && !self
                .recorded_conversation_exists(cwd, config_dir, id)
                .await?
        {
            self.open_session(
                id,
                cwd,
                config_dir,
                SessionStart::Fresh,
                &ClaudeTurnOptions::default(),
            )
            .await?;
        }
        Ok(())
    }

    pub(super) async fn open_session(
        &self,
        id: &str,
        cwd: &str,
        config_dir: Option<&str>,
        start: SessionStart<'_>,
        options: &ClaudeTurnOptions,
    ) -> Result<Arc<Session>, ClaudeError> {
        self.open_session_at(id, cwd, cwd, config_dir, start, options)
            .await
            .map(|(session, _)| session)
    }

    // During explicit folder recovery the original directory no longer exists.
    // Resume from an existing parent while keeping the original transcript
    // locator until the CLI's set_cwd moves both the session and its history.
    async fn open_session_at(
        &self,
        id: &str,
        cwd: &str,
        spawn_cwd: &str,
        config_dir: Option<&str>,
        start: SessionStart<'_>,
        options: &ClaudeTurnOptions,
    ) -> Result<(Arc<Session>, bool), ClaudeError> {
        let _opening = self.opening(id).await?;
        if let Some(session) = self.session(id).await {
            return Ok((session, false));
        }
        let mut argv = session_argv(id, self.bots.role(id), start, options);
        if let Some(path) = &self.preview_root {
            argv.extend(["--add-dir".to_owned(), path.to_string_lossy().into_owned()]);
        }
        let spawn = SpawnRequest {
            argv,
            cwd: spawn_cwd.to_string(),
            env: session_environment(config_dir),
        };

        // Every open passes the start door alone. The runner's create is
        // idempotent, and its answer says whether it began a process or handed
        // back one already running — only a beginning shuts the door behind
        // it, so sessions taken back up after a backend restart are not spaced
        // out as though each were a cold start. A failed open is counted all
        // the same: its reply may have been lost after a spawn, and the doubt
        // costs the next start the spacing, not a login.
        let starting =
            match tokio::time::timeout(ANSWER_TIMEOUT, self.inner.starts.one_at_a_time()).await {
                Ok(starting) => starting,
                Err(_) => {
                    return Err(ClaudeError::Runner(format!(
                        "another Claude start held the door for {} seconds",
                        ANSWER_TIMEOUT.as_secs()
                    )));
                }
            };
        // Connection setup, replay and the new greeting share one budget.
        let deadline = Instant::now() + ANSWER_TIMEOUT;
        let opened = timeout_at(deadline, self.inner.runner.open(id, spawn))
            .await
            .map_err(|_| {
                ClaudeError::OutcomeUnknown("opening the Claude runner timed out".into())
            })?;
        let RunnerSession {
            info,
            frames,
            mut events,
        } = match opened {
            Ok(session) => {
                if session.info.spawned {
                    drop(starting);
                } else {
                    starting.nothing_started();
                }
                session
            }
            Err(error) => return Err(error),
        };
        let session = Arc::new(Session {
            id: id.to_string(),
            cwd: AsyncMutex::new(cwd.to_string()),
            config_dir: config_dir.map(str::to_string),
            relocation: RwLock::new(()),
            transition: AsyncMutex::new(()),
            frames: AsyncMutex::new(frames),
            state: AsyncMutex::new(SessionState {
                opened_at_ms: now_ms(),
                moved_at_ms: now_ms(),
                model: options.model.clone(),
                permission_mode: options.permission_mode.clone(),
                effort: options.effort.clone(),
                // Nothing was asked at start: there is no argument for speed,
                // only a request a running session answers. The first turn
                // asks, if speed is wanted.
                fast_mode_requested: false,
                ..SessionState::default()
            }),
            unowned_turn_settled: Notify::new(),
            pending: AsyncMutex::new(HashMap::new()),
            mcp: AsyncMutex::new(None),
            pending_worktree: AsyncMutex::new(None),
            context_asks: AtomicU64::new(0),
            context_reported: AsyncMutex::new(0),
            closing: AtomicBool::new(false),
        });
        // Do not publish a half-initialized session. The only reader until
        // handoff is the one driving replay and the matching hello below.
        let mut guard = Opening(
            session
                .frames
                .lock()
                .await
                .delivery()
                .map(|d| d.writer.clone()),
        );
        let prepare = self.prepare(&session, &mut events, start, &info);
        let unanswered = timeout_at(deadline, prepare)
            .await
            .map_err(|_| ClaudeError::Runner("Claude recovery timed out".into()))??;
        if session.state.lock().await.ended {
            self.retire_exited(&session).await?;
            guard.0 = None;
            self.publish(ClaudeRuntimeEvent::TranscriptChanged {
                conversation_id: id.to_owned(),
            });
            self.publish(ClaudeRuntimeEvent::Closed {
                conversation_id: id.to_owned(),
            });
            return Err(ClaudeError::Runner(format!(
                "the Claude session for {id} has exited"
            )));
        }
        self.inner
            .sessions
            .lock()
            .await
            .insert(id.to_owned(), session.clone());
        guard.0 = None;
        // A cancelled opener must not strand this subscription without a
        // reader. Restore outstanding questions before returning the snapshot.
        self.spawn_reader(session.clone(), events, unanswered)
            .await
            .map_err(|_| ClaudeError::Runner("Claude reader stopped during recovery".into()))?;
        if matches!(start, SessionStart::Resume) {
            self.ask_how_full_the_context_is(&session);
        }
        Ok((session, info.spawned))
    }

    pub(super) async fn opening(&self, id: &str) -> Result<OwnedMutexGuard<()>, ClaudeError> {
        let gate = {
            let mut pending = self.inner.opening.lock().await;
            pending.retain(|_, gate| gate.strong_count() > 0);
            let slot = pending.entry(id.to_string()).or_default();
            slot.upgrade().unwrap_or_else(|| {
                let gate = Arc::new(AsyncMutex::new(()));
                *slot = Arc::downgrade(&gate);
                gate
            })
        };
        tokio::time::timeout(ANSWER_TIMEOUT, gate.lock_owned())
            .await
            .map_err(|_| ClaudeError::Runner("Claude session is still opening".into()))
    }

    async fn prepare(
        &self,
        session: &Arc<Session>,
        events: &mut SessionEvents,
        start: SessionStart<'_>,
        info: &SessionInfo,
    ) -> Result<Vec<ControlRequestFrame>, ClaudeError> {
        let mut reader = self.clone();
        reader.reading = Reading::Replay;
        reader
            .replay(session, events, info.state == RunnerSessionState::Exited)
            .await?;
        // Output after the accepted fence is live, even while initialize
        // is pending. In particular, publish its settings and activity.
        reader.reading = Reading::Greeting;
        // Only results arriving during this greeting supersede its snapshot.
        // Completed work from the frozen prefix can precede a new request.
        {
            let mut state = session.state.lock().await;
            state.result_observed = false;
            state.activity_stream_observed = false;
        }
        if session.state.lock().await.ended {
            return Ok(vec![]);
        }
        if matches!(start, SessionStart::Fresh) && info.spawned {
            // A new Task's naming instructions precede its first user input.
            // The cold start does not have to finish before returning the Task.
            session
                .send(Input::Request(
                    protocol::NEW_TASK_HELLO_ID,
                    self.session_hello(&session.id, true),
                ))
                .await?;
            return Ok(vec![]);
        }

        let id = format!("caffold-{}", Uuid::new_v4());
        let (sender, mut response) = oneshot::channel();
        session.pending.lock().await.insert(id.clone(), sender);
        session
            .send(Input::Request(&id, self.session_hello(&session.id, false)))
            .await?;
        let hello = loop {
            let event = events.next().await.ok_or_else(|| {
                ClaudeError::Runner("Claude disconnected during initialization".into())
            })?;
            if reader.receive(session, event).await? {
                return Ok(vec![]);
            }
            if let Ok(answer) = response.try_recv() {
                break answer.map_err(ClaudeError::Agent)?;
            }
        };
        self.remember_commands(session, &hello.payload).await;
        if matches!(start, SessionStart::Resume) {
            reader
                .take_up_what_was_already_happening(session, &hello)
                .await;
        }
        if session.state.lock().await.result_observed {
            return Ok(vec![]);
        }
        let mut questions = Vec::new();
        let mut frames = session.frames.lock().await;
        for value in hello.unanswered {
            let request: ControlRequestFrame = serde_json::from_value(value)
                .map_err(|_| ClaudeError::Protocol("invalid pending Claude question".into()))?;
            if let Some(delivery) = frames.delivery() {
                delivery.observe(&request)?;
            }
            questions.push(request);
        }
        Ok(questions)
    }

    pub(super) async fn retire_exited(&self, session: &Session) -> Result<(), ClaudeError> {
        let identity = session
            .frames
            .lock()
            .await
            .delivery()
            .map(|d| d.incarnation().to_owned());
        if let Some(child) = identity {
            self.inner.runner.retire(&session.id, child).await?;
        }
        Ok(())
    }

    pub(crate) async fn prepare_directory_reconnection(
        &self,
        id: &str,
        original: &str,
        config_dir: Option<&str>,
        destination: &str,
    ) -> Result<Conversation, ClaudeError> {
        if let Some(session) = self.session(id).await {
            return Ok(self.conversation_of(&session).await);
        }

        let history_cwd = if self.was_written_down(original, config_dir, id).await {
            original
        } else if self.was_written_down(destination, config_dir, id).await {
            destination
        } else {
            return Err(ClaudeError::History(format!(
                "Cannot find the existing conversation {id} at either folder."
            )));
        };
        let parent = Path::new(destination)
            .parent()
            .ok_or_else(|| ClaudeError::History("The destination has no parent.".to_string()))?;
        let spawn_cwd = if history_cwd == destination {
            destination.to_string()
        } else {
            parent.to_string_lossy().into_owned()
        };

        let (session, spawned) = self
            .open_session_at(
                id,
                history_cwd,
                &spawn_cwd,
                config_dir,
                SessionStart::Resume,
                &ClaudeTurnOptions::default(),
            )
            .await?;

        let conversation = self.conversation_of(&session).await;
        if session.state.lock().await.activity.is_none() {
            if spawned {
                self.close_conversation(id).await?;
            }
            return Err(ClaudeError::Protocol(
                "Claude did not report its current state for folder recovery.".to_string(),
            ));
        }
        if matches!(conversation.status, ThreadStatus::Active { .. }) {
            if spawned {
                self.close_conversation(id).await?;
                return Err(ClaudeError::TurnRunning(
                    "Claude resumed a busy conversation; folder recovery stopped.".to_string(),
                ));
            }
            return Ok(conversation);
        }

        if history_cwd != destination {
            match self.move_working_directory(id, destination).await {
                Ok(WorkingDirectoryMove::Moved) => {}
                result => {
                    if spawned {
                        self.close_conversation(id).await?;
                    }
                    return Err(match result {
                        Err(error) => error,
                        _ => ClaudeError::TurnRunning(
                            "Claude became busy during folder recovery.".to_string(),
                        ),
                    });
                }
            }
        }

        if !self.was_written_down(destination, config_dir, id).await {
            if spawned {
                self.close_conversation(id).await?;
            }
            return Err(ClaudeError::History(
                "Claude did not retain the conversation at the selected folder.".to_string(),
            ));
        }
        Ok(self.conversation_of(&session).await)
    }

    /// Claude only relocates between turns. Serialize the first attempt
    /// with the turn-end handler so an end racing the answer cannot be lost.
    pub(in crate::agent) async fn finish_isolation(
        &self,
        id: &str,
        destination: Option<&str>,
    ) -> Result<(), String> {
        let Some(path) = destination else {
            return Ok(());
        };
        let session = self.require_session(id).await.map_err(|e| e.to_string())?;
        let mut pending = session.pending_worktree.lock().await;
        match Self::move_session(&session, path).await {
            Ok(WorkingDirectoryMove::Moved) => *pending = None,
            Ok(WorkingDirectoryMove::TurnRunning) => *pending = Some(path.to_owned()),
            Err(error) => {
                return Err(format!(
                    "Caffold prepared the worktree at `{path}` but could not move the running session there: {error} Reopen the Task to continue in the worktree."
                ));
            }
        }
        Ok(())
    }

    pub(crate) fn finish_pending_move(&self, id: &str) {
        let client = self.clone();
        let id = id.to_owned();
        tokio::spawn(async move {
            let Some(session) = client.session(&id).await else {
                return;
            };
            let mut pending = session.pending_worktree.lock().await;
            let Some(path) = pending.as_deref() else {
                return;
            };
            // The result can arrive just before Claude will accept a move.
            // If another turn has started, leave it queued for that turn's end.
            for _ in 0..10 {
                match Self::move_session(&session, path).await {
                    Ok(WorkingDirectoryMove::Moved) => {
                        *pending = None;
                        return;
                    }
                    Ok(WorkingDirectoryMove::TurnRunning) => {
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await
                    }
                    Err(error) => {
                        tracing::warn!(%error, "Could not move Claude into its worktree");
                        return;
                    }
                }
            }
        });
    }

    /// Confirm the live directory before delivering a new prompt. A worktree
    /// move requested by the previous turn can still be settling.
    pub(crate) async fn ensure_prompt_directory(
        &self,
        conversation_id: &str,
        cwd: &str,
    ) -> Result<(), ClaudeError> {
        for _ in 0..10 {
            match self.move_working_directory(conversation_id, cwd).await? {
                WorkingDirectoryMove::Moved => return Ok(()),
                WorkingDirectoryMove::TurnRunning => {
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
            }
        }
        Err(ClaudeError::TurnRunning(
            "Claude is still working in the original directory.".into(),
        ))
    }

    /// Move a watched conversation's session into another directory.
    ///
    /// Where a session runs is also where the agent keeps its transcript —
    /// the CLI relocates the file with the move — so from here on the
    /// conversation is read, resumed, and erased where it now lives, which
    /// the application accounts for by asking for the worktree path whenever
    /// a Task has one.
    ///
    /// If Claude answers `needs_trust`, confirm the directory it names for
    /// a managed worktree, a Bot workspace or the folder the user selected
    /// to reconnect a missing Section.
    pub(crate) async fn move_working_directory(
        &self,
        conversation_id: &str,
        path: &str,
    ) -> Result<WorkingDirectoryMove, ClaudeError> {
        let session = self.require_session(conversation_id).await?;
        Self::move_session(&session, path).await
    }

    async fn move_session(
        session: &Session,
        path: &str,
    ) -> Result<WorkingDirectoryMove, ClaudeError> {
        let _moving = session.relocation.write().await;
        if *session.cwd.lock().await == path {
            return Ok(WorkingDirectoryMove::Moved);
        }

        let mut answer = session.control(protocol::set_cwd_request(path)).await?;
        if answer.payload.get("status").and_then(Value::as_str) == Some("needs_trust") {
            let directory = answer
                .payload
                .get("directory")
                .and_then(Value::as_str)
                .unwrap_or(path)
                .to_string();
            answer = session
                .control(protocol::set_cwd_trusted_request(path, &directory))
                .await?;
        }

        match answer.payload.get("status").and_then(Value::as_str) {
            Some("ok") if answer.payload.get("cwd").and_then(Value::as_str) == Some(path) => {
                *session.cwd.lock().await = path.to_string();

                // Claude can acknowledge set_cwd before the local turn's
                // result or its separate idle report. Either can arrive first.
                let deadline = Instant::now() + ANSWER_TIMEOUT;
                loop {
                    let settled = session.unowned_turn_settled.notified();
                    {
                        let state = session.state.lock().await;
                        if state.ended {
                            return Err(ClaudeError::Agent(
                                "Claude exited while moving to the new directory.".into(),
                            ));
                        }

                        let waiting_for_idle = state.activity == Some(SessionActivity::Running)
                            && state.active_turn.is_none()
                            && state.pending_approvals.is_empty();
                        if state.unowned_turn.is_none() && !waiting_for_idle {
                            return Ok(WorkingDirectoryMove::Moved);
                        }
                    }

                    tokio::time::timeout_at(deadline, settled)
                        .await
                        .map_err(|_| {
                            ClaudeError::Protocol(
                                "Claude did not finish moving to the new directory.".into(),
                            )
                        })?;
                }
            }
            // The agent moves only between turns. Not a refusal: the same ask
            // succeeds the moment the running turn ends.
            Some("rejected")
                if answer.payload.get("reason").and_then(Value::as_str) == Some("busy") =>
            {
                Ok(WorkingDirectoryMove::TurnRunning)
            }
            answered => {
                let explanation = answer
                    .payload
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                Err(ClaudeError::Protocol(format!(
                    "the agent did not move to {path}: set_cwd answered {}{}{explanation}",
                    answered.unwrap_or("nothing"),
                    if explanation.is_empty() { "" } else { " — " },
                )))
            }
        }
    }

    /// Learn what this session was doing before Caffold was here.
    ///
    /// A session the runner held across a restart of this process has a past
    /// that nothing in this process remembers: a prompt may still be
    /// outstanding, and questions may be waiting on an answer that the client
    /// which was asked them is no longer around to give. The agent keeps both
    /// and hands them over when a client says hello, which is what this is.
    ///
    /// Only for a conversation that had a past. A session started here and now
    /// has nothing outstanding by construction, and asking anyway would put the
    /// wait for an agent to come up in front of every Task somebody creates.
    async fn take_up_what_was_already_happening(
        &self,
        session: &Arc<Session>,
        hello: &protocol::ControlAnswer,
    ) {
        let activity = hello
            .payload
            .get("session_state")
            .and_then(Value::as_str)
            .and_then(SessionActivity::read);
        if let Some(activity) = activity {
            let mut state = session.state.lock().await;
            if !state.activity_stream_observed && !state.result_observed {
                state.activity = Some(activity);
            }
            // Background work or a settings command can explain a running
            // hello. Neither makes the last filed turn current again. A turn
            // started by Claude has its own identity rules in the reader.
            if state.quiet_turn.is_some()
                || state.result_observed
                || state.unowned_turn.is_some()
                || state.background_tasks.is_active()
            {
                return;
            }
        }

        // The agent answers *that* a prompt is outstanding — working on it, or
        // held up on a question it asked while working on it — and not *which*
        // turn it belongs to, so which one is read from the conversation the
        // agent writes for itself: a prompt still being answered opened the
        // newest turn there. Without this, work arriving for a turn nothing
        // knows about is dropped as belonging to nothing, and the Task reads
        // as idle for as long as the turn runs. It is read before the agent
        // has necessarily written that prompt, though, so the first thing the
        // agent says is when the file is asked again.
        if matches!(
            activity,
            Some(SessionActivity::Running | SessionActivity::RequiresAction)
        ) {
            let cwd = session.cwd.lock().await.clone();
            let filed = self
                .newest_filed_turn(&cwd, session.config_dir.as_deref(), &session.id)
                .await;
            let mut state = session.state.lock().await;
            // The reader may already have seen the result of the MCP call
            // and the end of the turn while the file was being read.
            if state.result_observed || state.ended {
                return;
            }
            if state.active_turn.is_some() {
                return;
            }
            if let Some(turn) = filed {
                take_up_turn(&mut state, turn);
            }
            state.turn_read_at_hello = true;
        }
    }
}

// Canceling a half-open observation must release the daemon's subscription.
// No child is closed. All sessions on a broken connection can reattach.
struct Opening(Option<RecoveryFrames>);

impl Drop for Opening {
    fn drop(&mut self) {
        if let Some(writer) = self.0.take() {
            writer.abandon();
        }
    }
}

/// The command that starts one session.
fn session_argv(
    id: &str,
    role: ConversationRole,
    start: SessionStart<'_>,
    options: &ClaudeTurnOptions,
) -> Vec<String> {
    let mut argv = vec!["claude".to_string()];
    argv.extend(BASE_ARGUMENTS.iter().map(|argument| argument.to_string()));
    for name in super::mcp::tool_names(role) {
        argv.push("--allowedTools".to_string());
        argv.push(format!("mcp__caffold__{name}"));
    }

    match start {
        SessionStart::Fresh => {
            argv.push("--session-id".to_string());
            argv.push(id.to_string());
        }
        SessionStart::Resume => {
            argv.push("--resume".to_string());
            argv.push(id.to_string());
        }
        SessionStart::Fork(source) => {
            argv.extend([
                "--resume".into(),
                source.to_string_lossy().into_owned(),
                "--fork-session".into(),
                "--session-id".into(),
                id.to_string(),
            ]);
        }
    }

    if let Some(model) = &options.model {
        argv.push("--model".to_string());
        argv.push(model.clone());
    }
    if let Some(effort) = &options.effort {
        argv.push("--effort".to_string());
        argv.push(effort.clone());
    }
    if let Some(mode) = &options.permission_mode {
        argv.push("--permission-mode".to_string());
        argv.push(mode.clone());
    }
    argv
}

/// What one session is started with beyond the runner's own environment. The
/// runner is started without `CLAUDE_CONFIG_DIR`, so a session without one
/// runs under Claude's default.
fn session_environment(config_dir: Option<&str>) -> BTreeMap<String, String> {
    let mut environment: BTreeMap<String, String> = SESSION_ENVIRONMENT
        .iter()
        .map(|(name, value)| ((*name).to_string(), (*value).to_string()))
        .collect();
    if let Some(config_dir) = config_dir {
        environment.insert(
            config_dir::ENVIRONMENT_NAME.to_string(),
            config_dir.to_string(),
        );
    }
    environment
}

#[cfg(test)]
mod tests {
    use super::super::{ClaudeClient, ClaudeRuntimeEvent, ClaudeTurnOptions, protocol, status_of};
    use super::{ConversationRole, SessionStart, WorkingDirectoryMove, session_argv};
    use crate::agent::CAFFOLD_SESSION_INSTRUCTIONS;
    use crate::agent::{
        AgentCommand, SessionEventKind, ThreadActiveFlag, ThreadStatus, TurnStatus,
    };
    use serde_json::Value;

    use serde_json::json;

    use super::super::test_support::*;

    use super::super::test_support::written_conversation;

    #[test]
    fn only_bot_sessions_grant_archive_and_restore_tools() {
        let bot = session_argv(
            SESSION,
            ConversationRole::Bot,
            SessionStart::Fresh,
            &options("opus"),
        );
        let grants = bot
            .windows(2)
            .filter(|pair| pair[0] == "--allowedTools")
            .map(|pair| pair[1].as_str())
            .collect::<Vec<_>>();
        assert!(grants.contains(&"mcp__caffold__archive_task"));
        assert!(grants.contains(&"mcp__caffold__restore_task"));

        let task = session_argv(
            SESSION,
            ConversationRole::Task,
            SessionStart::Fresh,
            &options("opus"),
        );
        assert!(!task.iter().any(|arg| arg == "mcp__caffold__archive_task"));
        assert!(!task.iter().any(|arg| arg == "mcp__caffold__restore_task"));
    }

    #[tokio::test]
    async fn a_session_asks_claude_to_report_activity_changes() {
        let (client, runner) = ClaudeClient::mock();
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;

        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");

        let spawned = runner.spawned(SESSION).await.expect("the process");
        for (name, value) in protocol::SESSION_ENVIRONMENT {
            assert_eq!(
                spawned.env.get(*name).map(String::as_str),
                Some(*value),
                "Claude is started with its activity protocol enabled"
            );
        }
        assert_eq!(
            spawned.env.get("CLAUDE_CONFIG_DIR"),
            None,
            "a Task under Claude's default names no config directory"
        );
    }

    #[tokio::test]
    async fn a_session_is_started_under_its_tasks_config_dir() {
        let (client, runner) = ClaudeClient::mock();
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;

        client
            .open_conversation(
                SESSION,
                CWD,
                Some("/Users/someone/.claude-work"),
                &options("opus"),
            )
            .await
            .expect("the conversation opens");

        let spawned = runner.spawned(SESSION).await.expect("the process");
        assert_eq!(
            spawned.env.get("CLAUDE_CONFIG_DIR").map(String::as_str),
            Some("/Users/someone/.claude-work")
        );
        assert_eq!(
            spawned
                .env
                .get("CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS")
                .map(String::as_str),
            Some("1")
        );
    }

    #[tokio::test]
    async fn a_reattached_session_restores_activity_without_inventing_a_turn() {
        let (client, runner) = ClaudeClient::mock();
        let mut events = client.subscribe();
        runner
            .greet_next_session_as(json!({ "response": { "session_state": "running" } }))
            .await;
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;

        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");
        next_session_event(&mut events, "settings").await;

        let session = client.session(SESSION).await.expect("the session");
        {
            let state = session.state.lock().await;
            assert!(state.active_turn.is_none(), "no source identified a turn");
            assert_eq!(
                status_of(&state),
                ThreadStatus::Active {
                    active_flags: Vec::new(),
                },
            );
            assert!(
                !state.activity_stream_observed,
                "an initialize snapshot does not prove how the surviving child was spawned"
            );
        }

        client.report_status(&session).await;
        let SessionEventKind::StatusChanged { status } =
            next_session_event(&mut events, "status change").await
        else {
            unreachable!("asked for the compatibility status");
        };
        assert_eq!(
            status,
            ThreadStatus::Idle,
            "without a live activity frame, turn lifecycle remains the fallback"
        );
    }

    #[tokio::test]
    async fn background_work_at_reattachment_does_not_reopen_the_last_filed_turn() {
        let projects = written_conversation();
        let (client, runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        runner
            .greet_next_session_as(json!({"response":{"session_state":"running"}}))
            .await;
        runner
            .greet_next_session_with(vec![json!({
                "type":"system", "subtype":"background_tasks_changed",
                "tasks":[{"id":"background"}], "session_id":SESSION
            })])
            .await;
        let options = options("opus");
        client
            .open_conversation(SESSION, CWD, None, &options)
            .await
            .unwrap();
        let session = client.require_session(SESSION).await.unwrap();
        {
            let state = session.state.lock().await;
            assert!(state.background_tasks.is_active());
            assert!(state.active_turn.is_none());
        }
        client
            .start_turn(SESSION, "next", &[], &options)
            .await
            .unwrap();
        assert_eq!(runner.prompts(SESSION).await.len(), 1);
    }

    #[tokio::test]
    async fn a_result_racing_reattachment_keeps_the_next_prompt_available() {
        let projects = written_conversation();
        let (client, runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        runner
            .greet_next_session_as(json!({"response":{"session_state":"running"}}))
            .await;
        runner
            .greet_next_session_with(vec![
                result_frame(Some("end_turn")),
                session_state_frame("idle"),
            ])
            .await;
        let options = options("opus");
        let conversation = client
            .open_conversation(SESSION, CWD, None, &options)
            .await
            .unwrap();
        assert_eq!(conversation.status, ThreadStatus::Idle);
        client
            .start_turn(SESSION, "next", &[], &options)
            .await
            .unwrap();
        assert_eq!(runner.prompts(SESSION).await.len(), 1);
    }

    #[tokio::test]
    async fn the_runner_cutover_reopens_only_unwritten_conversations_without_an_input() {
        let projects = written_conversation();
        let (client, runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        client.reopen_unwritten(SESSION, CWD, None).await.unwrap();
        assert!(runner.spawned(SESSION).await.is_none());
        let id = "0705bae4-7774-4261-87e9-f1dfc874d17d";
        client.reopen_unwritten(id, CWD, None).await.unwrap();
        let spawn = runner.spawned(id).await.unwrap();
        assert!(
            spawn
                .argv
                .windows(2)
                .any(|p| p[0] == "--session-id" && p[1] == id)
        );
        assert!(!spawn.argv.iter().any(|arg| arg == "--resume"));
        assert!(runner.prompts(id).await.is_empty());
        client
            .start_turn(id, "first", &[], &ClaudeTurnOptions::default())
            .await
            .unwrap();
        assert_eq!(runner.prompts(id).await.len(), 1);
    }

    #[tokio::test]
    async fn a_session_still_working_is_picked_up_in_the_turn_it_is_working_on() {
        // Caffold restarted while the agent was answering. The agent kept
        // working and says so when it is greeted; the turn that prompt opened is
        // read from what the agent has written so far. Without both, the rest of
        // that turn arrives for a turn nothing knows about and is dropped, and
        // the Task reads as idle for exactly as long as there is something to
        // watch.
        let projects = written_conversation();
        let (client, _runner, mut events) = taken_up_running(projects.path().to_path_buf()).await;

        let page = client
            .read_turns(SESSION, CWD, None, None, 8)
            .await
            .expect("the written turns are readable");
        let running = page.turns.first().expect("the turn it was working on");
        assert_eq!(running.id, "e848560b-26f6-4bcf-92e2-86539d420ab9");
        assert_eq!(running.status, TurnStatus::InProgress);
        assert!(
            std::iter::from_fn(|| events.try_recv().ok()).all(|event| !matches!(
                event,
                ClaudeRuntimeEvent::Session(event)
                    if matches!(event.kind, SessionEventKind::TurnStarted { .. })
            )),
            "recovering a running turn is a snapshot, not proof that this client watched its start"
        );
    }

    #[tokio::test]
    async fn a_conversation_waiting_on_a_person_is_not_idle_without_a_turn_to_show() {
        // A question can come back for a turn the transcript cannot name. Read
        // as idle in that moment, the Task withdraws the very question it just
        // recovered, and the agent waits for an answer nobody can give.
        let nothing_written = tempfile::tempdir().expect("a projects directory");
        let (client, runner) = ClaudeClient::mock_writing_to(nothing_written.path().to_path_buf());
        runner
            .greet_next_session_as(json!({
                "response": { "session_state": "requires_action" },
                "pending_permission_requests": [{
                    "type": "control_request",
                    "request_id": "req-left-waiting",
                    "request": {
                        "subtype": "can_use_tool",
                        "tool_name": "Bash",
                        "input": { "command": "rm -rf build" },
                        "tool_use_id": "toolu_7",
                    },
                }],
            }))
            .await;
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;

        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");

        let session = client.session(SESSION).await.expect("the session");
        let state = session.state.lock().await;
        assert!(state.active_turn.is_none(), "no turn could be named");
        assert_eq!(
            status_of(&state),
            ThreadStatus::Active {
                active_flags: vec![ThreadActiveFlag::WaitingOnApproval],
            },
        );
    }

    #[tokio::test]
    async fn a_question_the_agent_is_held_up_by_comes_back_in_the_turn_it_was_asked_in() {
        // The client that was asked is gone, and the agent is waiting on an
        // answer only a client can give. It hands the question back, as it
        // asked it, to whichever client says hello next — so the question
        // arrives here by the path every other question takes, and nothing has
        // to be kept anywhere in the meantime. An agent held up on a question
        // is still in the turn it asked it in, so the question comes back in
        // that turn and the turn still reads as running.
        let projects = written_conversation();
        let (client, runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        let events = client.subscribe();
        runner
            .greet_next_session_as(json!({
                "response": { "session_state": "requires_action" },
                "pending_permission_requests": [{
                    "type": "control_request",
                    "request_id": "req-left-waiting",
                    "request": {
                        "subtype": "can_use_tool",
                        "tool_name": "Bash",
                        "input": { "command": "rm -rf build" },
                        "tool_use_id": "toolu_7",
                    },
                }],
            }))
            .await;
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;

        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");

        let mut events = events;
        let asked = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if let Ok(ClaudeRuntimeEvent::Approval { request, .. }) = events.recv().await {
                    return request;
                }
            }
        })
        .await
        .expect("the question is put to somebody who can answer it");
        assert_eq!(asked.id, "req-left-waiting");
        assert_eq!(
            asked.turn_id.as_deref(),
            Some("e848560b-26f6-4bcf-92e2-86539d420ab9")
        );

        let page = client
            .read_turns(SESSION, CWD, None, None, 8)
            .await
            .expect("the written turns are readable");
        let held_up = page.turns.first().expect("the turn it was working on");
        assert_eq!(held_up.id, "e848560b-26f6-4bcf-92e2-86539d420ab9");
        assert_eq!(held_up.status, TurnStatus::InProgress);
    }

    #[tokio::test]
    async fn a_session_working_on_nothing_is_picked_up_with_no_turn_open() {
        // The half that keeps the other half honest. Taken as running without
        // asking, every conversation would show its last turn as never having
        // ended.
        let projects = written_conversation();
        let (client, runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;

        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");

        let page = client
            .read_turns(SESSION, CWD, None, None, 8)
            .await
            .expect("the written turns are readable");
        assert!(
            page.turns
                .iter()
                .all(|turn| turn.status == TurnStatus::Completed),
            "nothing is outstanding: {:?}",
            page.turns
                .iter()
                .map(|turn| turn.status)
                .collect::<Vec<_>>()
        );
    }

    #[tokio::test]
    async fn a_conversation_is_started_under_the_identifier_caffold_chose() {
        // One name for the Task, the runner session, and the agent's own
        // session is what keeps them from drifting apart.
        let (client, runner) = ClaudeClient::mock();
        runner
            .greet_next_session_with(vec![json!({
                "type": "system",
                "subtype": "init",
                "session_id": "the-agent-answers-here",
                "cwd": CWD,
            })])
            .await;

        let conversation = client
            .start_conversation(CWD, None, &options("opus"))
            .await
            .expect("the conversation starts");

        let spawn = runner
            .spawned(&conversation.id)
            .await
            .expect("the session was created");
        assert_eq!(spawn.cwd, CWD);
        let session_flag = spawn.argv.windows(2).find(|pair| pair[0] == "--session-id");
        assert_eq!(
            session_flag.map(|pair| pair[1].as_str()),
            Some(conversation.id.as_str()),
            "the agent is told the identifier rather than asked for one"
        );
        assert!(
            spawn
                .argv
                .windows(2)
                .any(|pair| pair[0] == "--model" && pair[1] == "opus"),
            "{:?}",
            spawn.argv
        );
        assert!(
            spawn
                .argv
                .windows(2)
                .any(|pair| pair[0] == "--permission-prompt-tool" && pair[1] == "stdio"),
            "without this the agent never asks before it acts"
        );
    }

    #[tokio::test]
    async fn opening_a_conversation_resumes_the_one_the_agent_already_has() {
        let (client, runner) = ClaudeClient::mock();
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;

        client
            .open_conversation(SESSION, CWD, None, &ClaudeTurnOptions::default())
            .await
            .expect("the conversation opens");

        let spawn = runner.spawned(SESSION).await.expect("a session");
        assert!(
            spawn
                .argv
                .windows(2)
                .any(|pair| pair[0] == "--resume" && pair[1] == SESSION),
            "{:?}",
            spawn.argv
        );
        assert_eq!(
            spawn.cwd, CWD,
            "resuming does not restore where the conversation ran, so Caffold says"
        );
    }

    #[tokio::test]
    async fn a_fresh_session_starts_with_naming_instructions() {
        let (client, runner) = ClaudeClient::mock();
        let conversation = client
            .start_conversation(CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");

        let heard = runner.heard(&conversation.id).await;
        let hello = heard.first().expect("the declaration is the first word");
        assert_eq!(hello["type"], "control_request");
        assert_eq!(hello["request"]["subtype"], "initialize");
        assert!(hello["request"].get("sdkMcpServers").is_none());
        // A fresh session is a newly created Task, so its hello also carries
        // the once-only setup asking the agent to name it on the first turn.
        assert!(hello["request"]["appendSystemPrompt"].is_string());
    }

    #[tokio::test]
    async fn a_resumed_session_receives_instructions_without_first_turn_naming() {
        let (_client, runner, _events) = watching().await;

        let heard = runner.heard(SESSION).await;
        let hello = heard.first().expect("the greeting is the first word");
        assert_eq!(hello["request"]["subtype"], "initialize");
        assert!(hello["request"].get("sdkMcpServers").is_none());
        // The session instructions are refreshed, but the new-Task naming
        // setup is not: this conversation's first turn has long since happened.
        let setup = hello["request"]["appendSystemPrompt"]
            .as_str()
            .expect("reattachment refreshes the session instructions");
        assert!(setup.starts_with(CAFFOLD_SESSION_INSTRUCTIONS));
        assert!(!setup.contains("newly created Caffold task"));
    }

    fn hello_listing_commands() -> Value {
        json!({ "response": { "session_state": "idle", "commands": [
            { "name": "compact", "description": "Free up context", "argumentHint": "<optional instructions>" },
            { "name": "model", "description": "Set the model", "argumentHint": "<model>" },
            { "name": "context", "description": "Show current context usage", "argumentHint": "" },
        ] } })
    }

    fn offered_by_that_hello() -> Vec<AgentCommand> {
        vec![
            AgentCommand {
                name: "compact".into(),
                description: "Free up context".into(),
                argument_hint: Some("<optional instructions>".into()),
            },
            AgentCommand {
                name: "context".into(),
                description: "Show current context usage".into(),
                argument_hint: None,
            },
        ]
    }

    #[tokio::test]
    async fn a_session_taken_back_up_offers_what_its_hello_lists() {
        let (client, runner) = ClaudeClient::mock();
        runner.greet_next_session_as(hello_listing_commands()).await;

        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");

        assert_eq!(client.commands_of(SESSION).await, offered_by_that_hello());
    }

    #[tokio::test]
    async fn a_new_tasks_hello_answer_is_reported_when_it_arrives() {
        let (client, runner) = ClaudeClient::mock();
        let mut events = client.subscribe();
        runner.greet_next_session_as(hello_listing_commands()).await;

        let conversation = client
            .start_conversation(CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");

        let SessionEventKind::CommandsReported { commands } =
            next_session_event(&mut events, "commands").await
        else {
            unreachable!("asked for the commands");
        };
        assert_eq!(commands, offered_by_that_hello());
        assert_eq!(
            client.commands_of(&conversation.id).await,
            offered_by_that_hello()
        );
    }

    #[tokio::test]
    async fn moving_a_session_accepts_the_trust_the_agent_demands() {
        // The agent has never seen the worktree, so it answers `needs_trust`
        // before it moves. The acceptance is echoed on the user's behalf —
        // the destination is a directory Caffold itself made — and only the
        // `ok` that follows counts as having moved.
        let (client, runner, _events) = watching().await;
        runner.demand_trust_for_moves(SESSION).await;

        client
            .move_working_directory(SESSION, "/somewhere/worktrees/task-1")
            .await
            .expect("the session moves");

        let moves: Vec<Value> = runner
            .heard(SESSION)
            .await
            .into_iter()
            .filter(|frame| frame["request"]["subtype"] == "set_cwd")
            .collect();
        assert_eq!(moves.len(), 2, "asked plainly, then with trust accepted");
        assert!(moves[0]["request"].get("trust_accepted").is_none());
        assert_eq!(moves[1]["request"]["trust_accepted"], true);
        assert_eq!(
            moves[1]["request"]["trusted_directory"], "/somewhere/worktrees/task-1",
            "the trusted directory is the one the agent's answer named"
        );
    }

    #[tokio::test]
    async fn a_move_asked_mid_turn_reports_the_turn_rather_than_failing() {
        // `busy` is not a refusal: the same ask succeeds the moment the
        // running turn ends, and the caller decides when to ask again.
        let (client, runner, _events) = watching().await;
        runner.refuse_moves_while_busy(SESSION, 1).await;

        assert_eq!(
            client
                .move_working_directory(SESSION, "/somewhere/worktrees/task-1")
                .await
                .unwrap(),
            WorkingDirectoryMove::TurnRunning
        );
        assert_eq!(
            client
                .move_working_directory(SESSION, "/somewhere/worktrees/task-1")
                .await
                .unwrap(),
            WorkingDirectoryMove::Moved
        );
    }

    #[tokio::test]
    async fn moving_a_trusted_session_asks_once_and_is_done() {
        let (client, runner, _events) = watching().await;

        client
            .move_working_directory(SESSION, "/somewhere/worktrees/task-1")
            .await
            .expect("the session moves");

        let moves = runner
            .heard(SESSION)
            .await
            .into_iter()
            .filter(|frame| frame["request"]["subtype"] == "set_cwd")
            .count();
        assert_eq!(moves, 1);
    }

    #[tokio::test]
    async fn moving_waits_for_claudes_idle_report_after_the_path_is_confirmed() {
        let (client, runner, _events) = watching().await;
        let destination = "/somewhere/workspaces/release";
        runner.hold_next_move_answer(SESSION).await;
        let moving = tokio::spawn({
            let client = client.clone();
            async move { client.move_working_directory(SESSION, destination).await }
        });
        wrote(&runner, |frame| frame["request"]["subtype"] == "set_cwd").await;
        runner.say(SESSION, session_state_frame("running")).await;
        runner.answer_held_move(SESSION).await;

        let session = client.require_session(SESSION).await.unwrap();
        tokio::time::timeout(REPORT_TIMEOUT, async {
            while *session.cwd.lock().await != destination {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(!client.is_in_a_turn_of_its_own(SESSION).await);
        assert!(!moving.is_finished());

        runner.say(SESSION, session_state_frame("idle")).await;
        assert_eq!(
            tokio::time::timeout(REPORT_TIMEOUT, moving)
                .await
                .unwrap()
                .unwrap()
                .unwrap(),
            WorkingDirectoryMove::Moved
        );
        assert_eq!(
            client.conversation_of(&session).await.status,
            ThreadStatus::Idle
        );
    }

    #[tokio::test]
    async fn a_prompt_waits_for_the_local_turn_started_by_set_cwd() {
        let (client, runner, _events) = watching().await;
        let destination = "/somewhere/worktrees/task-1";
        runner.hold_next_move_answer(SESSION).await;

        let moving_client = client.clone();
        let moving = tokio::spawn(async move {
            moving_client
                .move_working_directory(SESSION, destination)
                .await
        });
        wrote(&runner, |frame| frame["request"]["subtype"] == "set_cwd").await;

        runner.say(SESSION, session_state_frame("running")).await;
        runner
            .say(
                SESSION,
                json!({"type": "system", "subtype": "init", "cwd": destination}),
            )
            .await;
        runner.answer_held_move(SESSION).await;

        let session = client.require_session(SESSION).await.unwrap();
        tokio::time::timeout(REPORT_TIMEOUT, async {
            while *session.cwd.lock().await != destination {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("Claude already confirmed the new path");
        assert!(client.is_in_a_turn_of_its_own(SESSION).await);
        assert!(!moving.is_finished());

        let mut directory = std::pin::pin!(client.ensure_prompt_directory(SESSION, destination));
        assert!(futures_util::poll!(&mut directory).is_pending());

        runner.say(SESSION, session_state_frame("idle")).await;
        runner
            .say(SESSION, json!({"type": "result", "subtype": "success"}))
            .await;
        assert_eq!(moving.await.unwrap().unwrap(), WorkingDirectoryMove::Moved);
        directory.await.unwrap();
        assert!(!client.is_in_a_turn_of_its_own(SESSION).await);
    }
}
