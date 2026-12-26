//! Recover one Claude process. The runner knows the sequence and the child.
//! This driver alone knows what must survive between two Claude frames.

mod progress;

use std::sync::Arc;

use caffold_runner::protocol::RecoverySnapshot;
use serde_json::Value;
use serde_json::value::to_raw_value;

use self::progress::Progress;
use super::runner::SessionEvents;
use super::{
    ClaudeClient, ClaudeError, ClaudeRuntimeEvent, ControlRequestFrame, Session, SessionState,
    StreamFrame, protocol,
};
use crate::agent::http_mcp::redact_mcp_capabilities;
use crate::agent::runner::{RecoveryEvent, RecoveryFrames, RecoveryOutput};

// Preserve the driver's intent until the runner accepts the frame. Both a
// settings change and a prompt are "user" on the wire. Redirecting a question
// to chat looks like a denial, but nobody declined a tool.
pub(super) enum Input<'a> {
    Prompt {
        id: &'a str,
        frame: Value,
        state: &'a SessionState,
    },
    Settings(Value),
    Request(&'a str, Value),
    Answer {
        id: &'a str,
        body: Value,
        declined: Option<&'a str>,
    },
}

impl Input<'_> {
    pub(super) fn into_frame(self) -> Value {
        match self {
            Self::Prompt { frame, .. } | Self::Settings(frame) => frame,
            Self::Request(id, body) => protocol::control_request(id, body),
            Self::Answer { id, body, .. } => protocol::control_response(id, body),
        }
    }
}

pub(super) struct Delivery {
    pub(super) writer: RecoveryFrames,
    through: u64,
    replay_until: Option<u64>,
    progress: Progress,
}

impl ClaudeClient {
    /// Apply the frozen prefix with publication and control effects disabled.
    /// New output is withheld by the runner until finish_replay succeeds.
    pub(super) async fn replay(
        &self,
        session: &Arc<Session>,
        events: &mut SessionEvents,
        exited: bool,
    ) -> Result<(), ClaudeError> {
        let Some(progress) = session
            .frames
            .lock()
            .await
            .delivery()
            .map(|d| d.progress.clone())
        else {
            return Ok(());
        };
        let filed = if progress.has_turn() {
            let cwd = session.cwd.lock().await.clone();
            self.newest_filed_turn(&cwd, session.config_dir.as_deref(), &session.id)
                .await
        } else {
            None
        };
        let retired = progress.exited();
        progress.restore(&mut *session.state.lock().await, filed);
        if retired {
            return Ok(());
        }
        loop {
            let event = events
                .next()
                .await
                .ok_or_else(|| ClaudeError::Runner("runner went away during replay".into()))?;
            let fence = matches!(
                event,
                RecoveryEvent::Output {
                    body: RecoveryOutput::Fence,
                    ..
                }
            );
            if self.receive(session, event).await? {
                return Ok(());
            }
            if fence {
                break;
            }
        }
        // Exited can be visible before the pipe reader appends its last frame.
        while exited && !session.state.lock().await.ended {
            let event = events
                .next()
                .await
                .ok_or_else(|| ClaudeError::Runner("missing final Claude output".into()))?;
            self.receive(session, event).await?;
        }
        Ok(())
    }

    pub(super) async fn receive(
        &self,
        session: &Arc<Session>,
        event: RecoveryEvent,
    ) -> Result<bool, ClaudeError> {
        let (child, seq, body) = match event {
            RecoveryEvent::Diagnostic(line) => {
                self.publish(ClaudeRuntimeEvent::Diagnostic {
                    message: format!("claude {}: {}", session.id, redact_mcp_capabilities(&line)),
                });
                return Ok(false);
            }
            RecoveryEvent::ProtocolFailure(message) => return Err(ClaudeError::Protocol(message)),
            RecoveryEvent::Output {
                incarnation,
                seq,
                body,
            } => (incarnation, seq, body),
        };

        let _transition = session.transition.lock().await;
        let fence = matches!(body, RecoveryOutput::Fence);
        let exit = matches!(
            body,
            RecoveryOutput::Exit(_) | RecoveryOutput::TransportError(_)
        );
        if let Some(delivery) = session.frames.lock().await.delivery() {
            delivery.check(&child, seq, fence)?;
        }

        match body {
            RecoveryOutput::Frame(line) => {
                let frame = serde_json::from_str::<StreamFrame>(&line)
                    .map_err(|_| ClaudeError::Protocol("malformed Claude output".into()))?;
                if let Some(delivery) = session.frames.lock().await.delivery() {
                    delivery.progress.observe_frame(&frame)?;
                }
                self.apply_frame(session, frame).await;
            }
            RecoveryOutput::Exit(code) => self.handle_exit(session, code).await,
            RecoveryOutput::TransportError(message) => {
                // A failed pipe cannot answer another prompt. Record the
                // failure before retiring this exact child, even on replay.
                self.publish(ClaudeRuntimeEvent::Diagnostic {
                    message: ClaudeError::OutcomeUnknown(redact_mcp_capabilities(&message))
                        .to_string(),
                });
                self.handle_exit(session, None).await;
            }
            RecoveryOutput::Fence => {}
        }

        let state = session.state.lock().await;
        if let Some(delivery) = session.frames.lock().await.delivery() {
            delivery.applied(&state, seq, fence).await?;
        }
        Ok(exit)
    }
}

impl Delivery {
    pub(super) fn new(
        snapshot: RecoverySnapshot,
        writer: RecoveryFrames,
    ) -> Result<Self, ClaudeError> {
        let progress = Progress::read(&snapshot)?;
        Ok(Self {
            writer,
            through: snapshot.acknowledged,
            replay_until: Some(snapshot.fence),
            progress,
        })
    }

    pub(super) fn observe(&mut self, request: &ControlRequestFrame) -> Result<(), ClaudeError> {
        self.progress.observe(request)
    }

    pub(super) fn incarnation(&self) -> &str {
        &self.progress.child
    }

    pub(super) fn answered(&self, id: &str) -> bool {
        self.progress.answered(id)
    }

    pub(super) async fn send(&mut self, input: Input<'_>) -> Result<(), ClaudeError> {
        if self.replay_until.is_some() || self.progress.exited() {
            return Err(ClaudeError::Runner("Claude is not ready for input".into()));
        }

        let mut next = self.progress.clone();
        next.record_input(&input)?;
        let raw = to_raw_value(&input.into_frame())
            .map_err(|error| ClaudeError::Protocol(error.to_string()))?;
        self.writer.send(self.through, next.encode()?, raw).await?;
        self.progress = next;
        Ok(())
    }

    fn check(&self, child: &str, seq: u64, fence: bool) -> Result<(), ClaudeError> {
        let valid = if fence {
            self.replay_until == Some(seq) && seq == self.through
        } else {
            !self.progress.exited()
                && self.through.checked_add(1) == Some(seq)
                && self.replay_until.is_none_or(|end| seq <= end)
        };
        if child != self.incarnation() || !valid {
            return Err(ClaudeError::Protocol(
                "inconsistent Claude output sequence or replay fence".into(),
            ));
        }
        Ok(())
    }

    // The caller holds session state, then the delivery lock, just as input
    // acceptance does. A late acknowledgement cannot undo an accepted input.
    async fn applied(
        &mut self,
        state: &SessionState,
        seq: u64,
        fence: bool,
    ) -> Result<(), ClaudeError> {
        self.progress.capture(state);
        let checkpoint = self.progress.encode()?;
        if fence {
            self.writer.finish_replay(seq, checkpoint).await?;
            self.replay_until = None;
        } else {
            self.writer.checkpoint(seq, checkpoint).await?;
        }
        self.through = seq;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::fs;
    use std::path::Path;
    use std::time::Duration;

    use caffold_runner::client::Client;
    use caffold_runner::daemon;
    use caffold_runner::protocol::{
        ReplyBody, Request, SessionInfo, SessionState as ChildState, SpawnRequest,
    };
    use serde_json::json;
    use tokio::task::LocalSet;

    use super::*;
    use crate::agent::TurnOrigin;
    use crate::agent::claude::runner::RunnerClient;
    use crate::agent::claude::{
        ApprovalDecision, ClaudeTurnOptions, SessionActivity, config_dir, mcp,
    };
    use crate::agent::http_mcp::{McpSessionSigner, TaskMcpBindings};
    use crate::agent::role::ConversationRole;
    use crate::agent::runner::RunnerClient as Transport;

    #[tokio::test]
    async fn a_foreign_checkpoint_never_reaches_a_new_hello_and_releases_its_lease() {
        with_runner(async |root, transport, observer| {
            let checkpoint = Progress::new("held", "previous").encode().unwrap();
            let spawn = SpawnRequest {
                argv: vec!["/bin/cat".into()],
                cwd: root.display().to_string(),
                env: BTreeMap::new(),
            };
            create(observer, spawn.clone(), checkpoint.clone()).await;
            let driver = RunnerClient::Socket(transport.clone());
            assert!(matches!(
                driver.open("held", spawn.clone()).await,
                Err(ClaudeError::Protocol(_))
            ));
            wait_for_child(observer, |s| !s.attached).await;

            let next = transport.open_current("held", spawn).await.unwrap();
            assert_eq!(next.snapshot.fence, 0);
            assert_eq!(next.snapshot.checkpoint, checkpoint);
        })
        .await;
    }

    #[tokio::test]
    async fn a_child_that_exited_offline_is_drained_without_starting_a_replacement() {
        with_runner(async |root, transport, observer| {
            let cwd = root.to_str().unwrap();
            let client = driver(&transport, root);
            for output in [r#"{"type":"system","subtype":"future"}"#, "invalid-json"] {
                let spawn = SpawnRequest {
                    argv: vec!["/bin/echo".into(), output.into()],
                    cwd: cwd.into(),
                    env: BTreeMap::new(),
                };
                create(observer, spawn, String::new()).await;
                wait_for_child(observer, |s| s.state == ChildState::Exited).await;
                assert_eq!(transport.retained_sessions().await, ["held"]);

                let mut events = client.subscribe();
                let opened = client.open_conversation("held", cwd, None, &Default::default()).await;
                assert!(matches!(opened, Err(ClaudeError::Runner(message)) if message.contains("exited")));
                assert!(matches!(events.try_recv(), Ok(ClaudeRuntimeEvent::TranscriptChanged { .. })));
                assert!(matches!(events.try_recv(), Ok(ClaudeRuntimeEvent::Closed { .. })));
                assert!(sessions(observer).await.is_empty());
            }
        }).await;
    }

    #[tokio::test]
    async fn an_acknowledged_exit_is_retired_after_a_disconnect() {
        with_runner(async |root, transport, observer| {
            let spawn = SpawnRequest {
                argv: vec!["/bin/sh".into(), "-c".into(), "exit 0".into()],
                cwd: root.display().to_string(),
                env: BTreeMap::new(),
            };
            let mut opened = transport.open_current("held", spawn).await.unwrap();
            let mut progress = Progress::read(&opened.snapshot).unwrap();
            let mut event = opened.events.next().await.unwrap();
            if let RecoveryEvent::Output {
                body: RecoveryOutput::Fence,
                seq,
                ..
            } = event
            {
                opened
                    .frames
                    .finish_replay(seq, progress.encode().unwrap())
                    .await
                    .unwrap();
                event = opened.events.next().await.unwrap();
            }
            let RecoveryEvent::Output {
                body: RecoveryOutput::Exit(Some(0)),
                seq,
                ..
            } = event
            else {
                panic!("expected exit, got {event:?}");
            };
            progress.capture(&SessionState {
                ended: true,
                ..Default::default()
            });
            opened
                .frames
                .checkpoint(seq, progress.encode().unwrap())
                .await
                .unwrap();
            transport.disconnect().await;
            wait_for_child(observer, |child| !child.attached).await;

            let client = driver(&transport, root);
            let result = client
                .open_conversation("held", root.to_str().unwrap(), None, &Default::default())
                .await;
            assert!(
                matches!(result, Err(ClaudeError::Runner(message)) if message.contains("exited"))
            );
            assert!(sessions(observer).await.is_empty());
        })
        .await;
    }

    #[tokio::test]
    async fn a_replayed_question_waits_for_hello_and_a_single_answer_in_the_original_turn() {
        with_runner(recover_questions).await;
    }

    #[tokio::test]
    async fn resuming_a_settings_command_does_not_reopen_the_previous_turn() {
        for finish_during_hello in [false, true] {
            with_runner(async |root, transport, observer| {
                resume_settings(root, transport, observer, finish_during_hello).await;
            })
            .await;
        }
    }

    async fn resume_settings(
        root: &Path,
        transport: Transport,
        observer: &mut Client,
        finish_during_hello: bool,
    ) {
        let cwd = root.to_str().unwrap();
        create(observer, fake_child(cwd), String::new()).await;
        let first = driver(&transport, root);
        let earlier = json!({
            "type": "user", "uuid": "earlier", "timestamp": "2026-09-05T10:00:00.000Z",
            "promptSource": "sdk", "message": { "role": "user", "content": "first" }
        });
        first.write_test_transcript(cwd, "held", &earlier.to_string());
        assert_eq!(
            first.newest_filed_turn(cwd, None, "held").await.unwrap().id,
            "earlier"
        );
        if finish_during_hello {
            fs::write(root.join("during-hello"), "").unwrap();
        }
        first
            .open_conversation("held", cwd, None, &Default::default())
            .await
            .unwrap();
        let session = first.require_session("held").await.unwrap();
        tokio::select! {
            result = first.ask_quietly(&session, "/effort high") => panic!("early result: {result:?}"),
            () = wait_for_file(root, "changing") => {}
        }
        transport.disconnect().await;
        wait_for_child(observer, |s| !s.attached).await;

        let second = driver(&transport, root);
        second
            .open_conversation("held", cwd, None, &Default::default())
            .await
            .unwrap();
        let resumed = second.require_session("held").await.unwrap();
        {
            let state = resumed.state.lock().await;
            assert_eq!(state.quiet_turn.is_none(), finish_during_hello);
            assert!(state.active_turn.is_none());
        }
        if !finish_during_hello {
            assert!(matches!(second.wait_for_no_running_turn(&resumed).await,
                Err(ClaudeError::Agent(message)) if message.contains("settings")));
            assert!(matches!(
                second.ask_quietly(&resumed, "/effort low").await,
                Err(ClaudeError::TurnRunning(_))
            ));
        }
        fs::write(root.join("finish-settings"), "").unwrap();
        while resumed.state.lock().await.quiet_turn.is_some() {
            tokio::task::yield_now().await;
        }
        assert!(resumed.state.lock().await.active_turn.is_none());
        second.close_conversation("held").await.unwrap();
    }

    async fn wait_for_file(root: &Path, name: &str) {
        while !root.join(name).exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    fn fake_child(cwd: &str) -> SpawnRequest {
        let mut argv = vec![
            "/usr/bin/python3".into(),
            "-u".into(),
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src/agent/claude/recovery/fixtures/fake_claude.py")
                .display()
                .to_string(),
        ];
        argv.extend(mcp::tool_names(ConversationRole::Task));
        SpawnRequest {
            argv,
            cwd: cwd.into(),
            env: BTreeMap::new(),
        }
    }

    async fn recover_questions(root: &Path, transport: Transport, observer: &mut Client) {
        let cwd = root.to_str().unwrap();
        let original = create(observer, fake_child(cwd), String::new()).await;
        let first = driver(&transport, root);
        let options = ClaudeTurnOptions::default();
        first
            .open_conversation("held", cwd, None, &options)
            .await
            .unwrap();
        let turn = first
            .start_turn("held", "same words", &[], &options)
            .await
            .unwrap();
        first
            .steer_turn("held", &turn.id, "also this", &[])
            .await
            .unwrap();
        transport.disconnect().await;
        wait_for_child(observer, |s| !s.attached).await;

        fs::write(root.join("detached"), "").unwrap();
        wait_for_file(root, "emitted").await;
        wait_for_file(root, "steered").await;
        let second = driver(&transport, root);
        let mut events = second.subscribe();
        second
            .open_conversation("held", cwd, None, &options)
            .await
            .unwrap();
        let session = second.require_session("held").await.unwrap();
        {
            let state = session.state.lock().await;
            assert_eq!(state.active_turn.as_deref(), Some(turn.id.as_str()));
            assert_eq!(state.turns[0].origin, TurnOrigin::User);
            assert_eq!(state.steered.len(), 1);
            assert_eq!(state.steered[0].turn, turn.id);
            assert_eq!(
                state.steered[0].message,
                fs::read_to_string(root.join("steered")).unwrap()
            );
            assert_eq!(state.pending_approvals.len(), 1);
            assert!(state.pending_approvals.contains_key("approve"));
        }
        {
            let mut frames = session.frames.lock().await;
            let delivery = frames.delivery().unwrap();
            assert_eq!(
                Some(delivery.incarnation()),
                original.incarnation.as_deref()
            );
            assert_eq!(delivery.replay_until, None);
            assert!(delivery.through >= 3);
            assert!(delivery.answered("ask"));
            assert!(
                delivery
                    .check("other", delivery.through + 1, false)
                    .is_err()
            );
            assert!(
                delivery
                    .check(delivery.incarnation(), delivery.through, false)
                    .is_err()
            );
            assert!(
                delivery
                    .check(delivery.incarnation(), delivery.through + 2, false)
                    .is_err()
            );
            assert!(
                delivery
                    .check(delivery.incarnation(), delivery.through, true)
                    .is_err()
            );
            let encoded = delivery.progress.encode().unwrap();
            let mut recovered = SessionState::default();
            serde_json::from_str::<Progress>(&encoded)
                .unwrap()
                .restore(&mut recovered, None);
            assert!(recovered.declined.is_empty());
            for private in [
                "same words",
                "headers",
                "127.0.0.1",
                "command",
                "mcpServers",
            ] {
                assert!(!encoded.contains(private));
            }
        }
        let mut approvals = 0;
        while let Ok(event) = events.try_recv() {
            if matches!(event, ClaudeRuntimeEvent::Approval { .. }) {
                approvals += 1;
            }
        }
        assert_eq!(approvals, 1);
        second
            .resolve_approval("held", "approve", ApprovalDecision::Deny)
            .await
            .unwrap();
        assert!(
            second
                .resolve_approval("held", "approve", ApprovalDecision::Allow)
                .await
                .is_err()
        );
        loop {
            let state = session.state.lock().await;
            if state.active_turn.is_none() && state.activity == Some(SessionActivity::Idle) {
                break;
            }
            drop(state);
            tokio::task::yield_now().await;
        }
        let next = second
            .start_turn("held", "same words", &[], &options)
            .await
            .unwrap();
        assert_ne!(next.id, turn.id);
        while session.state.lock().await.active_turn.is_some() {
            tokio::task::yield_now().await;
        }
        assert_eq!(
            fs::read_to_string(root.join("received")).unwrap(),
            format!("{}\nask deny\napprove deny\n{}\n", turn.id, next.id)
        );
        second.close_conversation("held").await.unwrap();
    }

    async fn with_runner(run: impl AsyncFnOnce(&Path, Transport, &mut Client)) {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("c.sock");
        let listener = daemon::bind(&socket).await.unwrap();
        LocalSet::new()
            .run_until(async {
                let task = tokio::task::spawn_local(
                    daemon::Runner::new(socket.clone(), None).serve(listener),
                );
                let mut observer = Client::connect(&socket).await.unwrap();
                let transport = Transport::at_socket(socket);
                tokio::time::timeout(
                    Duration::from_secs(15),
                    run(dir.path(), transport, &mut observer),
                )
                .await
                .expect("reconnection completes");
                observer.request(Request::DaemonStop).await.unwrap();
                task.await.unwrap().unwrap();
            })
            .await;
    }

    fn driver(transport: &Transport, root: &Path) -> ClaudeClient {
        ClaudeClient::with_runner_and_projects(
            RunnerClient::Socket(transport.clone()),
            Some(root.join("projects")),
            config_dir::ConfigDirSetting::unsaved(),
        )
        .with_mcp(
            TaskMcpBindings::new(McpSessionSigner::memory()),
            "http://127.0.0.1:1/api/claude/mcp".into(),
        )
    }

    async fn create(
        observer: &mut Client,
        spawn: SpawnRequest,
        initial_state: String,
    ) -> SessionInfo {
        let request = Request::SessionCreateRecoverable {
            session: "held".into(),
            spawn,
            limits: Default::default(),
            attach: false,
            initial_state,
        };
        match observer.request(request).await.unwrap() {
            ReplyBody::Session(info) => info,
            _ => panic!("detached creation"),
        }
    }

    async fn wait_for_child(observer: &mut Client, ready: impl Fn(&SessionInfo) -> bool) {
        while !ready(&sessions(observer).await[0]) {
            tokio::task::yield_now().await;
        }
    }

    async fn sessions(observer: &mut Client) -> Vec<SessionInfo> {
        match observer.request(Request::SessionList).await.unwrap() {
            ReplyBody::Sessions { sessions } => sessions,
            _ => panic!("session list"),
        }
    }
}
