//! One Task's ACP connection. Its same-child checkpoint retains control and native
//! observations; fresh prompts own a disposable view, and a prompt the child is
//! still running when this connection attaches continues in a fresh one.

mod commands;
mod live;
mod permission;
mod reading;
mod state;

use caffold_runner::protocol::{ErrorCode as RunnerErrorCode, SpawnRequest};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json, value::RawValue};
use std::{collections::BTreeMap, sync::Arc, time::Duration};
use tokio::sync::{Mutex, Notify, broadcast, watch};

use super::{
    GooseError, GooseRuntimeEvent,
    binding::{Binding, Bindings, Identity},
    protocol::{self, RpcId},
    record::{Records, Snapshot},
};
use crate::agent::{
    AgentCommand, ApprovalDecision, ApprovalOutcome, ApprovalRequest, ConversationItem,
    MessageContent, SessionEvent, SessionEventKind, ThreadActiveFlag, ThreadStatus, Turn, TurnPage,
    http_mcp::CAFFOLD_MCP_BINDING_HEADER,
    runner::{
        RecoveryEvent, RecoveryEvents, RecoveryFrames, RecoveryOutput, RunnerClient, RunnerError,
    },
};
use live::Live;
use state::{Checkpoint, ConnectionEvent, Context, Phase, Purpose};

/// Request control, independent of the native turn ledger and background work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum InputOperation {
    Idle,
    Pending,
    Stopping,
    Unavailable,
}

/// Current request control and normalized activity, owned only by this connection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct InputObservation {
    pub(super) operation: InputOperation,
    pub(super) activity: Option<ThreadStatus>,
}

type RpcResult = Result<Value, GooseError>;
type Reply = watch::Receiver<Option<RpcResult>>;

#[derive(Clone)]
pub(super) struct Environment {
    pub(super) runner: RunnerClient,

    pub(super) bindings: Bindings,
    pub(super) records: Records,
    pub(super) events: broadcast::Sender<GooseRuntimeEvent>,
    pub(super) mcp_endpoint: String,
    /// Names the tool list `mcp_endpoint` serves; `None` without one.
    pub(super) caffold_tools_digest: Option<String>,
}

pub(super) struct Session {
    pub(super) task_id: String,
    environment: Arc<Environment>,
    state: Mutex<State>,
    /// Serializes checkpoint replacement with stdin enqueue. Native response
    /// application deliberately does not wait on this gate.
    outbound: Mutex<()>,
    changed: Notify,
}

struct State {
    phase: Phase,
    checkpoint: Checkpoint,
    incarnation: String,
    frames: RecoveryFrames,
    through: u64,
    fence: u64,
    replay_complete: bool,
    replies: BTreeMap<u64, watch::Sender<Option<RpcResult>>>,
    observation: InputObservation,
    failure: Option<GooseError>,
    retired: bool,
    live: Option<Live>,
}

impl Session {
    pub(super) async fn attach(
        task_id: String,
        binding: Option<Binding>,
        mcp_binding: String,
        spawn: SpawnRequest,
        environment: Arc<Environment>,
    ) -> Result<Arc<Self>, GooseError> {
        let attached = environment
            .runner
            .open_recoverable(&task_id, spawn)
            .await
            .map_err(transport_error)?;
        let snapshot = attached.snapshot;
        let starting = snapshot.session.spawned && snapshot.checkpoint.is_empty();

        let mut checkpoint = if snapshot.checkpoint.is_empty() {
            Checkpoint::new(task_id.clone(), mcp_binding, binding)
        } else {
            let checkpoint: Checkpoint = serde_json::from_str(&snapshot.checkpoint)
                .map_err(|e| GooseError::Protocol(format!("invalid recovery checkpoint: {e}")))?;
            checkpoint.validate(&task_id, binding.as_ref())?;
            checkpoint
        };

        // A reservation persisted by an earlier configuration request is not a
        // prompt enqueue. Only the runner's atomic accepted checkpoint is one.
        if let state::Input::Reserved(id) = checkpoint.input {
            checkpoint.input.finish(id);
        }

        let replies = checkpoint
            .pending
            .keys()
            .map(|id| (*id, watch::channel(None).0))
            .collect();
        let session = Arc::new(Self {
            task_id,
            environment,
            state: Mutex::new(State {
                phase: Phase::Absent,
                checkpoint,
                incarnation: snapshot.incarnation,
                frames: attached.frames,
                through: snapshot.acknowledged,
                fence: snapshot.fence,
                replay_complete: false,
                replies,
                observation: InputObservation {
                    operation: InputOperation::Unavailable,
                    activity: None,
                },
                failure: None,
                retired: false,
                live: None,
            }),
            outbound: Mutex::new(()),
            changed: Notify::new(),
        });

        session.state.lock().await.phase.transition(if starting {
            ConnectionEvent::Start
        } else {
            ConnectionEvent::Restore
        })?;
        tokio::spawn(Arc::clone(&session).read(attached.events));
        session.wait_replay().await?;
        Ok(session)
    }

    async fn wait_replay(&self) -> Result<(), GooseError> {
        loop {
            let changed = self.changed.notified();
            let state = self.state.lock().await;
            if let Some(error) = &state.failure {
                return Err(error.clone());
            }
            if state.replay_complete {
                return Ok(());
            }
            drop(state);
            changed.await;
        }
    }

    pub(super) async fn prepare(&self, cwd: &str, fork: Option<&str>) -> Result<(), GooseError> {
        if !self.state.lock().await.checkpoint.initialized {
            self.rpc(Purpose::Initialize, "initialize", protocol::initialize())
                .await?;
        }

        let binding = self.state.lock().await.checkpoint.binding.clone();
        if !self.state.lock().await.checkpoint.loaded {
            let mcp_binding = self.state.lock().await.checkpoint.mcp_binding.clone();
            let mcp_servers = if self.environment.mcp_endpoint.is_empty() {
                json!([])
            } else {
                let mut url = self.environment.mcp_endpoint.clone();
                if fork.is_some()
                    || binding
                        .as_ref()
                        .is_some_and(|b| b.identity == Identity::McpFragment)
                {
                    url.push('#');
                    url.push_str(&self.task_id);
                }
                json!([{
                    "type":"http", "name":"caffold", "url":url,
                    "headers":[{"name":CAFFOLD_MCP_BINDING_HEADER,"value":mcp_binding}]
                }])
            };
            let mut params = json!({"cwd":cwd,"mcpServers":mcp_servers});
            let (purpose, method) = if let Some(binding) = binding {
                params["sessionId"] = json!(binding.native_id);
                (Purpose::Load { cwd: cwd.into() }, "session/load")
            } else {
                let method = if let Some(source) = fork {
                    params["sessionId"] = json!(source);
                    "session/fork"
                } else {
                    params["_meta"] = json!({"tags":{"caffold":self.task_id}});
                    "session/new"
                };
                (
                    Purpose::Create {
                        source: fork.map(str::to_owned),
                        cwd: cwd.into(),
                    },
                    method,
                )
            };
            self.rpc(purpose, method, params).await?;
        }

        loop {
            let unfinished = {
                let state = self.state.lock().await;
                state
                    .checkpoint
                    .pending
                    .iter()
                    .find(|(_, purpose)| !matches!(purpose, Purpose::Prompt { .. }))
                    .and_then(|(id, _)| state.replies.get(id))
                    .map(watch::Sender::subscribe)
            };
            let Some(reply) = unfinished else {
                break;
            };
            tokio::time::timeout(Duration::from_secs(120), Self::answer(reply))
                .await
                .map_err(|_| {
                    GooseError::Unreachable("restored native configuration did not finish".into())
                })??;
        }

        let mut state = self.state.lock().await;
        state.phase.transition(ConnectionEvent::Prepared)?;
        self.publish(vec![state.checkpoint.commands.report()]);
        self.publish_input(&mut state);
        drop(state);
        self.cancel_if_due().await?;
        self.cancel_approvals().await
    }

    /// When the child is still running a prompt as this connection attaches,
    /// show the rest of it in a continued turn; then republish the questions
    /// still waiting on the child. Frames wait on the state lock meanwhile, so
    /// nothing the child reports falls between the record read and the view
    /// that shows what follows it.
    pub(super) async fn continue_prompt(&self) -> Result<(), GooseError> {
        let mut state = self.state.lock().await;
        if state.live.is_none() && state.checkpoint.input.was_accepted() {
            let baseline = self.read_record(&state).await?;
            // A session/prompt commits a new native user row. The checkpoint
            // names the previous one, so an unfinished prompt cannot be
            // confused with an older, interrupted or identical prompt.
            let previous = state
                .checkpoint
                .pending
                .values()
                .find_map(|purpose| match purpose {
                    Purpose::Prompt { previous } => previous.as_ref(),
                    _ => None,
                });
            let mut live = Live::continuing(baseline, previous);
            self.publish(live.start_events());
            state.live = Some(live);
        }
        self.publish_approvals(&mut state)
    }

    async fn read_record(&self, state: &State) -> Result<Snapshot, GooseError> {
        let native = state
            .checkpoint
            .binding
            .as_ref()
            .ok_or_else(|| GooseError::Protocol("missing native session".into()))?
            .clone();
        let records = self.environment.records.clone();
        tokio::task::spawn_blocking(move || records.read(&native, None, 8))
            .await
            .map_err(|e| GooseError::Record(e.to_string()))?
    }

    async fn rpc(&self, purpose: Purpose, method: &str, params: Value) -> RpcResult {
        let existing = {
            let state = self.state.lock().await;
            state
                .checkpoint
                .pending
                .iter()
                .find(|(_, pending)| **pending == purpose)
                .and_then(|(id, _)| state.replies.get(id))
                .map(watch::Sender::subscribe)
        };
        let reply = match existing {
            Some(reply) => reply,
            None => self.request(purpose, method, params, None).await?,
        };
        // Model generation has no arbitrary RPC timeout. Bootstrap/config calls
        // have a bounded wait; a timeout never retries the accepted request.
        self.bootstrap_answer(reply).await
    }

    async fn bootstrap_answer(&self, reply: Reply) -> RpcResult {
        match tokio::time::timeout(Duration::from_secs(120), Self::answer(reply)).await {
            Ok(result) => result,
            Err(_) => {
                let error = GooseError::Unreachable(
                    "native request did not finish within 120 seconds; open the Task to reconnect"
                        .into(),
                );
                self.lost(error.clone()).await;
                Err(error)
            }
        }
    }

    /// Publish the current observation after opening or replacing the display.
    /// The lock orders replacement before its context and any newer native report.
    /// When a running prompt continues in a view, that view replaces the
    /// conversation instead of the native page: its newest native turns are
    /// the frozen prefix, below the one continued turn.
    pub(super) async fn publish_opened(&self, replacement: Option<TurnPage>) {
        let state = self.state.lock().await;
        if let Some(native) = replacement {
            let turns_page = state
                .live
                .as_ref()
                .and_then(|live| live.read_page(None, native.turns.len() + 1).ok().flatten())
                .unwrap_or(native);
            self.publish(vec![SessionEventKind::ConversationReplaced { turns_page }]);
        }
        self.publish_context(&state);
    }

    async fn answer(mut reply: Reply) -> RpcResult {
        loop {
            if let Some(result) = reply.borrow().clone() {
                return result;
            }
            reply
                .changed()
                .await
                .map_err(|_| GooseError::Unreachable("native response owner closed".into()))?;
        }
    }

    async fn request(
        &self,
        purpose: Purpose,
        method: &str,
        params: Value,
        reserved: Option<u64>,
    ) -> Result<Reply, GooseError> {
        let _outbound = self.outbound.lock().await;
        let (id, frames, through, encoded, reply) = {
            let mut state = self.state.lock().await;
            if state.retired
                || matches!(
                    state.phase,
                    Phase::Closing | Phase::Absent | Phase::Unavailable
                )
            {
                return Err(GooseError::Unreachable(
                    state
                        .failure
                        .as_ref()
                        .map(ToString::to_string)
                        .unwrap_or_else(|| "connection is not ready".into()),
                ));
            }

            let id = match reserved {
                Some(id) => id,
                None => state.checkpoint.next_id()?,
            };
            if let Some(id) = reserved
                && !state.checkpoint.input.contains(id)
            {
                return Err(GooseError::Protocol(
                    "input reservation no longer belongs to this request".into(),
                ));
            }

            state.checkpoint.pending.insert(id, purpose.clone());
            let (sender, reply) = watch::channel(None);
            state.replies.insert(id, sender);
            let mut accepted = state.checkpoint.clone();
            if matches!(purpose, Purpose::Prompt { .. }) {
                accepted.input.accepted(id);
            }
            (
                id,
                state.frames.clone(),
                state.through,
                accepted.encode()?,
                reply,
            )
        };

        let frame = RawValue::from_string(
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string(),
        )
        .map_err(|e| GooseError::Protocol(e.to_string()))?;
        match frames.send(through, encoded, frame).await {
            Ok(()) => {
                let mut state = self.state.lock().await;
                if matches!(purpose, Purpose::Prompt { .. }) {
                    state.checkpoint.input.accepted(id);
                }
                self.changed.notify_waiters();
                Ok(reply)
            }
            Err(error) => {
                let unknown = matches!(error, RunnerError::OutcomeUnknown(_));
                let backpressure = matches!(
                    &error,
                    RunnerError::Rejected {
                        code: RunnerErrorCode::Backpressure,
                        ..
                    }
                );
                let error = transport_error(error);
                if !unknown {
                    let mut state = self.state.lock().await;
                    state.checkpoint.pending.remove(&id);
                    state.replies.remove(&id);
                    if matches!(purpose, Purpose::Prompt { .. }) {
                        state.checkpoint.input.finish(id);
                        self.publish_input(&mut state);
                    }
                }
                if unknown || !backpressure {
                    self.lost(error.clone()).await;
                }
                Err(error)
            }
        }
    }

    pub(super) async fn rename(&self, name: &str) -> Result<(), GooseError> {
        let binding = self.binding().await?;
        let records = self.environment.records.clone();
        let native = tokio::task::spawn_blocking(move || {
            Records::check_owner(&records.open()?, &binding)?;
            Ok::<_, GooseError>(binding.native_id)
        })
        .await
        .map_err(|e| GooseError::Record(e.to_string()))??;

        // Each rename has its own reply, even when another tool is in flight.
        let reply = self
            .request(
                Purpose::Rename,
                "_goose/unstable/session/rename",
                json!({"sessionId":native,"title":name}),
                None,
            )
            .await?;
        self.bootstrap_answer(reply).await?;
        Ok(())
    }

    pub(super) async fn configure(&self, id: &str, value: &str) -> Result<(), GooseError> {
        let native_id = self.binding().await?.native_id;
        {
            let state = self.state.lock().await;
            let option = protocol::config(&state.checkpoint.options, id)?;
            if option.current_value == value {
                return Ok(());
            }
            if !option.options.iter().any(|choice| choice.value == value) {
                return Err(GooseError::Protocol(format!(
                    "unsupported native {id} choice"
                )));
            }
        }

        self.rpc(
            Purpose::Configure {
                id: id.into(),
                value: value.into(),
            },
            "session/set_config_option",
            json!({"sessionId":native_id,"configId":id,"value":value}),
        )
        .await?;
        let state = self.state.lock().await;
        if protocol::config(&state.checkpoint.options, id)?.current_value != value {
            return Err(GooseError::Protocol(format!(
                "native {id} did not accept the requested choice"
            )));
        }
        Ok(())
    }

    pub(super) async fn reserve(&self) -> Result<u64, GooseError> {
        let mut state = self.state.lock().await;
        if state.phase != Phase::Ready {
            return Err(GooseError::Unreachable("connection is not ready".into()));
        }
        let id = state.checkpoint.next_id()?;
        state.checkpoint.input.begin(id)?;
        self.publish_input(&mut state);
        Ok(id)
    }

    pub(super) async fn release_reservation(&self, id: u64) {
        let mut state = self.state.lock().await;
        if state.phase == Phase::Ready
            && state.checkpoint.input.contains(id)
            && !state.checkpoint.input.was_accepted()
        {
            state.checkpoint.input.finish(id);
            self.publish_input(&mut state);
        }
    }

    pub(super) async fn prompt(
        &self,
        id: u64,
        content: Value,
        text: &str,
        display_content: Vec<MessageContent>,
        baseline: Snapshot,
    ) -> Result<Turn, GooseError> {
        let previous = baseline.page.turns.first().map(|t| t.id.clone());
        let (native_id, turn) = {
            let mut state = self.state.lock().await;
            let binding = state
                .checkpoint
                .binding
                .as_ref()
                .ok_or_else(|| GooseError::Protocol("missing native session".into()))?;
            let native_id = binding.native_id.clone();

            if state.live.as_ref().is_some_and(Live::needs_rebuild) {
                self.publish(vec![SessionEventKind::ConversationReplaced {
                    turns_page: baseline.page.clone(),
                }]);
                self.publish_context(&state);
                state.live = None;
            }

            let turn = state
                .live
                .get_or_insert_with(|| {
                    let mut live = Live::new(baseline.page, baseline.cwd);
                    live.set_baseline_usage(baseline.total_usage);
                    live
                })
                .begin(text, display_content);
            (native_id, turn)
        };

        let sent = self
            .request(
                Purpose::Prompt { previous },
                "session/prompt",
                json!({"sessionId":native_id,"prompt":content}),
                Some(id),
            )
            .await;
        let mut state = self.state.lock().await;
        let live = state.live.as_mut().expect("prompt display owner");
        match sent {
            Ok(_) => self.publish(live.start_events()),
            Err(error) => {
                live.reject(&turn.id);
                return Err(error);
            }
        }

        drop(state);
        // This prompt is already enqueued. A remembered Stop has its own
        // result and cannot turn that known acceptance into a prompt rejection.
        let _ = self.cancel_if_due().await;
        Ok(turn)
    }

    pub(super) async fn steer(
        &self,
        expected: &str,
        content: Value,
        text: &str,
        display: Vec<MessageContent>,
    ) -> Result<ConversationItem, GooseError> {
        let (native, run) = {
            let state = self.state.lock().await;
            if state.phase != Phase::Ready
                || state.live.as_ref().and_then(Live::active_turn) != Some(expected)
            {
                return Err(GooseError::InputGone);
            }
            let native = &state
                .checkpoint
                .binding
                .as_ref()
                .ok_or(GooseError::InputGone)?
                .native_id;
            (native.clone(), state.checkpoint.input.run_id()?.to_owned())
        };
        let reply = self
            .request(
                Purpose::Steer,
                "_goose/unstable/session/steer",
                json!({"sessionId":native,"expectedRunId":run,"prompt":content}),
                None,
            )
            .await?;
        let value = self.bootstrap_answer(reply).await?;
        if protocol::required_string(&value, "runId")? != run {
            return Err(GooseError::InputGone);
        }
        let message = protocol::required_string(&value, "messageId")?;
        let mut state = self.state.lock().await;
        let live = state
            .live
            .as_mut()
            .filter(|l| l.active_turn() == Some(expected))
            .ok_or(GooseError::InputGone)?;
        let item = live.steer(message, text, display)?;
        self.publish(vec![SessionEventKind::ItemChanged {
            turn_id: expected.into(),
            item: item.clone(),
            at_ms: live::now_ms(),
        }]);
        Ok(item)
    }

    pub(super) async fn live_page(
        &self,
        before: Option<&str>,
        limit: usize,
    ) -> Result<Option<TurnPage>, GooseError> {
        match &self.state.lock().await.live {
            Some(live) => live.read_page(before, limit),
            None => Ok(None),
        }
    }

    fn publish(&self, events: Vec<SessionEventKind>) {
        for kind in events {
            let _ = self
                .environment
                .events
                .send(GooseRuntimeEvent::Session(Box::new(SessionEvent {
                    thread_id: self.task_id.clone(),
                    kind,
                })));
        }
    }

    fn publish_context(&self, state: &State) {
        if let Some(context) = state.checkpoint.context {
            self.publish(vec![context.report()]);
        }
    }

    pub(super) async fn interrupt(&self) -> Result<(), GooseError> {
        self.stop_input().await?;
        self.cancel_approvals().await
    }

    async fn stop_input(&self) -> Result<(), GooseError> {
        {
            let mut state = self.state.lock().await;
            if state.phase != Phase::Ready {
                return Err(GooseError::Unreachable("connection is not ready".into()));
            }
            state.checkpoint.input.stop()?;
            self.publish_input(&mut state);
        }
        self.cancel_if_due().await
    }

    async fn cancel_if_due(&self) -> Result<(), GooseError> {
        let _outbound = self.outbound.lock().await;
        let (rpc, frames, through, encoded, frame) = {
            let state = self.state.lock().await;
            if state.phase != Phase::Ready || !state.replay_complete {
                return Ok(());
            }
            let Some(rpc) = state.checkpoint.input.cancel_due() else {
                return Ok(());
            };
            let mut accepted = state.checkpoint.clone();
            accepted.input.cancel_accepted(rpc);
            let native = &accepted
                .binding
                .as_ref()
                .ok_or_else(|| GooseError::Protocol("missing native session".into()))?
                .native_id;
            let frame = RawValue::from_string(
                json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":native}})
                    .to_string(),
            )
            .expect("JSON value");
            (
                rpc,
                state.frames.clone(),
                state.through,
                accepted.encode()?,
                frame,
            )
        };

        match frames.send(through, encoded, frame).await {
            Ok(()) => {
                self.state
                    .lock()
                    .await
                    .checkpoint
                    .input
                    .cancel_accepted(rpc);
                Ok(())
            }
            Err(error) => {
                let error = transport_error(error);
                if matches!(error, GooseError::DispatchUnknown(_)) {
                    self.lost(error.clone()).await;
                }
                Err(error)
            }
        }
    }

    pub(super) async fn binding(&self) -> Result<Binding, GooseError> {
        self.state
            .lock()
            .await
            .checkpoint
            .binding
            .clone()
            .ok_or_else(|| GooseError::Binding("native session has not been created".into()))
    }

    pub(super) async fn mcp_binding(&self) -> String {
        self.state.lock().await.checkpoint.mcp_binding.clone()
    }

    pub(super) async fn commands(&self) -> Vec<AgentCommand> {
        self.state.lock().await.checkpoint.commands.offered()
    }

    pub(super) async fn options(&self) -> Vec<protocol::ConfigOption> {
        self.state.lock().await.checkpoint.options.clone()
    }

    pub(super) async fn observation(&self) -> InputObservation {
        self.state.lock().await.observation.clone()
    }

    pub(super) async fn caffold_tools_current(&self) -> bool {
        self.state.lock().await.checkpoint.caffold_tools_digest
            == self.environment.caffold_tools_digest
    }

    pub(super) async fn reviewed(&self) -> bool {
        self.state.lock().await.checkpoint.reviewed
    }

    pub(super) async fn set_reviewed(&self, reviewed: bool) {
        self.state.lock().await.checkpoint.reviewed = reviewed;
    }

    pub(super) async fn ready(&self) -> bool {
        let state = self.state.lock().await;
        state.phase == Phase::Ready && !state.retired
    }

    pub(super) async fn requires_new_child(&self) -> bool {
        matches!(
            self.state.lock().await.failure,
            Some(GooseError::NativeEnded(_))
        )
    }

    pub(super) async fn retire(&self) {
        let _outbound = self.outbound.lock().await;
        self.state.lock().await.retired = true;
        self.environment
            .runner
            .release_observer(&self.task_id)
            .await;
    }

    pub(super) async fn close(&self) -> Result<(), GooseError> {
        self.close_inner(false).await
    }

    pub(super) async fn close_idle(&self) -> Result<(), GooseError> {
        self.close_inner(true).await
    }

    async fn close_inner(&self, idle: bool) -> Result<(), GooseError> {
        {
            let mut state = self.state.lock().await;
            if idle && state.checkpoint.input.operation(state.phase) != InputOperation::Idle {
                return Err(GooseError::InputBusy);
            }
            if state.phase == Phase::Absent {
                return Ok(());
            }
            state.phase.transition(ConnectionEvent::Close)?;
            self.publish_input(&mut state);
        }

        // Runner closes stdin first and waits for native cancellation, the
        // harness and stdout drain before acknowledging writer termination.
        match self
            .environment
            .runner
            .close_recoverable(&self.task_id)
            .await
        {
            Ok(()) => {
                let mut state = self.state.lock().await;
                if state.phase == Phase::Unavailable {
                    state.phase.transition(ConnectionEvent::Close)?;
                }
                if state.phase == Phase::Closing {
                    state.phase.transition(ConnectionEvent::Closed)?;
                }
                self.expire(&mut state);
                Ok(())
            }
            Err(error) => {
                let error = transport_error(error);
                self.lost(error.clone()).await;
                Err(error)
            }
        }
    }

    fn publish_input(&self, state: &mut State) {
        if state.retired {
            return;
        }
        let operation = state.checkpoint.input.operation(state.phase);
        let activity = if state.phase == Phase::Ready {
            Some(if operation == InputOperation::Idle {
                ThreadStatus::Idle
            } else {
                ThreadStatus::Active {
                    active_flags: if state.checkpoint.approvals.is_empty() {
                        vec![]
                    } else {
                        vec![ThreadActiveFlag::WaitingOnApproval]
                    },
                }
            })
        } else {
            None
        };
        let next = InputObservation {
            operation,
            activity,
        };
        if state.observation == next {
            return;
        }
        state.observation = next;
        let _ = self
            .environment
            .events
            .send(GooseRuntimeEvent::Session(Box::new(SessionEvent {
                thread_id: self.task_id.clone(),
                kind: SessionEventKind::ActivityChanged {
                    status: state
                        .observation
                        .activity
                        .clone()
                        .unwrap_or(ThreadStatus::NotLoaded),
                },
            })));
    }

    async fn lost(&self, error: GooseError) {
        let mut state = self.state.lock().await;
        if state.retired || state.phase == Phase::Absent {
            return;
        }
        if state.phase != Phase::Unavailable {
            let _ = state.phase.transition(ConnectionEvent::Lost);
        }
        state.failure = Some(error.clone());
        self.clear_commands(&mut state);
        for reply in state.replies.values() {
            reply.send_replace(Some(Err(error.clone())));
        }
        self.publish_input(&mut state);
        let _ = self
            .environment
            .events
            .send(GooseRuntimeEvent::Unreachable {
                conversation_id: self.task_id.clone(),
                message: error.to_string(),
            });
        self.changed.notify_waiters();
    }

    fn expire_approvals(&self, state: &mut State) {
        for key in state.checkpoint.approvals.keys() {
            let _ = self
                .environment
                .events
                .send(GooseRuntimeEvent::ApprovalEnded {
                    conversation_id: self.task_id.clone(),
                    approval_id: permission::approval_id(&state.incarnation, key),
                    outcome: ApprovalOutcome::Unavailable,
                });
        }
        state.checkpoint.approvals.clear();
    }

    fn clear_commands(&self, state: &mut State) {
        state.checkpoint.commands = commands::Commands::default();
        self.publish(vec![state.checkpoint.commands.report()]);
    }

    fn expire(&self, state: &mut State) {
        self.clear_commands(state);
        self.expire_approvals(state);
        for reply in state.replies.values() {
            reply.send_replace(Some(Err(GooseError::Unreachable(
                "native session closed".into(),
            ))));
        }
        state.replies.clear();
        state.checkpoint.pending.clear();
        state.checkpoint.input = state::Input::Idle;
    }
}

fn transport_error(error: RunnerError) -> GooseError {
    match error {
        RunnerError::OutcomeUnknown(message) => GooseError::DispatchUnknown(message),
        other => GooseError::Unreachable(other.to_string()),
    }
}
