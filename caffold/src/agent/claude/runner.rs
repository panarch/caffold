//! Claude's runner adapter and protocol-aware test double.
//!
//! Socket transport is shared with other drivers. This owner keeps Claude
//! errors, JSON frame construction and the mock that speaks Claude's protocol.

use std::path::Path;

use caffold_runner::protocol::{SessionInfo, SpawnRequest};
use caffold_runner::{SOCKET_NAME, protocol};

use super::recovery::{Delivery, Input};
use super::{ClaudeClient, ClaudeError, config_dir};
#[cfg(test)]
use crate::agent::runner::RecoveryOutput;
use crate::agent::runner::{
    RecoveryEvent, RecoveryEvents, RunnerClient as TransportClient, RunnerError,
};
#[cfg(test)]
use tokio::sync::mpsc::UnboundedReceiver;

#[derive(Clone)]
pub(crate) enum RunnerClient {
    Socket(TransportClient),
    #[cfg(test)]
    Mock(MockRunnerHandle),
}

pub(super) struct RunnerSession {
    pub(super) info: SessionInfo,
    pub(super) frames: SessionFrames,
    pub(super) events: SessionEvents,
}

pub(super) enum SessionFrames {
    Socket(Box<Delivery>),
    #[cfg(test)]
    Mock(mock::Frames),
}

pub(super) enum SessionEvents {
    Socket(RecoveryEvents),
    #[cfg(test)]
    Mock(UnboundedReceiver<RecoveryOutput>),
}

impl SessionEvents {
    pub(super) async fn next(&mut self) -> Option<RecoveryEvent> {
        match self {
            Self::Socket(events) => events.next().await,
            #[cfg(test)]
            Self::Mock(events) => events.recv().await.map(|body| RecoveryEvent::Output {
                incarnation: "mock".into(),
                seq: 0,
                body,
            }),
        }
    }
}

impl ClaudeClient {
    /// Called before subscriptions and scheduled prompts. A failed inspection
    /// must neither kill a runner nor fail the Task store's startup.
    pub(crate) async fn upgrade_runner(&self) -> Vec<String> {
        match self.replace_old_runner().await {
            Ok(previous) => previous,
            Err(error) => {
                tracing::warn!(%error, "Could not prepare Claude runner for output recovery");
                Vec::new()
            }
        }
    }

    async fn replace_old_runner(&self) -> Result<Vec<String>, ClaudeError> {
        let status = match &self.inner.runner {
            RunnerClient::Socket(client) => client.inspect().await?,
            #[cfg(test)]
            RunnerClient::Mock(mock) => Some(mock.status().await),
        };
        if let Some(status) = status
            && needs_recovery_restart(&status.runner_version)?
        {
            let live = self.inner.runner.checked_live_sessions().await?;
            let replacement = self.restart_runtime().await?;
            if needs_recovery_restart(&replacement.runner_version)? {
                return Err(ClaudeError::Runner(
                    "The installed Claude runner needs updating".into(),
                ));
            }
            return Ok(live);
        }
        Ok(Vec::new())
    }
}

// The first Claude runner with journaled output. Keep this cutoff fixed.
fn needs_recovery_restart(version: &str) -> Result<bool, ClaudeError> {
    let version = semver::Version::parse(version)
        .map_err(|_| ClaudeError::Runner("unknown Claude runner version".into()))?;
    Ok(version
        .cmp_precedence(&semver::Version::new(0, 8, 0))
        .is_lt())
}

impl RunnerClient {
    /// Sessions run under the config directory their Task names and nothing
    /// else, so the runner that starts them inherits none.
    pub(crate) fn in_data_dir(data_dir: &Path) -> Self {
        Self::Socket(
            TransportClient::at_socket(data_dir.join(SOCKET_NAME))
                .withholding(&[config_dir::ENVIRONMENT_NAME]),
        )
    }

    pub(super) async fn open(
        &self,
        session: &str,
        spawn: SpawnRequest,
    ) -> Result<RunnerSession, ClaudeError> {
        match self {
            Self::Socket(client) => {
                let opened = client.open_current(session, spawn).await?;
                let info = opened.snapshot.session.clone();
                let delivery =
                    Delivery::new(opened.snapshot, opened.frames.clone()).inspect_err(|_| {
                        opened.frames.abandon();
                    })?;
                Ok(RunnerSession {
                    info,
                    frames: SessionFrames::Socket(Box::new(delivery)),
                    events: SessionEvents::Socket(opened.events),
                })
            }
            #[cfg(test)]
            Self::Mock(mock) => mock.open(session, spawn).await,
        }
    }

    pub(crate) async fn status(&self) -> Option<protocol::DaemonStatus> {
        match self {
            Self::Socket(client) => client.status().await,
            #[cfg(test)]
            Self::Mock(mock) => Some(mock.status().await),
        }
    }

    pub(super) fn socket_problem(&self) -> Option<String> {
        match self {
            Self::Socket(client) => client.socket_problem(),
            #[cfg(test)]
            Self::Mock(_) => None,
        }
    }

    pub(crate) async fn live_sessions(&self) -> Vec<String> {
        match self {
            Self::Socket(client) => client.retained_sessions().await,
            #[cfg(test)]
            Self::Mock(mock) => mock.live_sessions().await,
        }
    }

    pub(super) async fn checked_live_sessions(&self) -> Result<Vec<String>, ClaudeError> {
        match self {
            Self::Socket(client) => Ok(client.checked_live_sessions().await?),
            #[cfg(test)]
            Self::Mock(mock) => Ok(mock.live_sessions().await),
        }
    }

    pub(crate) async fn restart(&self) -> Result<protocol::DaemonStatus, ClaudeError> {
        match self {
            Self::Socket(client) => client.restart().await.map_err(Into::into),
            #[cfg(test)]
            Self::Mock(mock) => Ok(mock.restart().await),
        }
    }

    pub(super) async fn retire(
        &self,
        session: &str,
        incarnation: String,
    ) -> Result<(), ClaudeError> {
        match self {
            Self::Socket(client) => client
                .close_if_present(session, Some(incarnation))
                .await
                .map_err(Into::into),
            #[cfg(test)]
            Self::Mock(_) => Ok(()),
        }
    }

    pub(crate) async fn close(&self, session: &str) -> Result<(), ClaudeError> {
        match self {
            Self::Socket(client) => client
                .close_if_present(session, None)
                .await
                .map_err(Into::into),
            #[cfg(test)]
            Self::Mock(mock) => {
                mock.close(session).await;
                Ok(())
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn mock() -> (Self, MockRunnerHandle) {
        let mock = MockRunnerHandle::new();
        (Self::Mock(mock.clone()), mock)
    }

    #[cfg(test)]
    pub(super) fn is_mock(&self) -> bool {
        matches!(self, Self::Mock(_))
    }
}

impl SessionFrames {
    pub(super) async fn send(&mut self, input: Input<'_>) -> Result<(), ClaudeError> {
        match self {
            Self::Socket(delivery) => delivery.send(input).await,
            #[cfg(test)]
            Self::Mock(frames) => frames.send(input.into_frame()).await,
        }
    }

    pub(super) fn delivery(&mut self) -> Option<&mut Delivery> {
        match self {
            Self::Socket(delivery) => Some(delivery),
            #[cfg(test)]
            Self::Mock(_) => None,
        }
    }
}

impl From<RunnerError> for ClaudeError {
    fn from(error: RunnerError) -> Self {
        match error {
            RunnerError::OutcomeUnknown(message) => Self::OutcomeUnknown(message),
            RunnerError::Rejected {
                code: protocol::ErrorCode::Backpressure,
                ..
            } => Self::Busy,
            _ => Self::Runner(error.to_string()),
        }
    }
}

#[cfg(test)]
pub(crate) use mock::MockRunnerHandle;

#[cfg(test)]
mod mock {
    use super::SessionEvents;
    use super::{ClaudeError, RunnerSession, SessionFrames};
    use crate::agent::runner::RecoveryOutput;
    use caffold_runner::{
        protocol,
        protocol::{SessionInfo, SpawnRequest},
    };
    use serde_json::{Value, json};
    use std::collections::HashMap;
    use std::sync::Arc;
    use tokio::sync::{Mutex as AsyncMutex, mpsc};

    // ---------------------------------------------------------------------------
    // The stand-in
    // ---------------------------------------------------------------------------

    /// A runner that starts nothing.
    ///
    /// It is the runner and the agent at once, because from Caffold's side those
    /// are one thing reached through one pipe. A test writes what the agent says
    /// and reads what the driver wrote back, and everything between the two is the
    /// same code the real runner drives.
    #[derive(Default)]
    struct MockRunner {
        state: AsyncMutex<MockRunnerState>,
    }

    #[derive(Default)]
    struct MockRunnerState {
        previous_version: Option<String>,
        sessions: HashMap<String, MockSession>,
        /// What the next session created will say the moment it is attached.
        greeting: Vec<Value>,
        /// What the next session created will answer when it is greeted: the state
        /// it was already in, and the questions it is already held up by.
        hello: Value,
    }

    /// A session that has just started and is holding nothing up.
    fn default_hello() -> Value {
        serde_json::json!({ "response": { "session_state": "idle" } })
    }

    struct MockSession {
        mcp_servers: Vec<Value>,
        during_mcp_registration: Vec<Value>,
        mcp_error: Option<String>,
        spawn: SpawnRequest,
        /// What this session answers when it is greeted.
        hello: Value,
        agent: mpsc::UnboundedSender<RecoveryOutput>,
        heard: Vec<Value>,
        /// Keep the mock's frames available to assertions after the reader
        /// observes exit. The socket tests cover draining and retiring a child.
        exited: bool,
        /// Hand every prompt back marked as a replay, the way a session an
        /// earlier Caffold started with `--replay-user-messages` still does.
        hands_prompts_back: bool,
        /// Refuse the next frame before it reaches the agent, the way the daemon
        /// refuses a `SessionSendRecovery` it cannot accept.
        reject_next_send: Option<String>,
        distrusts_moves: bool,
        refuses_moves: u32,
        holds_next_move: bool,
        held_move_answer: Option<Value>,
        holds_next_stop: bool,
        /// The request a held-back stop is answered under.
        held_stop: Option<String>,
    }

    /// What a test speaks to a stand-in runner through.
    #[derive(Clone)]
    pub(crate) struct MockRunnerHandle(Arc<MockRunner>);

    pub(crate) struct Frames {
        session: String,
        runner: Arc<MockRunner>,
    }

    impl Frames {
        pub(super) async fn send(&mut self, frame: Value) -> Result<(), ClaudeError> {
            self.runner.heard(&self.session, frame).await
        }
    }

    impl MockRunnerHandle {
        pub(super) fn new() -> Self {
            Self(Arc::new(MockRunner::default()))
        }

        pub(super) async fn open(
            &self,
            session: &str,
            spawn: SpawnRequest,
        ) -> Result<RunnerSession, ClaudeError> {
            MockRunner::open(&self.0, session, spawn).await
        }

        pub(super) async fn status(&self) -> protocol::DaemonStatus {
            self.0.status().await
        }

        pub(super) async fn report_previous_version(&self, version: &str) {
            self.0.state.lock().await.previous_version = Some(version.to_owned());
        }

        pub(super) async fn live_sessions(&self) -> Vec<String> {
            self.0.state.lock().await.sessions.keys().cloned().collect()
        }

        pub(super) async fn restart(&self) -> protocol::DaemonStatus {
            self.0.restart().await
        }

        pub(super) async fn close(&self, session: &str) {
            self.0.close(session).await
        }
    }

    impl MockRunner {
        async fn open(
            runner: &Arc<Self>,
            session: &str,
            spawn: SpawnRequest,
        ) -> Result<RunnerSession, ClaudeError> {
            let mut state = runner.state.lock().await;
            let (sender, receiver) = mpsc::unbounded_channel();
            for frame in state.greeting.drain(..).collect::<Vec<_>>() {
                let _ = sender.send(RecoveryOutput::Frame(frame.to_string()));
            }

            let hello = std::mem::replace(&mut state.hello, default_hello());
            // An exited mock represents an already retired child. Opening
            // that name again counts toward the driver's start spacing.
            let spawned = match state.sessions.get(session) {
                Some(held) => held.exited,
                None => true,
            };
            let mcp_servers = state
                .sessions
                .get(session)
                .filter(|_| !spawned)
                .map(|previous| previous.mcp_servers.clone())
                .unwrap_or_default();
            state.sessions.insert(
                session.to_string(),
                MockSession {
                    mcp_servers,
                    during_mcp_registration: Vec::new(),
                    mcp_error: None,
                    spawn,
                    hello,
                    agent: sender,
                    heard: Vec::new(),
                    exited: false,
                    hands_prompts_back: false,
                    reject_next_send: None,
                    distrusts_moves: false,
                    refuses_moves: 0,
                    holds_next_move: false,
                    held_move_answer: None,
                    holds_next_stop: false,
                    held_stop: None,
                },
            );

            Ok(RunnerSession {
                info: SessionInfo {
                    session: session.to_string(),
                    state: protocol::SessionState::Running,
                    pid: Some(4242),
                    attached: true,
                    spawned,
                    exit_code: None,
                    incarnation: None,
                },
                frames: SessionFrames::Mock(Frames {
                    session: session.to_string(),
                    runner: runner.clone(),
                }),
                events: SessionEvents::Mock(receiver),
            })
        }

        async fn heard(&self, session: &str, frame: Value) -> Result<(), ClaudeError> {
            let mut state = self.state.lock().await;
            let Some(existing) = state.sessions.get_mut(session) else {
                return Err(ClaudeError::Runner(format!(
                    "UnknownSession: no session named {session}"
                )));
            };
            if let Some(message) = existing.reject_next_send.take() {
                return Err(ClaudeError::Runner(message));
            }
            // The agent files a message under the name on its frame, and Caffold
            // reads the turn back by that name. A stand-in that took a nameless
            // message would let a turn be split without any test noticing.
            if frame["type"] == "user" && !frame["uuid"].is_string() {
                return Err(ClaudeError::Protocol(format!(
                    "a user message sent to {session} carries no name"
                )));
            }

            let holds_stop = frame["type"] == "control_request"
                && frame["request"]["subtype"] == "interrupt"
                && std::mem::take(&mut existing.holds_next_stop);
            if holds_stop {
                existing.held_stop = frame["request_id"].as_str().map(str::to_string);
            }

            // Measured against CLI 2.1.316: only a session started in
            // `bypassPermissions`, or allowed to enter it, can be switched in.
            let argv = &existing.spawn.argv;
            if frame["type"] == "control_request"
                && frame["request"]["subtype"] == "set_permission_mode"
                && frame["request"]["mode"] == "bypassPermissions"
                && !argv
                    .iter()
                    .any(|argument| argument == "--allow-dangerously-skip-permissions")
                && !argv
                    .windows(2)
                    .any(|pair| pair[0] == "--permission-mode" && pair[1] == "bypassPermissions")
                && let Some(request_id) = frame["request_id"].as_str()
            {
                let refusal = serde_json::json!({ "type": "control_response", "response": {
                    "subtype": "error",
                    "request_id": request_id,
                    "error": "Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions",
                    "error_code": "bypass_not_launched",
                } });
                let _ = existing
                    .agent
                    .send(RecoveryOutput::Frame(refusal.to_string()));
                existing.heard.push(frame);
                return Ok(());
            }

            // The agent answers what it is asked. A stand-in that stayed silent
            // would not stand in for it: every caller waiting on a control request
            // would wait out its whole timeout.
            if !holds_stop
                && frame["type"] == "control_request"
                && let Some(request_id) = frame["request_id"].as_str()
            {
                let mut body = if frame["request"]["subtype"] == "initialize" {
                    existing.hello.clone()
                } else if frame["request"]["subtype"] == "mcp_status" {
                    serde_json::json!({"response":{"mcpServers":existing.mcp_servers}})
                } else if frame["request"]["subtype"] == "mcp_set_servers" {
                    for event in existing.during_mcp_registration.drain(..) {
                        let _ = existing
                            .agent
                            .send(RecoveryOutput::Frame(event.to_string()));
                    }

                    if let Some(error) = existing.mcp_error.take() {
                        serde_json::json!({"response":{"errors":{"caffold":error}}})
                    } else {
                        let tools: Vec<_> = argv
                            .windows(2)
                            .filter(|p| p[0] == "--allowedTools")
                            .filter_map(|p| p[1].strip_prefix("mcp__caffold__"))
                            .map(|name| serde_json::json!({"name":name}))
                            .collect();
                        existing.mcp_servers.retain(|s| s["scope"] != "dynamic");
                        existing.mcp_servers.push(serde_json::json!({
                            "name":"caffold","scope":"dynamic","status":"connected",
                            "config":frame["request"]["servers"]["caffold"],"tools":tools
                        }));
                        serde_json::json!({"response":{"added":["caffold"],"removed":[],"errors":{}}})
                    }
                } else if frame["request"]["subtype"] == "set_cwd" {
                    // The real agent moves only between turns and demands trust
                    // for a directory it has not seen; a stand-in that always
                    // moved would leave both halves of the dance untested.
                    if existing.refuses_moves > 0 {
                        existing.refuses_moves -= 1;
                        serde_json::json!({ "response": {
                            "status": "rejected",
                            "reason": "busy",
                            "message": "A turn is in progress.",
                        } })
                    } else if existing.distrusts_moves && frame["request"]["trust_accepted"] != true
                    {
                        serde_json::json!({ "response": {
                            "status": "needs_trust",
                            "directory": frame["request"]["path"],
                        } })
                    } else {
                        serde_json::json!({ "response": {
                            "status": "ok",
                            "cwd": frame["request"]["path"],
                            "changed": true,
                            "transcript_relocated": true,
                        } })
                    }
                } else if frame["request"]["subtype"] == "set_model" {
                    json!({"response":{"model":frame["request"]["model"]}})
                } else if frame["request"]["subtype"] == "set_permission_mode" {
                    json!({"response":{"mode":frame["request"]["mode"]}})
                } else if frame["request"]["subtype"] == "get_settings" {
                    let mut applied = json!({});
                    let mut effective = json!({});

                    for sent in &existing.heard {
                        let request = &sent["request"];
                        if request["subtype"] == "set_model" {
                            applied["model"] = request["model"].clone();
                        }
                        if request["subtype"] == "apply_flag_settings" {
                            if let Some(level) = request["settings"].get("effortLevel") {
                                applied["effort"] = level.clone();
                                effective["effortLevel"] = level.clone();
                            }
                            if let Some(fast) = request["settings"].get("fastMode") {
                                effective["fastMode"] = fast.clone();
                            }
                        }
                    }

                    json!({"response":{"applied":applied,"effective":effective}})
                } else if frame["request"]["subtype"] == "get_context_usage" {
                    // Trimmed from what the agent answered after one short turn:
                    // what Caffold reads, beside some of what it does not.
                    serde_json::json!({ "response": {
                        "totalTokens": 29_669,
                        "maxTokens": 200_000,
                        "percentage": 15,
                        "autoCompactThreshold": 167_000,
                        "categories": [{ "name": "Messages", "tokens": 1 }],
                        "apiUsage": {
                            "input_tokens": 10,
                            "output_tokens": 61,
                            "cache_creation_input_tokens": 7_780,
                            "cache_read_input_tokens": 13_796,
                        },
                    } })
                } else {
                    serde_json::json!({ "response": {} })
                };

                let moved =
                    frame["request"]["subtype"] == "set_cwd" && body["response"]["status"] == "ok";
                body["subtype"] = serde_json::json!("success");
                body["request_id"] = serde_json::json!(request_id);
                let answer = serde_json::json!({ "type": "control_response", "response": body });
                if moved && std::mem::take(&mut existing.holds_next_move) {
                    existing.held_move_answer = Some(answer);
                } else {
                    let _ = existing
                        .agent
                        .send(RecoveryOutput::Frame(answer.to_string()));
                }
            }

            // A session started with `--replay-user-messages` hands a prompt back
            // under the name it was sent with. Sessions started now are not, and
            // say nothing until they have something to say.
            if frame["type"] == "user" && existing.hands_prompts_back {
                let mut replay = frame.clone();
                replay["isReplay"] = serde_json::json!(true);
                let _ = existing
                    .agent
                    .send(RecoveryOutput::Frame(replay.to_string()));
            }

            existing.heard.push(frame);
            Ok(())
        }

        /// End a session as the daemon does: the child is stopped and its exit
        /// reported before the session is forgotten.
        async fn close(&self, session: &str) {
            let mut state = self.state.lock().await;
            if let Some(held) = state.sessions.remove(session) {
                let _ = held.agent.send(RecoveryOutput::Exit(None));
            }
        }

        /// Restart as the real runner restarts: every session ends, and the
        /// replacement holds nothing.
        async fn restart(&self) -> protocol::DaemonStatus {
            let mut state = self.state.lock().await;
            state.previous_version = None;
            for (_, session) in state.sessions.drain() {
                let _ = session.agent.send(RecoveryOutput::Exit(Some(0)));
            }
            drop(state);
            self.status().await
        }

        /// Answer as the real runner answers, holding whatever the test opened.
        async fn status(&self) -> protocol::DaemonStatus {
            let state = self.state.lock().await;
            protocol::DaemonStatus {
                protocol_version: protocol::PROTOCOL_VERSION,
                runner_version: state.previous_version.as_deref().unwrap_or("0.8.0").into(),
                pid: 4242,
                socket: "stand-in".to_string(),
                sessions: state.sessions.len(),
                recovery_version: Some(protocol::RECOVERY_VERSION),
                idle_timeout_secs: Some(600),
                unsubscribed_for_secs: None,
            }
        }
    }

    impl MockRunnerHandle {
        /// What the next session created will say as soon as it is attached.
        ///
        /// A driver that opens a conversation waits for the agent to introduce
        /// itself before it answers, so the greeting has to be there before the
        /// session is.
        pub(crate) async fn greet_next_session_with(&self, frames: Vec<Value>) {
            self.0.state.lock().await.greeting = frames;
        }

        /// What the next session created will answer when it is greeted.
        ///
        /// A session the runner held across a restart of the client answers with
        /// the state it was already in and the questions it is already held up by,
        /// and that answer is the only way the client learns either.
        pub(crate) async fn greet_next_session_as(&self, hello: Value) {
            self.0.state.lock().await.hello = hello;
        }

        /// Say one more thing as the agent, now.
        pub(crate) async fn say(&self, session: &str, frame: Value) {
            let state = self.0.state.lock().await;
            if let Some(held) = state.sessions.get(session) {
                let _ = held.agent.send(RecoveryOutput::Frame(frame.to_string()));
            }
        }

        /// Hand every prompt back, as a session an earlier Caffold started with
        /// `--replay-user-messages` still does.
        pub(crate) async fn hand_prompts_back(&self, session: &str) {
            let mut state = self.0.state.lock().await;
            if let Some(held) = state.sessions.get_mut(session) {
                held.hands_prompts_back = true;
            }
        }

        /// Refuse the next frame before the agent hears it.
        pub(crate) async fn reject_next_send(&self, session: &str, message: &str) {
            let mut state = self.0.state.lock().await;
            if let Some(held) = state.sessions.get_mut(session) {
                held.reject_next_send = Some(message.to_string());
            }
        }

        /// Demand trust before the next move, the way the real agent does for a
        /// directory it has not seen.
        pub(crate) async fn demand_trust_for_moves(&self, session: &str) {
            let mut state = self.0.state.lock().await;
            if let Some(held) = state.sessions.get_mut(session) {
                held.distrusts_moves = true;
            }
        }

        /// Refuse the next `times` moves as mid-turn, the way the real agent does
        /// while a turn is running.
        pub(crate) async fn refuse_moves_while_busy(&self, session: &str, times: u32) {
            let mut state = self.0.state.lock().await;
            if let Some(held) = state.sessions.get_mut(session) {
                held.refuses_moves = times;
            }
        }

        /// Hold back the answer to the next move that lands, until
        /// [`Self::answer_held_move`].
        ///
        /// The real agent moves what it wrote into the new directory first and
        /// answers only once it has settled there, so a move can be done and not
        /// yet answered.
        pub(crate) async fn hold_next_move_answer(&self, session: &str) {
            let mut state = self.0.state.lock().await;
            if let Some(held) = state.sessions.get_mut(session) {
                held.holds_next_move = true;
            }
        }

        /// Send the move answer held back.
        pub(crate) async fn answer_held_move(&self, session: &str) {
            let mut state = self.0.state.lock().await;
            if let Some(held) = state.sessions.get_mut(session)
                && let Some(answer) = held.held_move_answer.take()
            {
                let _ = held.agent.send(RecoveryOutput::Frame(answer.to_string()));
            }
        }

        /// Hold back the answer to the next stop, until
        /// [`Self::answer_held_stop`].
        ///
        /// The real agent answers a stop a moment before the stopped turn's
        /// result, and names in that answer what it cancelled with the turn.
        pub(crate) async fn hold_next_stop_answer(&self, session: &str) {
            let mut state = self.0.state.lock().await;
            if let Some(held) = state.sessions.get_mut(session) {
                held.holds_next_stop = true;
            }
        }

        /// Answer the stop held back with the `receipt` the agent gives, which says
        /// what it cancelled along with the turn.
        pub(crate) async fn answer_held_stop(&self, session: &str, receipt: Value) {
            let mut state = self.0.state.lock().await;
            if let Some(held) = state.sessions.get_mut(session)
                && let Some(request_id) = held.held_stop.take()
            {
                let answer = serde_json::json!({ "type": "control_response", "response": {
                    "subtype": "success",
                    "request_id": request_id,
                    "response": receipt,
                } });
                let _ = held.agent.send(RecoveryOutput::Frame(answer.to_string()));
            }
        }

        /// Go away without a word, the way a runner killed outright does.
        ///
        /// Distinct from the agent exiting, which is something the runner is there
        /// to report. Here the reporting itself stops.
        pub(crate) async fn vanish(&self, session: &str) {
            self.0.state.lock().await.sessions.remove(session);
        }

        /// End the session as the agent exiting.
        pub(crate) async fn exit(&self, session: &str, code: Option<i32>) {
            let mut state = self.0.state.lock().await;
            if let Some(held) = state.sessions.get_mut(session) {
                held.exited = true;
                let _ = held.agent.send(RecoveryOutput::Exit(code));
            }
        }

        pub(crate) async fn set_mcp_status(&self, id: &str, servers: Vec<Value>) {
            self.0
                .state
                .lock()
                .await
                .sessions
                .get_mut(id)
                .unwrap()
                .mcp_servers = servers;
        }

        pub(in crate::agent::claude) async fn during_mcp_registration(
            &self,
            id: &str,
            events: Vec<Value>,
        ) {
            let mut state = self.0.state.lock().await;
            let session = state.sessions.get_mut(id).unwrap();
            session.during_mcp_registration = events;
        }

        pub(crate) async fn fail_next_mcp_connection(&self, id: &str, message: &str) {
            self.0
                .state
                .lock()
                .await
                .sessions
                .get_mut(id)
                .unwrap()
                .mcp_error = Some(message.to_string());
        }

        /// Everything the driver wrote to that session.
        pub(crate) async fn heard(&self, session: &str) -> Vec<Value> {
            let state = self.0.state.lock().await;
            state
                .sessions
                .get(session)
                .map(|held| held.heard.clone())
                .unwrap_or_default()
        }

        /// What the session was asked to do, without the housekeeping around it.
        ///
        /// Every session is greeted the moment it opens, so a test about prompts
        /// has to say that prompts are what it means.
        pub(crate) async fn prompts(&self, session: &str) -> Vec<Value> {
            self.heard(session)
                .await
                .into_iter()
                .filter(|frame| frame["type"] == "user")
                .collect()
        }

        /// How the session was started.
        pub(crate) async fn spawned(&self, session: &str) -> Option<SpawnRequest> {
            let state = self.0.state.lock().await;
            state.sessions.get(session).map(|held| held.spawn.clone())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn startup_replaces_the_old_runner_once_and_leaves_an_unknown_version_alone() {
        for version in ["0.7.2", "0.7.3", "0.8.0-rc.1"] {
            let (client, runner) = ClaudeClient::mock();
            let options = Default::default();
            let old = client
                .start_conversation("/project", None, &options)
                .await
                .unwrap();
            let next = client.mock_successor();

            runner.report_previous_version("unknown").await;
            assert!(next.upgrade_runner().await.is_empty());
            assert!(runner.spawned(&old.id).await.is_some());

            runner.report_previous_version(version).await;
            assert_eq!(next.upgrade_runner().await, std::slice::from_ref(&old.id));
            assert!(runner.spawned(&old.id).await.is_none());

            let new = next
                .start_conversation("/project", None, &options)
                .await
                .unwrap();
            assert!(next.mock_successor().upgrade_runner().await.is_empty());
            assert!(runner.spawned(&new.id).await.is_some());
            assert!(runner.prompts(&new.id).await.is_empty());
        }
    }

    #[test]
    fn only_runners_before_the_recovery_cutover_need_replacement() {
        for version in [
            "0.6.9",
            "0.7.2",
            "0.7.3",
            "0.7.3+build",
            "0.7.10",
            "0.8.0-rc.1",
        ] {
            assert!(needs_recovery_restart(version).unwrap());
        }
        for version in ["0.8.0", "0.8.0+build", "0.8.1", "0.9.0"] {
            assert!(!needs_recovery_restart(version).unwrap());
        }
        assert!(needs_recovery_restart("unknown").is_err());
    }

    #[test]
    fn a_mock_has_no_socket_problem() {
        let (mock, _handle) = RunnerClient::mock();
        assert_eq!(mock.socket_problem(), None, "a mock has no socket to cap");
    }
}
