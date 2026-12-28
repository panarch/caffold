use crate::agent::role::{ConversationRole, bot_instructions};
#[cfg(test)]
use std::collections::VecDeque;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use futures_util::{SinkExt, StreamExt, stream::SplitSink, stream::SplitStream};

mod clarification;
mod client;
mod contract;
mod daemon_settings;
mod driver;
mod fork;
mod mcp;
mod protocol;
mod readiness;
#[cfg(test)]
mod reconnect_spike;
mod server_requests;
mod status;
mod transport;
mod update;

pub(super) use fork::Revision;
pub(crate) use fork::fork_source_id;

pub(crate) use client::{CodexClient, CodexConnection, CodexConnectionObserver};
pub(crate) use contract::{
    codex_mode_id, codex_models, codex_permission_modes, codex_turn_options, session_events,
};
/// Item translation on its own, for the tests that write an item the way Codex
/// sends it and assert on what Caffold makes of it.
#[cfg(test)]
pub(crate) use contract::{conversation_item, response_item};
#[cfg(test)]
pub(crate) use mcp::CodexMcpBindingTarget;
pub(crate) use mcp::CodexMcpBindings;
use mcp::{SESSION_READY, STALE_TOOLS};
pub(crate) use protocol::CodexMcpServerDiagnostic;
/// Codex's own thread status, for the tests that build a notification
/// carrying one. A Task's status is the shared one, converted here.
#[cfg(test)]
pub(crate) use protocol::ThreadStatus;
use protocol::{
    ACCOUNT_RATE_LIMIT_RESET_CREDIT_CONSUME, ACCOUNT_RATE_LIMITS_READ, ACCOUNT_READ,
    ACCOUNT_USAGE_READ, AccountReadResponse, CAFFOLD_CLIENT_NAME, CAFFOLD_CLIENT_TITLE,
    CONFIG_READ, ConfigReadResponse, EmptyResponse, INITIALIZE, INITIALIZED, JsonRpcError,
    MCP_SERVER_RESOURCE_READ, MCP_SERVER_STATUS_LIST, MODEL_LIST, McpServerStatusListResponse,
    PERMISSION_PROFILE_LIST, PermissionProfileListResponse, RateLimitResetCreditConsumeParams,
    THREAD_ARCHIVE, THREAD_DELETE, THREAD_FORK, THREAD_LIST, THREAD_NAME_SET, THREAD_READ,
    THREAD_RESUME, THREAD_SETTINGS_UPDATE, THREAD_START, THREAD_TURNS_LIST, THREAD_UNARCHIVE,
    THREAD_UNSUBSCRIBE, TURN_INTERRUPT, TURN_START, TURN_STEER, ThreadDirectoryParams,
    ThreadForkResponse, ThreadReadResponse, ThreadStartResponse, TurnStartResponse,
    TurnSteerResponse, account_read_params, config_read_params, decode_response,
    mcp_server_status_list_params, model_list_params, permission_profile_list_params,
    thread_archive_params, thread_delete_params, thread_fork_params_with_config,
    thread_list_params, thread_read_params, thread_resume_params_with_config,
    thread_set_name_params, thread_start_params_with_config, thread_turns_list_params,
    thread_unarchive_params, thread_unsubscribe_params, turn_interrupt_params, turn_start_params,
    turn_steer_params,
};
pub(crate) use protocol::{
    CodexAppServerInfo, CodexNotification, CodexPermissionMode, CodexServerRequest, CodexThread,
    CodexTurn, ModelListResponse, PermissionProfileSummary, RateLimitResetCreditConsumeResponse,
    SortDirection, ThreadResumeResponse, ThreadUnsubscribeResponse, TurnsPage,
};
#[cfg(test)]
pub(crate) use protocol::{MCP_SERVER_TOOL_CALL, decode_notification, decode_server_request};
use protocol::{
    THREAD_INJECT_ITEMS, THREAD_LOADED_LIST, ThreadListResponse, ThreadLoadedListResponse,
    ThreadStatus as CodexThreadStatus, thread_loaded_list_params,
    thread_naming_instructions_params,
};
pub(crate) use readiness::{CodexInstallation, codex_installation, inspect_codex_installation};
pub(crate) use readiness::{CodexReadiness, CodexReadinessReason, CodexReadinessState};
// The supported baseline is part of Caffold's outward contract, so the protocol
// contract test in `tests/` reads it from the crate rather than repeating it.
pub use readiness::MINIMUM_SUPPORTED_CODEX_CLI_VERSION;
#[cfg(test)]
pub(crate) use reconnect_spike::SocketAppServer;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use server_requests::PendingReply;
pub(crate) use server_requests::{CodexApproval, CodexApprovalError};
pub(crate) use status::{CodexDaemonInfo, CodexStatusResponse};
use status::{status_from_results, unavailable_status};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    io::{AsyncRead, Lines},
    process::Child,
    sync::{Mutex as AsyncMutex, broadcast, oneshot},
    time::timeout,
};
use tokio_tungstenite::{WebSocketStream, tungstenite::Message};
use transport::ProxyStream;
pub(crate) use update::{CodexUpdateOutcome, CodexUpdateReport};

use super::driver::ToolRefresh;
use super::http_mcp::CAFFOLD_MCP_SERVER_NAME;
use super::{Conversation, NORMAL_SPEED};

const INTERACTIVE_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const HISTORY_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(500);

fn request_timeout(method: &str) -> Duration {
    match method {
        THREAD_LIST | THREAD_LOADED_LIST | THREAD_READ | THREAD_RESUME | THREAD_FORK
        | THREAD_TURNS_LIST => HISTORY_REQUEST_TIMEOUT,
        _ => INTERACTIVE_REQUEST_TIMEOUT,
    }
}

#[derive(Clone)]
pub(crate) struct CodexThreadClient {
    inner: Option<Arc<CodexThreadClientInner>>,
    mcp: Option<CodexMcpBindings>,
    // Only this proxy's subscriptions. A late response on a retiring proxy
    // must not change the replacement's decision to resubscribe.
    stale_caffold_tools: Arc<AsyncMutex<HashSet<String>>>,
    #[cfg(test)]
    mock: Option<Arc<MockCodexThreadClient>>,
}

#[cfg(test)]
struct MockCodexThreadClient {
    responses: AsyncMutex<VecDeque<MockCodexResponse>>,
    requests: AsyncMutex<Vec<(String, Value)>>,
    server_responses: AsyncMutex<Vec<(Value, Value)>>,
    server_errors: AsyncMutex<Vec<Value>>,
    server_reply: AsyncMutex<Option<MockServerReply>>,
    approvals: AsyncMutex<HashMap<String, PendingReply>>,
    messages_being_written: AsyncMutex<HashMap<(String, String), MessageBeingWritten>>,
    events: broadcast::Sender<CodexRuntimeEvent>,
}

#[cfg(test)]
struct MockServerReply {
    started: oneshot::Sender<()>,
    gate: oneshot::Receiver<()>,
    result: Result<(), CodexThreadError>,
}

#[cfg(test)]
pub(crate) struct MockCodexResponse {
    method: &'static str,
    params: Option<Value>,
    result: Result<Value, CodexThreadError>,
    delay: Duration,
    gate: Option<oneshot::Receiver<()>>,
}

#[cfg(test)]
impl MockCodexResponse {
    pub(crate) fn ok<T: Serialize>(method: &'static str, value: T) -> Self {
        Self {
            method,
            params: None,
            result: serde_json::to_value(value)
                .map_err(|error| CodexThreadError::Protocol(error.to_string())),
            delay: Duration::ZERO,
            gate: None,
        }
    }

    pub(crate) fn ok_for<P: Serialize, T: Serialize>(
        method: &'static str,
        params: P,
        value: T,
    ) -> Self {
        Self {
            method,
            params: Some(serde_json::to_value(params).expect("mock request params serialize")),
            result: serde_json::to_value(value)
                .map_err(|error| CodexThreadError::Protocol(error.to_string())),
            delay: Duration::ZERO,
            gate: None,
        }
    }

    pub(crate) fn error(method: &'static str, error: CodexThreadError) -> Self {
        Self {
            method,
            params: None,
            result: Err(error),
            delay: Duration::ZERO,
            gate: None,
        }
    }

    pub(crate) fn error_for<P: Serialize>(
        method: &'static str,
        params: P,
        error: CodexThreadError,
    ) -> Self {
        Self {
            method,
            params: Some(serde_json::to_value(params).expect("mock request params serialize")),
            result: Err(error),
            delay: Duration::ZERO,
            gate: None,
        }
    }

    pub(crate) fn gated_ok<T: Serialize>(
        method: &'static str,
        value: T,
    ) -> (Self, oneshot::Sender<()>) {
        let (release, gate) = oneshot::channel();
        let mut response = Self::ok(method, value);
        response.gate = Some(gate);
        (response, release)
    }

    pub(crate) fn delayed_ok<T: Serialize>(
        method: &'static str,
        value: T,
        delay: Duration,
    ) -> Self {
        Self {
            method,
            params: None,
            result: serde_json::to_value(value)
                .map_err(|error| CodexThreadError::Protocol(error.to_string())),
            delay,
            gate: None,
        }
    }
}

struct CodexThreadClientInner {
    writer: AsyncMutex<SplitSink<WebSocketStream<ProxyStream>, Message>>,
    _child: AsyncMutex<Child>,
    pending: AsyncMutex<HashMap<u64, PendingRequest>>,
    /// The original requests still answerable on this connection, keyed by Caffold approval ID.
    approvals: AsyncMutex<HashMap<String, PendingReply>>,
    /// The agent messages whose start arrived on this connection and whose
    /// end has not, by thread and item.
    ///
    /// Codex sends a message's text in pieces while it is written. A message
    /// that started before this connection would show from mid-sentence, so
    /// only one listed here takes its pieces.
    messages_being_written: AsyncMutex<HashMap<(String, String), MessageBeingWritten>>,
    next_id: AtomicU64,
    events: broadcast::Sender<CodexRuntimeEvent>,
    app_server: AsyncMutex<Option<CodexAppServerInfo>>,
    daemon: CodexDaemonInfo,
}

struct PendingRequest {
    method: &'static str,
    sender: oneshot::Sender<Result<Value, CodexThreadError>>,
}

struct MessageBeingWritten {
    turn_id: String,
    /// The message as its start announced it, its `text` grown by each piece
    /// since.
    item: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum CodexRuntimeEvent {
    Notification(CodexNotification),
    ServerRequest(CodexServerRequest),
    Diagnostic { message: String },
    Error { message: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodexThreadStart {
    pub thread_id: String,
    pub thread: CodexThread,
    pub permission_mode: Option<CodexPermissionMode>,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub speed: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodexThreadFork {
    pub source_thread_id: String,
    pub thread_id: String,
    pub thread: CodexThread,
    pub permission_mode: Option<CodexPermissionMode>,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub speed: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct CodexTurnOptions {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub service_tier: Option<String>,
    pub permission_mode: Option<CodexPermissionMode>,
}

pub(crate) const NORMAL_SERVICE_TIER_ID: &str = "default";

/// The service tier to ask for at a speed, where no model list is at hand.
///
/// A faster speed is already Codex's own tier name. With a model list, the
/// ordinary speed is that model's own default tier instead; see
/// [`codex_turn_options`].
pub(crate) fn service_tier_for_speed(speed: &str) -> &str {
    if speed == NORMAL_SPEED {
        NORMAL_SERVICE_TIER_ID
    } else {
        speed
    }
}

/// The speed a thread runs at, from the service tier Codex reported for it.
pub(crate) fn speed_from_service_tier(service_tier: Option<&str>) -> String {
    match service_tier.map(str::trim) {
        None | Some("" | NORMAL_SERVICE_TIER_ID) => NORMAL_SPEED.to_string(),
        Some(tier) => tier.to_string(),
    }
}

/// What Codex calls the permission mode these settings describe.
///
/// Caffold carries a mode under the agent's own name for it, so reading four
/// Codex settings into one is where that name is minted.
pub(crate) fn codex_permission_mode_name(
    settings: &std::collections::BTreeMap<String, Value>,
) -> Option<String> {
    serde_json::to_value(CodexPermissionMode::from_settings(settings))
        .ok()
        .and_then(|value| value.as_str().map(str::to_string))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodexTurnStart {
    pub turn_id: String,
    pub turn: CodexTurn,
    /// The identity Caffold supplied for the prompt and Codex returns on the
    /// corresponding user item.
    pub user_message_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodexTurnSteer {
    pub turn_id: String,
    /// The identity Caffold supplied for the prompt and Codex returns on the
    /// corresponding user item.
    pub user_message_id: String,
}

#[derive(Debug, thiserror::Error, Clone)]
pub(crate) enum CodexThreadError {
    #[error("{}", .0.diagnostic_message)]
    Readiness(Box<CodexReadiness>),
    #[error("Failed to start Codex app-server: {0}")]
    StartFailed(String),
    #[error("Codex update failed: {0}")]
    UpdateFailed(String),
    #[error("Codex app-server {phase} timed out after {timeout_ms}ms.")]
    StartupTimeout {
        phase: &'static str,
        timeout_ms: u64,
    },
    #[error("Codex app-server protocol initialization failed: {message}")]
    InitializationFailed {
        message: String,
        daemon: Box<CodexDaemonInfo>,
    },
    #[error("Codex app-server thread is unavailable: {0}")]
    ThreadUnavailable(String),
    #[error("Codex app-server active turn is unavailable: {0}")]
    TurnUnavailable(String),
    #[error("Codex app-server rejected invalid parameters: {0}")]
    InvalidParams(String),
    #[error("Codex app-server protocol error: {0}")]
    Protocol(String),
    #[error("Codex app-server: no rollout found for thread id {0}")]
    MissingRollout(String),
    #[error(
        "Codex keeps this conversation because a fork of it still reads its history. Delete the fork first."
    )]
    ReferencedByFork,
    #[error("Codex app-server {method} request {request_id} timed out after {timeout_ms}ms.")]
    RequestTimeout {
        method: &'static str,
        request_id: u64,
        timeout_ms: u64,
    },
    #[error("Codex app-server is unavailable.")]
    ProcessUnavailable,
}

/// Codex's failures, in the words the application shares.
///
/// The application never reads a Codex variant: it asks the shared questions,
/// and everything Codex-specific — which protocol phase, which request id —
/// stays in the message.
impl From<CodexThreadError> for super::AgentError {
    fn from(error: CodexThreadError) -> Self {
        use super::AgentError;
        match &error {
            CodexThreadError::ThreadUnavailable(_) => {
                AgentError::ConversationGone(error.to_string())
            }
            CodexThreadError::TurnUnavailable(_) => AgentError::TurnGone(error.to_string()),
            CodexThreadError::ProcessUnavailable => AgentError::Unreachable(error.to_string()),
            CodexThreadError::Readiness(readiness) => {
                AgentError::CodexReadiness(readiness.diagnostic_message.clone())
            }
            CodexThreadError::RequestTimeout { .. } | CodexThreadError::StartupTimeout { .. } => {
                AgentError::TimedOut(error.to_string())
            }
            CodexThreadError::StartFailed(_)
            | CodexThreadError::UpdateFailed(_)
            | CodexThreadError::InitializationFailed { .. }
            | CodexThreadError::InvalidParams(_)
            | CodexThreadError::Protocol(_)
            | CodexThreadError::MissingRollout(_)
            | CodexThreadError::ReferencedByFork => AgentError::Failed(error.to_string()),
        }
    }
}

/// Codex could not agree to a turn's options for a reason of its own.
impl From<CodexThreadError> for super::driver::TurnRejected {
    fn from(error: CodexThreadError) -> Self {
        Self::Unavailable(error.into())
    }
}

impl CodexThreadError {
    pub(crate) fn is_connection_failure(&self) -> bool {
        matches!(self, Self::ProcessUnavailable)
    }
}

impl CodexThreadClient {
    pub(super) fn forget_role(&self, id: &str) {
        if let Some(mcp) = &self.mcp {
            mcp.bots.forget(id);
        }
    }

    pub(crate) async fn start_with_installation(
        installation: &CodexInstallation,
    ) -> Result<Self, CodexThreadError> {
        Self::start_with_installation_config(installation, None).await
    }

    pub(crate) async fn start_with_installation_and_mcp(
        installation: &CodexInstallation,
        mcp: CodexMcpBindings,
    ) -> Result<Self, CodexThreadError> {
        Self::start_with_installation_config(installation, Some(mcp)).await
    }

    async fn start_with_installation_config(
        installation: &CodexInstallation,
        mcp: Option<CodexMcpBindings>,
    ) -> Result<Self, CodexThreadError> {
        let daemon = daemon_start(&installation.path, daemon_settings::codex_home()).await?;
        Self::start_with_proxy(&installation.path, None, daemon, mcp).await
    }

    #[cfg(test)]
    pub(crate) async fn start_with_installation_and_mcp_at_socket(
        installation: &CodexInstallation,
        socket_path: &std::path::Path,
        mcp: CodexMcpBindings,
    ) -> Result<Self, CodexThreadError> {
        let version = installation.executable.version.clone();
        let daemon = CodexDaemonInfo {
            status: "isolatedTestRuntime".to_string(),
            backend: Some("unixSocket".to_string()),
            pid: None,
            managed_codex_path: Some(installation.path.display().to_string()),
            managed_codex_version: version.clone(),
            socket_path: Some(socket_path.display().to_string()),
            cli_version: version.clone(),
            app_server_version: version,
        };
        Self::start_with_proxy(&installation.path, Some(socket_path), daemon, Some(mcp)).await
    }

    async fn start_with_proxy(
        codex_path: &std::path::Path,
        socket_path: Option<&std::path::Path>,
        daemon: CodexDaemonInfo,
        mcp: Option<CodexMcpBindings>,
    ) -> Result<Self, CodexThreadError> {
        let proxy = transport::connect_proxy(codex_path, socket_path)
            .await
            .map_err(|error| CodexThreadError::InitializationFailed {
                message: error.to_string(),
                daemon: Box::new(daemon.clone()),
            })?;
        let transport::ProxyConnection {
            socket,
            child,
            stderr,
        } = proxy;

        let (writer, reader) = socket.split();
        let (events, _) = broadcast::channel(256);
        let client = Self {
            inner: Some(Arc::new(CodexThreadClientInner {
                writer: AsyncMutex::new(writer),
                _child: AsyncMutex::new(child),
                pending: AsyncMutex::new(HashMap::new()),
                approvals: AsyncMutex::new(HashMap::new()),
                messages_being_written: AsyncMutex::new(HashMap::new()),
                next_id: AtomicU64::new(100),
                events,
                app_server: AsyncMutex::new(None),
                daemon,
            })),
            mcp,
            stale_caffold_tools: Default::default(),
            #[cfg(test)]
            mock: None,
        };

        let inner = client.inner();

        tokio::spawn(read_thread_server_loop(reader, inner.clone()));
        tokio::spawn(read_thread_server_stderr(
            BufReader::new(stderr).lines(),
            inner.events.clone(),
        ));

        let app_server = match client
            .request_value(
                INITIALIZE,
                json!({
                    "clientInfo": {
                        "name": CAFFOLD_CLIENT_NAME,
                        "title": CAFFOLD_CLIENT_TITLE,
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "capabilities": {
                        "experimentalApi": true
                    }
                }),
            )
            .await
            .and_then(|value| {
                decode_response(INITIALIZE, value).map_err(CodexThreadError::Protocol)
            }) {
            Ok(app_server) => app_server,
            Err(error) => {
                client.shutdown().await;
                return Err(CodexThreadError::InitializationFailed {
                    message: error.to_string(),
                    daemon: Box::new(inner.daemon.clone()),
                });
            }
        };
        *inner.app_server.lock().await = Some(app_server);
        if let Err(error) = client.notify(INITIALIZED, json!({})).await {
            client.shutdown().await;
            return Err(CodexThreadError::InitializationFailed {
                message: error.to_string(),
                daemon: Box::new(inner.daemon.clone()),
            });
        }
        Ok(client)
    }

    pub(crate) async fn restart_daemon() -> Result<CodexDaemonInfo, CodexThreadError> {
        let installation = inspect_codex_installation()
            .await
            .map_err(|readiness| CodexThreadError::Readiness(Box::new(readiness)))?;
        daemon_restart(&installation.path, daemon_settings::codex_home()).await
    }

    /// Runs Codex's own updater once, on a person's explicit say-so. Codex
    /// restarts the shared daemon when the installed release changes.
    pub(crate) async fn update_daemon() -> Result<CodexUpdateOutcome, CodexThreadError> {
        let installation = inspect_codex_installation()
            .await
            .map_err(|readiness| CodexThreadError::Readiness(Box::new(readiness)))?;
        daemon_update(&installation.path, daemon_settings::codex_home()).await
    }

    pub(crate) async fn update_report() -> CodexUpdateReport {
        update::update_report().await
    }

    fn inner(&self) -> &Arc<CodexThreadClientInner> {
        self.inner
            .as_ref()
            .expect("process-backed Codex client is required")
    }

    #[cfg(test)]
    pub(crate) fn mock(responses: Vec<MockCodexResponse>) -> Self {
        let (events, _) = broadcast::channel(32);
        Self {
            inner: None,
            mcp: None,
            stale_caffold_tools: Default::default(),
            mock: Some(Arc::new(MockCodexThreadClient {
                responses: AsyncMutex::new(responses.into()),
                requests: AsyncMutex::new(Vec::new()),
                server_responses: AsyncMutex::new(Vec::new()),
                server_errors: AsyncMutex::new(Vec::new()),
                server_reply: AsyncMutex::new(None),
                approvals: AsyncMutex::new(HashMap::new()),
                messages_being_written: AsyncMutex::new(HashMap::new()),
                events,
            })),
        }
    }

    #[cfg(test)]
    pub(crate) fn mock_with_mcp(responses: Vec<MockCodexResponse>, mcp: CodexMcpBindings) -> Self {
        let mut client = Self::mock(responses);
        client.mcp = Some(mcp);
        client
    }

    pub(crate) fn app_server_version(&self) -> Option<&str> {
        self.inner
            .as_ref()
            .and_then(|inner| inner.daemon.app_server_version.as_deref())
    }

    #[cfg(test)]
    pub(crate) async fn mock_requests(&self) -> Vec<(String, Value)> {
        self.mock
            .as_ref()
            .expect("mock Codex client is required")
            .requests
            .lock()
            .await
            .clone()
    }

    #[cfg(test)]
    pub(crate) async fn mock_server_responses(&self) -> Vec<(Value, Value)> {
        self.mock
            .as_ref()
            .expect("mock Codex client is required")
            .server_responses
            .lock()
            .await
            .clone()
    }

    #[cfg(test)]
    pub(crate) async fn mock_server_reply(
        &self,
        result: Result<(), CodexThreadError>,
    ) -> (oneshot::Receiver<()>, oneshot::Sender<()>) {
        let (started, observed) = oneshot::channel();
        let (release, gate) = oneshot::channel();
        *self
            .mock
            .as_ref()
            .expect("mock client")
            .server_reply
            .lock()
            .await = Some(MockServerReply {
            started,
            gate,
            result,
        });
        (observed, release)
    }

    #[cfg(test)]
    pub(crate) async fn mock_server_errors(&self) -> Vec<Value> {
        self.mock
            .as_ref()
            .expect("mock client")
            .server_errors
            .lock()
            .await
            .clone()
    }

    async fn promote_caffold_mcp_session(&self, thread_id: &str) -> Result<(), CodexThreadError> {
        let response = self
            .request_value(
                MCP_SERVER_RESOURCE_READ,
                json!({
                    "threadId": thread_id,
                    "server": CAFFOLD_MCP_SERVER_NAME,
                    "uri": SESSION_READY.uri,
                }),
            )
            .await?;
        let ready = response
            .get("contents")
            .and_then(Value::as_array)
            .and_then(|contents| {
                contents.iter().find(|content| {
                    content.get("uri").and_then(Value::as_str) == Some(SESSION_READY.uri)
                        && content.get("text").and_then(Value::as_str) == Some(SESSION_READY.text)
                })
            })
            .ok_or_else(|| {
                CodexThreadError::Protocol(
                    "Codex app-server did not confirm Caffold MCP session promotion.".to_string(),
                )
            })?;

        let mut stale = self.stale_caffold_tools.lock().await;
        if ready["_meta"][STALE_TOOLS] == true {
            stale.insert(thread_id.to_owned());
        } else {
            stale.remove(thread_id);
        }
        Ok(())
    }

    pub(in crate::agent) async fn tool_refresh(
        &self,
        thread_id: &str,
    ) -> Result<ToolRefresh, CodexThreadError> {
        if !self.stale_caffold_tools.lock().await.contains(thread_id) {
            return Ok(ToolRefresh::KeepSubscription);
        }

        // A different app-server client can have started work since our
        // last notification. Never detach while a request awaits our reply.
        let thread = self.read_thread(thread_id).await?;
        if thread.id != thread_id {
            return Err(CodexThreadError::Protocol(
                "Codex returned a different thread during tool refresh.".into(),
            ));
        }
        if thread.status != CodexThreadStatus::Idle {
            return Ok(ToolRefresh::RefreshStatus);
        }
        if self.has_pending_approval(thread_id).await {
            return Ok(ToolRefresh::KeepSubscription);
        }
        Ok(ToolRefresh::Resubscribe)
    }

    #[cfg(test)]
    pub(crate) async fn mcp_server_status_for_test(
        &self,
        thread_id: &str,
    ) -> Result<Value, CodexThreadError> {
        self.request_value(
            MCP_SERVER_STATUS_LIST,
            json!({
                "threadId": thread_id,
                "detail": "full",
            }),
        )
        .await
    }

    #[cfg(test)]
    pub(crate) async fn call_mcp_tool_for_test(
        &self,
        thread_id: &str,
        tool: &str,
        arguments: Value,
    ) -> Result<Value, CodexThreadError> {
        self.request_value(
            MCP_SERVER_TOOL_CALL,
            json!({
                "threadId": thread_id,
                "server": CAFFOLD_MCP_SERVER_NAME,
                "tool": tool,
                "arguments": arguments,
            }),
        )
        .await
    }

    #[cfg(test)]
    pub(crate) fn mock_publish_event(&self, event: CodexRuntimeEvent) {
        let _ = self
            .mock
            .as_ref()
            .expect("mock Codex client is required")
            .events
            .send(event);
    }

    pub(crate) fn subscribe(&self) -> broadcast::Receiver<CodexRuntimeEvent> {
        #[cfg(test)]
        if let Some(mock) = &self.mock {
            return mock.events.subscribe();
        }
        self.inner().events.subscribe()
    }

    pub(crate) async fn shutdown(&self) {
        #[cfg(test)]
        if self.mock.is_some() {
            return;
        }
        let inner = self.inner();
        fail_pending(inner, CodexThreadError::ProcessUnavailable).await;
        let _ = timeout(SHUTDOWN_TIMEOUT, inner.writer.lock().await.close()).await;
        let mut child = inner._child.lock().await;
        let _ = child.start_kill();
        let _ = timeout(SHUTDOWN_TIMEOUT, child.wait()).await;
    }

    pub(crate) async fn list_threads(
        &self,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<ThreadListResponse, CodexThreadError> {
        self.request_typed(THREAD_LIST, thread_list_params(cursor, limit))
            .await
    }

    pub(crate) async fn list_archived_threads(
        &self,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<ThreadListResponse, CodexThreadError> {
        self.request_typed(
            THREAD_LIST,
            protocol::archived_thread_list_params(cursor, limit),
        )
        .await
    }

    pub(crate) async fn read_thread(
        &self,
        thread_id: &str,
    ) -> Result<CodexThread, CodexThreadError> {
        let response: ThreadReadResponse = self
            .request_typed(THREAD_READ, thread_read_params(thread_id))
            .await?;
        Ok(response.thread)
    }

    pub(crate) async fn set_thread_name(
        &self,
        thread_id: &str,
        name: &str,
    ) -> Result<(), CodexThreadError> {
        let _: EmptyResponse = self
            .request_typed(THREAD_NAME_SET, thread_set_name_params(thread_id, name))
            .await?;
        Ok(())
    }

    pub(crate) async fn list_loaded_threads(
        &self,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<ThreadLoadedListResponse, CodexThreadError> {
        self.request_typed(THREAD_LOADED_LIST, thread_loaded_list_params(cursor, limit))
            .await
    }

    pub(crate) async fn list_all_loaded_threads(&self) -> Result<Vec<String>, CodexThreadError> {
        let mut cursor = None;
        let mut seen_cursors = HashSet::new();
        let mut seen_threads = HashSet::new();
        let mut thread_ids = Vec::new();

        loop {
            let page = self.list_loaded_threads(cursor.as_deref(), 100).await?;
            for thread_id in page.data {
                if seen_threads.insert(thread_id.clone()) {
                    thread_ids.push(thread_id);
                }
            }
            let Some(next_cursor) = page.next_cursor.filter(|cursor| !cursor.is_empty()) else {
                return Ok(thread_ids);
            };
            if !seen_cursors.insert(next_cursor.clone()) {
                return Err(CodexThreadError::Protocol(
                    "Codex app-server repeated a thread/loaded/list cursor".to_string(),
                ));
            }
            cursor = Some(next_cursor);
        }
    }

    pub(crate) async fn list_all_mcp_server_diagnostics(
        &self,
        thread_id: &str,
    ) -> Result<Vec<CodexMcpServerDiagnostic>, CodexThreadError> {
        let mut cursor = None;
        let mut seen_cursors = HashSet::new();
        let mut seen_servers = HashSet::new();
        let mut servers = Vec::new();

        loop {
            let page: McpServerStatusListResponse = self
                .request_typed(
                    MCP_SERVER_STATUS_LIST,
                    mcp_server_status_list_params(thread_id, cursor.as_deref(), 100),
                )
                .await?;
            for server in page.data {
                if seen_servers.insert(server.name.clone()) {
                    servers.push(server);
                }
            }
            let Some(next_cursor) = page.next_cursor.filter(|cursor| !cursor.is_empty()) else {
                return Ok(servers);
            };
            if !seen_cursors.insert(next_cursor.clone()) {
                return Err(CodexThreadError::Protocol(
                    "Codex app-server repeated an mcpServerStatus/list cursor".to_string(),
                ));
            }
            cursor = Some(next_cursor);
        }
    }

    pub(crate) async fn list_thread_turns(
        &self,
        thread_id: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<TurnsPage, CodexThreadError> {
        self.list_thread_turns_in_direction(thread_id, cursor, limit, SortDirection::Desc)
            .await
    }

    pub(crate) async fn list_thread_turns_in_direction(
        &self,
        thread_id: &str,
        cursor: Option<&str>,
        limit: usize,
        sort_direction: SortDirection,
    ) -> Result<TurnsPage, CodexThreadError> {
        let page: TurnsPage = self
            .request_typed(
                THREAD_TURNS_LIST,
                thread_turns_list_params(thread_id, cursor, limit, sort_direction),
            )
            .await?;
        contract::require_full_turns(&page.data)?;
        Ok(page)
    }

    #[cfg(test)]
    pub(crate) async fn start_thread(
        &self,
        cwd: &str,
        permission_mode: Option<CodexPermissionMode>,
        service_tier: &str,
    ) -> Result<CodexThreadStart, CodexThreadError> {
        self.start_thread_for(ConversationRole::Task, cwd, permission_mode, service_tier)
            .await
    }

    pub(crate) async fn start_thread_for(
        &self,
        role: ConversationRole,
        cwd: &str,
        permission_mode: Option<CodexPermissionMode>,
        service_tier: &str,
    ) -> Result<CodexThreadStart, CodexThreadError> {
        let pending_binding = match &self.mcp {
            Some(bindings) => Some(
                bindings
                    .begin_for(role)
                    .await
                    .map_err(CodexThreadError::Protocol)?,
            ),
            None => None,
        };
        let mcp_config = self
            .mcp
            .as_ref()
            .zip(pending_binding.as_deref())
            .map(|(bindings, token)| bindings.thread_config(token));

        let mut params = thread_start_params_with_config(
            cwd,
            permission_mode,
            Some(service_tier),
            None,
            mcp_config,
        );
        self.add_preview_root(&mut params.runtime_workspace_roots);

        let request = self.request_typed(THREAD_START, params).await;
        let typed: ThreadStartResponse = match request {
            Ok(typed) => typed,
            Err(error) => {
                if let Some((bindings, token)) = self.mcp.as_ref().zip(pending_binding.as_deref())
                    && let Err(cleanup_error) = bindings.cancel_pending(token).await
                {
                    eprintln!(
                        "failed to discard a Codex MCP capability after thread/start failed: {cleanup_error}"
                    );
                }
                return Err(error);
            }
        };

        let thread_id = typed.thread.id.clone();
        if let Some((bindings, token)) = self.mcp.as_ref().zip(pending_binding.as_deref()) {
            if let Err(message) = bindings.bind_pending(token, &thread_id).await {
                let _ = bindings.cancel_pending(token).await;
                let _ = self
                    .request_typed::<EmptyResponse, _>(
                        THREAD_DELETE,
                        thread_delete_params(&thread_id),
                    )
                    .await;
                return Err(CodexThreadError::Protocol(message));
            }
            if let Err(error) = self.promote_caffold_mcp_session(&thread_id).await {
                let _ = bindings.cancel_pending(token).await;
                let _ = self
                    .request_typed::<EmptyResponse, _>(
                        THREAD_DELETE,
                        thread_delete_params(&thread_id),
                    )
                    .await;
                return Err(error);
            }
            if let Err(message) = bindings.complete_bootstrap(token, &thread_id).await {
                let _ = bindings.cancel_pending(token).await;
                let _ = self
                    .request_typed::<EmptyResponse, _>(
                        THREAD_DELETE,
                        thread_delete_params(&thread_id),
                    )
                    .await;
                return Err(CodexThreadError::Protocol(message));
            }
        }

        let permission_mode = if typed.extra.contains_key("approvalPolicy")
            || typed.extra.contains_key("approvalsReviewer")
            || typed.extra.contains_key("activePermissionProfile")
            || typed.extra.contains_key("sandbox")
        {
            Some(CodexPermissionMode::from_settings(&typed.extra))
        } else {
            permission_mode
        };
        let model = typed
            .extra
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string);
        let reasoning_effort = typed
            .extra
            .get("reasoningEffort")
            .and_then(Value::as_str)
            .map(str::to_string);
        let speed = speed_from_service_tier(typed.extra.get("serviceTier").and_then(Value::as_str));
        Ok(CodexThreadStart {
            thread_id,
            thread: typed.thread,
            permission_mode,
            model,
            reasoning_effort,
            speed,
        })
    }

    /// Finish preparing a new, still-attached thread before Task publication.
    ///
    /// Persist Caffold's naming guidance before the first attachment can end.
    /// A thread/start developer override is only recorded at the first turn;
    /// injecting a developer item records it without submitting a user turn.
    /// The full-page resume verifies the prepared history and keeps the MCP
    /// binding from thread/start intact.
    pub(crate) async fn initialize_created_thread(
        &self,
        thread_id: &str,
        name: &str,
        speed: &str,
    ) -> Result<ThreadResumeResponse, CodexThreadError> {
        let result = async {
            self.set_thread_name(thread_id, name).await?;
            self.request_typed::<EmptyResponse, _>(THREAD_INJECT_ITEMS, {
                let mut params = thread_naming_instructions_params(thread_id);
                if self
                    .mcp
                    .as_ref()
                    .is_some_and(|mcp| mcp.bots.role(thread_id) == ConversationRole::Bot)
                {
                    params.items[0]["content"][0]["text"] =
                        serde_json::json!(bot_instructions(true));
                }
                params
            })
            .await?;
            self.initialize_thread_history(thread_id, service_tier_for_speed(speed))
                .await
        }
        .await;
        if result.is_err() {
            self.delete_unclaimed_thread(thread_id, "thread history initialization")
                .await;
        }
        result
    }

    async fn initialize_thread_history(
        &self,
        thread_id: &str,
        service_tier: &str,
    ) -> Result<ThreadResumeResponse, CodexThreadError> {
        let response: ThreadResumeResponse = self
            .request_typed(
                THREAD_RESUME,
                thread_resume_params_with_config(thread_id, true, Some(service_tier), None),
            )
            .await?;
        if response.thread.id != thread_id {
            return Err(CodexThreadError::Protocol(
                "Codex initialized a different thread's history".to_string(),
            ));
        }
        let page = response.initial_turns_page.as_ref().ok_or_else(|| {
            CodexThreadError::Protocol("Codex omitted the initial thread history page".to_string())
        })?;
        contract::require_full_turns(&page.data)?;
        contract::require_full_turns(&response.thread.turns)?;
        Ok(response)
    }

    /// Fork a settled Codex thread into a new thread rooted at `cwd`.
    ///
    /// `thread/fork` creates the provider conversation before Caffold can claim
    /// it. Until the response has proved that it names a distinct child with
    /// the requested cwd and a fresh Caffold MCP session, every failure deletes
    /// that child again. The source thread is never resumed or otherwise
    /// mutated here.
    pub(crate) async fn fork_thread(
        &self,
        source_thread_id: &str,
        cwd: &str,
    ) -> Result<CodexThreadFork, CodexThreadError> {
        let pending_binding = match &self.mcp {
            Some(bindings) => Some(
                bindings
                    .begin_pending()
                    .await
                    .map_err(CodexThreadError::Protocol)?,
            ),
            None => None,
        };
        let mcp_config = self
            .mcp
            .as_ref()
            .zip(pending_binding.as_deref())
            .map(|(bindings, token)| bindings.thread_config(token));

        let mut params = thread_fork_params_with_config(source_thread_id, cwd, mcp_config);
        self.add_preview_root(&mut params.runtime_workspace_roots);

        let request = self.request_typed(THREAD_FORK, params).await;
        let typed: ThreadForkResponse = match request {
            Ok(typed) => typed,
            Err(error) => {
                self.cancel_pending_mcp_binding(pending_binding.as_deref(), "thread/fork")
                    .await;
                return Err(error);
            }
        };

        let thread_id = typed.thread.id.clone();
        let trimmed_thread_id = thread_id.trim();
        let reported_source = typed.thread.extra.get("forkedFromId");
        let invalid_source =
            reported_source.and_then(|reported_source| match reported_source.as_str() {
                Some(value) if value == source_thread_id => None,
                Some(_) => Some(
                    "Codex app-server returned a fork with a different source thread id."
                        .to_string(),
                ),
                None if reported_source.is_null() => None,
                None => {
                    Some("Codex app-server returned an invalid fork source thread id.".to_string())
                }
            });
        let invalid = if trimmed_thread_id.is_empty() {
            Some("Codex app-server returned an empty child thread id.".to_string())
        } else if trimmed_thread_id != thread_id {
            Some("Codex app-server returned an invalid child thread id.".to_string())
        } else if thread_id == source_thread_id {
            Some("Codex app-server returned the source thread as its own fork.".to_string())
        } else if let Some(message) = invalid_source {
            Some(message)
        } else if typed.cwd != cwd || typed.thread.cwd != cwd {
            Some("Codex app-server silently changed the fork working directory.".to_string())
        } else if !matches!(typed.thread.status, protocol::ThreadStatus::Idle) {
            Some("Codex app-server returned a fork that was not idle.".to_string())
        } else {
            None
        };
        if let Some(message) = invalid {
            self.cancel_pending_mcp_binding(pending_binding.as_deref(), "invalid thread/fork")
                .await;
            if !trimmed_thread_id.is_empty() && thread_id != source_thread_id {
                self.delete_unclaimed_thread(&thread_id, "invalid thread/fork")
                    .await;
            }
            return Err(CodexThreadError::Protocol(message));
        }

        if let Some((bindings, token)) = self.mcp.as_ref().zip(pending_binding.as_deref()) {
            if let Err(message) = bindings.bind_pending(token, &thread_id).await {
                let _ = bindings.cancel_pending(token).await;
                self.delete_unclaimed_thread(&thread_id, "failed thread/fork binding")
                    .await;
                return Err(CodexThreadError::Protocol(message));
            }
            if let Err(error) = self.promote_caffold_mcp_session(&thread_id).await {
                let _ = bindings.cancel_pending(token).await;
                self.delete_unclaimed_thread(&thread_id, "failed thread/fork promotion")
                    .await;
                return Err(error);
            }
            if let Err(message) = bindings.complete_bootstrap(token, &thread_id).await {
                let _ = bindings.cancel_pending(token).await;
                self.delete_unclaimed_thread(&thread_id, "failed thread/fork bootstrap")
                    .await;
                return Err(CodexThreadError::Protocol(message));
            }
        }

        let permission_mode = (typed.extra.contains_key("approvalPolicy")
            || typed.extra.contains_key("approvalsReviewer")
            || typed.extra.contains_key("activePermissionProfile")
            || typed.extra.contains_key("sandbox"))
        .then(|| CodexPermissionMode::from_settings(&typed.extra));
        let model = typed
            .extra
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string);
        let reasoning_effort = typed
            .extra
            .get("reasoningEffort")
            .and_then(Value::as_str)
            .map(str::to_string);
        let speed = speed_from_service_tier(typed.extra.get("serviceTier").and_then(Value::as_str));
        Ok(CodexThreadFork {
            source_thread_id: source_thread_id.to_string(),
            thread_id,
            thread: typed.thread,
            permission_mode,
            model,
            reasoning_effort,
            speed,
        })
    }

    async fn cancel_pending_mcp_binding(&self, binding: Option<&str>, operation: &str) {
        if let Some((bindings, token)) = self.mcp.as_ref().zip(binding)
            && let Err(error) = bindings.cancel_pending(token).await
        {
            eprintln!("failed to discard a Codex MCP capability after {operation}: {error}");
        }
    }

    async fn delete_unclaimed_thread(&self, thread_id: &str, operation: &str) {
        self.forget_role(thread_id);
        if let Err(error) = self
            .request_typed::<EmptyResponse, _>(THREAD_DELETE, thread_delete_params(thread_id))
            .await
        {
            eprintln!("failed to delete an unclaimed Codex thread after {operation}: {error}");
        }
    }

    pub(crate) async fn resume_thread_with_page(
        &self,
        thread_id: &str,
        initial_turns_page: bool,
        service_tier: &str,
    ) -> Result<ThreadResumeResponse, CodexThreadError> {
        self.resume_thread_in_directory(thread_id, initial_turns_page, service_tier, None)
            .await
    }

    pub(crate) async fn move_working_directory(
        &self,
        thread_id: &str,
        cwd: &str,
        service_tier: &str,
    ) -> Result<Conversation, CodexThreadError> {
        let loaded = self
            .resume_thread_in_directory(thread_id, false, service_tier, Some(cwd))
            .await?;
        if loaded.thread.id != thread_id || loaded.thread.status != CodexThreadStatus::Idle {
            return Err(CodexThreadError::Protocol(
                "Codex must confirm the same idle thread before its folder can be changed.".into(),
            ));
        }

        // Resume overrides do not change an already loaded thread. Update its
        // effective settings explicitly, then read those settings back. The
        // nested thread may still carry the previous persisted metadata here.
        self.request_typed::<EmptyResponse, _>(
            THREAD_SETTINGS_UPDATE,
            ThreadDirectoryParams { thread_id, cwd },
        )
        .await?;
        let response = self
            .request_typed::<ThreadResumeResponse, _>(
                THREAD_RESUME,
                thread_resume_params_with_config(thread_id, false, Some(service_tier), None),
            )
            .await?;
        if response.thread.id != thread_id || response.cwd != cwd {
            return Err(CodexThreadError::Protocol(
                "Codex did not resume the same thread in the selected folder.".to_string(),
            ));
        }
        Ok(Conversation {
            cwd: response.cwd,
            ..Conversation::from(&response.thread)
        })
    }

    async fn resume_thread_in_directory(
        &self,
        thread_id: &str,
        initial_turns_page: bool,
        service_tier: &str,
        cwd: Option<&str>,
    ) -> Result<ThreadResumeResponse, CodexThreadError> {
        let reattachment = match &self.mcp {
            Some(bindings) => {
                let token = bindings
                    .begin_reattach(thread_id)
                    .await
                    .map_err(CodexThreadError::Protocol)?;
                let config = bindings.thread_config(&token);
                Some((bindings, token, config))
            }
            None => None,
        };

        let mut params = thread_resume_params_with_config(
            thread_id,
            initial_turns_page,
            Some(service_tier),
            reattachment.as_ref().map(|(_, _, config)| config.clone()),
        );
        if let Some(cwd) = cwd {
            let mut roots = vec![cwd];
            self.add_preview_root(&mut roots);
            params.cwd = Some(cwd);
            params.runtime_workspace_roots = Some(roots);
        }

        let request = self
            .request_typed::<ThreadResumeResponse, _>(THREAD_RESUME, params)
            .await
            .and_then(|response| {
                if reattachment.is_some() && response.thread.id != thread_id {
                    return Err(CodexThreadError::Protocol(
                        "Codex resumed a different thread.".to_string(),
                    ));
                }
                if initial_turns_page {
                    contract::require_full_turns(
                        response
                            .initial_turns_page
                            .iter()
                            .flat_map(|page| &page.data),
                    )?;
                    contract::require_full_turns(&response.thread.turns)?;
                }
                Ok(response)
            });

        match (request, reattachment) {
            (Ok(response), Some((bindings, token, _))) => {
                bindings
                    .commit_reattach(&token, thread_id)
                    .await
                    .map_err(CodexThreadError::Protocol)?;
                if let Err(error) = self.promote_caffold_mcp_session(thread_id).await {
                    let _ = bindings.cancel_reattach(&token, thread_id).await;
                    return Err(error);
                }
                if let Err(message) = bindings.complete_bootstrap(&token, thread_id).await {
                    let _ = bindings.cancel_reattach(&token, thread_id).await;
                    return Err(CodexThreadError::Protocol(message));
                }
                Ok(response)
            }
            (Err(error), Some((bindings, token, _))) => {
                if let Err(cleanup_error) = bindings.cancel_reattach(&token, thread_id).await {
                    eprintln!(
                        "failed to discard a Codex MCP capability after thread/resume failed: {cleanup_error}"
                    );
                }
                Err(error)
            }
            (result, None) => result,
        }
    }

    pub(crate) async fn unsubscribe_thread(
        &self,
        thread_id: &str,
    ) -> Result<ThreadUnsubscribeResponse, CodexThreadError> {
        let response = self
            .request_typed(THREAD_UNSUBSCRIBE, thread_unsubscribe_params(thread_id))
            .await?;
        self.stale_caffold_tools.lock().await.remove(thread_id);
        Ok(response)
    }

    pub(crate) async fn archive_thread(&self, thread_id: &str) -> Result<(), CodexThreadError> {
        let _: EmptyResponse = self
            .request_typed(THREAD_ARCHIVE, thread_archive_params(thread_id))
            .await?;
        Ok(())
    }

    /// A retry after native archive but before local cleanup must not reopen
    /// the conversation. Codex refuses a second archive, so verify membership
    /// in its archive rather than treating a missing-rollout error as success.
    pub(crate) async fn ensure_thread_archived(
        &self,
        thread_id: &str,
    ) -> Result<(), CodexThreadError> {
        let Err(error) = self.archive_thread(thread_id).await else {
            return Ok(());
        };
        if self.thread_is_listed(thread_id, true).await? {
            Ok(())
        } else {
            Err(error)
        }
    }

    pub(super) async fn restore_thread(
        &self,
        thread_id: &str,
        retry: bool,
    ) -> Result<(CodexThread, bool), CodexThreadError> {
        let already_active = retry && self.thread_is_unarchived(thread_id).await?;
        let thread = if already_active {
            self.read_thread(thread_id).await?
        } else {
            self.unarchive_thread(thread_id).await?
        };
        if thread.id != thread_id {
            return Err(CodexThreadError::Protocol(format!(
                "Codex returned a different thread while restoring {thread_id}."
            )));
        }
        Ok((thread, !already_active))
    }

    /// A thread/read also succeeds for archived threads. Only native list
    /// membership distinguishes a completed unarchive from one still needed.
    async fn thread_is_unarchived(&self, thread_id: &str) -> Result<bool, CodexThreadError> {
        let active = self.thread_is_listed(thread_id, false).await?;
        let archived = self.thread_is_listed(thread_id, true).await?;
        match (active, archived) {
            (true, false) => Ok(true),
            (false, true) => Ok(false),
            _ => Err(CodexThreadError::Protocol(format!(
                "Cannot confirm the archive state of Codex thread {thread_id}."
            ))),
        }
    }

    async fn thread_is_listed(
        &self,
        thread_id: &str,
        archived: bool,
    ) -> Result<bool, CodexThreadError> {
        // The display list tolerates missing data. Membership checks need an
        // explicit page, including when it is empty.
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct MembershipPage {
            data: Vec<CodexThread>,
            next_cursor: Option<String>,
        }

        let mut cursor = None;
        let mut seen = HashSet::new();
        loop {
            let params = if archived {
                protocol::archived_thread_list_params(cursor.as_deref(), 100)
            } else {
                thread_list_params(cursor.as_deref(), 100)
            };
            let page: MembershipPage = self.request_typed(THREAD_LIST, params).await?;
            if page.data.iter().any(|thread| thread.id == thread_id) {
                return Ok(true);
            }
            let Some(next) = page.next_cursor else {
                return Ok(false);
            };
            if !seen.insert(next.clone()) {
                return Err(CodexThreadError::Protocol(
                    "Codex repeated a thread/list cursor.".into(),
                ));
            }
            cursor = Some(next);
        }
    }

    pub(crate) async fn delete_thread(&self, thread_id: &str) -> Result<(), CodexThreadError> {
        match self
            .request_typed::<EmptyResponse, _>(THREAD_DELETE, thread_delete_params(thread_id))
            .await
        {
            Ok(_) => Ok(()),
            Err(CodexThreadError::MissingRollout(id)) if id == thread_id => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub(crate) async fn unarchive_thread(
        &self,
        thread_id: &str,
    ) -> Result<CodexThread, CodexThreadError> {
        let response: protocol::ThreadUnarchiveResponse = self
            .request_typed(THREAD_UNARCHIVE, thread_unarchive_params(thread_id))
            .await?;
        Ok(response.thread)
    }

    pub(crate) async fn start_turn(
        &self,
        thread_id: &str,
        cwd: &str,
        prompt: &str,
        image_paths: &[String],
        options: CodexTurnOptions,
    ) -> Result<CodexTurnStart, CodexThreadError> {
        let client_user_message_id = uuid::Uuid::new_v4().to_string();
        let mut params = turn_start_params(
            thread_id,
            cwd,
            prompt,
            image_paths,
            &client_user_message_id,
            &options,
        );
        self.add_preview_root(&mut params.runtime_workspace_roots);

        let typed: TurnStartResponse = self.request_typed(TURN_START, params).await?;
        let turn_id = typed.turn.id.clone();
        Ok(CodexTurnStart {
            turn_id,
            turn: typed.turn,
            user_message_id: client_user_message_id,
        })
    }

    fn add_preview_root<'a>(&'a self, roots: &mut Vec<&'a str>) {
        if let Some(root) = self.mcp.as_ref().and_then(|m| m.preview_root.as_deref())
            && !roots.contains(&root)
        {
            roots.push(root);
        }
    }

    pub(crate) async fn steer_turn(
        &self,
        thread_id: &str,
        expected_turn_id: &str,
        prompt: &str,
        image_paths: &[String],
    ) -> Result<CodexTurnSteer, CodexThreadError> {
        let client_user_message_id = uuid::Uuid::new_v4().to_string();
        let response: TurnSteerResponse = self
            .request_typed(
                TURN_STEER,
                turn_steer_params(
                    thread_id,
                    expected_turn_id,
                    prompt,
                    image_paths,
                    &client_user_message_id,
                ),
            )
            .await?;
        Ok(CodexTurnSteer {
            turn_id: response.turn_id,
            user_message_id: client_user_message_id,
        })
    }

    pub(crate) async fn interrupt_turn(
        &self,
        thread_id: &str,
        turn_id: &str,
    ) -> Result<(), CodexThreadError> {
        let _: EmptyResponse = self
            .request_typed(TURN_INTERRUPT, turn_interrupt_params(thread_id, turn_id))
            .await?;
        Ok(())
    }

    /// The agent messages being written that this connection saw start.
    async fn messages_being_written(
        &self,
    ) -> tokio::sync::MutexGuard<'_, HashMap<(String, String), MessageBeingWritten>> {
        #[cfg(test)]
        if let Some(mock) = &self.mock {
            return mock.messages_being_written.lock().await;
        }
        self.inner().messages_being_written.lock().await
    }

    pub(crate) async fn list_models(
        &self,
        limit: usize,
    ) -> Result<ModelListResponse, CodexThreadError> {
        self.request_typed(MODEL_LIST, model_list_params(limit))
            .await
    }

    pub(crate) async fn list_permission_profiles(
        &self,
        cwd: &str,
        limit: usize,
    ) -> Result<Vec<PermissionProfileSummary>, CodexThreadError> {
        let response: PermissionProfileListResponse = self
            .request_typed(
                PERMISSION_PROFILE_LIST,
                permission_profile_list_params(cwd, limit),
            )
            .await?;
        Ok(response.data)
    }

    pub(crate) async fn default_permission_mode(
        &self,
        cwd: &str,
    ) -> Result<CodexPermissionMode, CodexThreadError> {
        let response = self.read_config(cwd).await?;
        Ok(CodexPermissionMode::from_config(&response.config))
    }

    async fn read_config(&self, cwd: &str) -> Result<ConfigReadResponse, CodexThreadError> {
        self.request_typed(CONFIG_READ, config_read_params(cwd))
            .await
    }

    pub(crate) async fn status(&self, installation: &CodexInstallation) -> CodexStatusResponse {
        let app_server = self.inner().app_server.lock().await.clone();
        let daemon = match transport::daemon_versions(&installation.path).await {
            Ok(daemon) => Some(daemon),
            Err(error) => return unavailable_status(Some(installation), &error),
        };
        let (account, rate_limits, usage) = tokio::join!(
            self.request_typed::<AccountReadResponse, _>(ACCOUNT_READ, account_read_params()),
            self.request_typed::<Value, _>(ACCOUNT_RATE_LIMITS_READ, EmptyResponse::default()),
            self.request_typed::<Value, _>(ACCOUNT_USAGE_READ, EmptyResponse::default()),
        );
        status_from_results(
            installation,
            app_server,
            daemon,
            account,
            rate_limits.ok(),
            usage.ok(),
        )
    }

    pub(crate) async fn consume_rate_limit_reset_credit(
        &self,
        idempotency_key: &str,
        credit_id: Option<&str>,
    ) -> Result<RateLimitResetCreditConsumeResponse, CodexThreadError> {
        self.request_typed(
            ACCOUNT_RATE_LIMIT_RESET_CREDIT_CONSUME,
            RateLimitResetCreditConsumeParams {
                idempotency_key,
                credit_id,
            },
        )
        .await
    }

    pub(crate) fn unavailable_status(error: &CodexThreadError) -> CodexStatusResponse {
        unavailable_status(None, error)
    }

    pub(crate) fn unavailable_status_for_installation(
        installation: &CodexInstallation,
        error: &CodexThreadError,
    ) -> CodexStatusResponse {
        unavailable_status(Some(installation), error)
    }

    async fn request_typed<T: DeserializeOwned, P: Serialize>(
        &self,
        method: &'static str,
        params: P,
    ) -> Result<T, CodexThreadError> {
        let value = serde_json::to_value(params)
            .map_err(|error| CodexThreadError::Protocol(error.to_string()))?;
        let response = self.request_value(method, value).await?;
        decode_response(method, response).map_err(CodexThreadError::Protocol)
    }

    async fn request_value(
        &self,
        method: &'static str,
        params: Value,
    ) -> Result<Value, CodexThreadError> {
        #[cfg(test)]
        if let Some(mock) = &self.mock {
            mock.requests
                .lock()
                .await
                .push((method.to_string(), params.clone()));

            let response = {
                let mut responses = mock.responses.lock().await;
                let index = responses
                    .iter()
                    .position(|response| {
                        response.method == method
                            && response
                                .params
                                .as_ref()
                                .is_none_or(|expected| expected == &params)
                    })
                    .ok_or_else(|| {
                        CodexThreadError::Protocol(mcp::redact_mcp_capabilities(&format!(
                            "mock Codex client has no response for {method} with params {params}"
                        )))
                    })?;
                responses
                    .remove(index)
                    .expect("matching mock response index remains valid")
            };

            if let Some(gate) = response.gate {
                gate.await.map_err(|_| {
                    CodexThreadError::Protocol("mock response gate was cancelled".into())
                })?;
            }
            if !response.delay.is_zero() {
                tokio::time::sleep(response.delay).await;
            }
            if let Err(error) = &response.result {
                self.publish_request_error(method, error);
            }
            return response.result;
        }

        let inner = self.inner();
        let id = inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        inner
            .pending
            .lock()
            .await
            .insert(id, PendingRequest { method, sender });

        let write_result = self
            .write_message(json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": method,
                "params": params
            }))
            .await;
        if let Err(error) = write_result {
            inner.pending.lock().await.remove(&id);
            self.publish_request_error(method, &error);
            return Err(error);
        }

        let request_timeout = request_timeout(method);
        match timeout(request_timeout, receiver).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => {
                let error = CodexThreadError::ProcessUnavailable;
                self.publish_request_error(method, &error);
                Err(error)
            }
            Err(_) => {
                inner.pending.lock().await.remove(&id);
                let error = CodexThreadError::RequestTimeout {
                    method,
                    request_id: id,
                    timeout_ms: request_timeout.as_millis() as u64,
                };
                self.publish_request_error(method, &error);
                Err(error)
            }
        }
    }

    fn publish_request_error(&self, method: &'static str, error: &CodexThreadError) {
        if !error.is_connection_failure() {
            return;
        }
        let Some(inner) = &self.inner else {
            #[cfg(test)]
            if let Some(mock) = &self.mock {
                let _ = mock.events.send(CodexRuntimeEvent::Error {
                    message: format!("Codex app-server {method} request {error}"),
                });
            }
            return;
        };
        let _ = inner.events.send(CodexRuntimeEvent::Error {
            message: format!("Codex app-server {method} request {error}"),
        });
    }

    async fn notify(&self, method: &str, params: Value) -> Result<(), CodexThreadError> {
        self.write_message(json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params
        }))
        .await
    }

    async fn write_message(&self, value: Value) -> Result<(), CodexThreadError> {
        self.inner()
            .writer
            .lock()
            .await
            .send(Message::Text(value.to_string().into()))
            .await
            .map_err(|error| CodexThreadError::Protocol(error.to_string()))
    }
}

// Codex's own updater restarts the shared daemon whenever a release lands,
// and Caffold restarts it only when a person confirms. Every daemon command
// Caffold runs therefore goes after the updater is off, unless Codex's
// settings already say whether it runs; `daemon start` and `restart` read
// that setting and stop a running updater.

async fn daemon_start(
    codex: &Path,
    codex_home: Result<PathBuf, String>,
) -> Result<CodexDaemonInfo, CodexThreadError> {
    turn_off_automatic_updates(codex_home).await;
    transport::ensure_daemon(codex).await
}

async fn daemon_restart(
    codex: &Path,
    codex_home: Result<PathBuf, String>,
) -> Result<CodexDaemonInfo, CodexThreadError> {
    turn_off_automatic_updates(codex_home).await;
    transport::restart_daemon(codex).await
}

async fn daemon_update(
    codex: &Path,
    codex_home: Result<PathBuf, String>,
) -> Result<CodexUpdateOutcome, CodexThreadError> {
    turn_off_automatic_updates(codex_home).await;
    transport::update_daemon(codex).await
}

/// A setting that cannot be written leaves Codex's updater as it was; the
/// daemon command still runs, and Settings shows the updater's state.
async fn turn_off_automatic_updates(codex_home: Result<PathBuf, String>) {
    let outcome = match codex_home {
        Ok(codex_home) => daemon_settings::turn_off_automatic_updates_when_unset(&codex_home).await,
        Err(problem) => Err(problem),
    };
    if let Err(problem) = outcome {
        eprintln!("Caffold could not turn off Codex automatic updates: {problem}");
    }
}

async fn read_thread_server_loop(
    mut reader: SplitStream<WebSocketStream<ProxyStream>>,
    inner: Arc<CodexThreadClientInner>,
) {
    loop {
        let value = match reader.next().await {
            Some(Ok(Message::Text(text))) => serde_json::from_str::<Value>(&text).ok(),
            Some(Ok(Message::Binary(bytes))) => serde_json::from_slice::<Value>(&bytes).ok(),
            Some(Ok(Message::Ping(payload))) => {
                if let Err(error) = inner.writer.lock().await.send(Message::Pong(payload)).await {
                    let message = format!("Failed to reply to Codex app-server ping: {error}");
                    let _ = inner.events.send(CodexRuntimeEvent::Error {
                        message: message.clone(),
                    });
                    fail_pending(&inner, CodexThreadError::Protocol(message)).await;
                    return;
                }
                continue;
            }
            Some(Ok(Message::Pong(_))) => continue,
            Some(Ok(Message::Frame(_))) => continue,
            Some(Ok(Message::Close(_))) | None => {
                let _ = inner.events.send(CodexRuntimeEvent::Error {
                    message: "Codex app-server proxy closed its WebSocket connection.".to_string(),
                });
                fail_pending(&inner, CodexThreadError::ProcessUnavailable).await;
                return;
            }
            Some(Err(error)) => {
                let message = format!("Failed to read Codex app-server proxy output: {error}");
                let _ = inner.events.send(CodexRuntimeEvent::Error {
                    message: message.clone(),
                });
                fail_pending(&inner, CodexThreadError::Protocol(message)).await;
                return;
            }
        };

        let Some(value) = value else {
            continue;
        };

        if let Some(method) = value.get("method").and_then(Value::as_str) {
            let params = value.get("params").cloned().unwrap_or(Value::Null);
            if let Some(id) = value.get("id") {
                match protocol::decode_server_request(id.clone(), method, params) {
                    Ok(request) => {
                        let _ = inner.events.send(CodexRuntimeEvent::ServerRequest(request));
                    }
                    Err(message) => {
                        let _ = inner.events.send(CodexRuntimeEvent::Error { message });
                    }
                }
            } else {
                match protocol::decode_notification(method, params) {
                    Ok(notification) => {
                        let _ = inner
                            .events
                            .send(CodexRuntimeEvent::Notification(notification));
                    }
                    Err(message) => {
                        let _ = inner.events.send(CodexRuntimeEvent::Error { message });
                    }
                }
            }
            continue;
        }

        let Some(id) = value.get("id").and_then(Value::as_u64) else {
            continue;
        };
        let pending = inner.pending.lock().await.remove(&id);
        let result = if let Some(error) = value.get("error") {
            Err(classify_json_rpc_error(
                pending.as_ref().map(|request| request.method),
                error,
            ))
        } else {
            Ok(value.get("result").cloned().unwrap_or(Value::Null))
        };

        if let Some(pending) = pending {
            let _ = pending.sender.send(result);
        }
    }
}

fn classify_json_rpc_error(method: Option<&str>, value: &Value) -> CodexThreadError {
    let error = serde_json::from_value::<JsonRpcError>(value.clone()).unwrap_or(JsonRpcError {
        code: 0,
        message: "Codex app-server returned an invalid error response.".to_string(),
        data: Some(value.clone()),
    });
    let message = mcp::redact_mcp_capabilities(&error.message);
    if error.code == -32602 {
        CodexThreadError::InvalidParams(message)
    } else if error.code == -32600
        && matches!(
            method,
            Some(THREAD_READ | THREAD_RESUME | THREAD_FORK | THREAD_TURNS_LIST)
        )
    {
        CodexThreadError::ThreadUnavailable(message)
    } else if error.code == -32600 && matches!(method, Some(TURN_STEER)) {
        CodexThreadError::TurnUnavailable(message)
    } else if error.code == -32600
        && matches!(method, Some(THREAD_DELETE))
        && let Some(id) = message.strip_prefix("no rollout found for thread id ")
    {
        CodexThreadError::MissingRollout(id.to_owned())
    } else if error.code == -32600
        && matches!(method, Some(THREAD_DELETE))
        && message.contains(FORK_HISTORY_REFUSAL)
    {
        CodexThreadError::ReferencedByFork
    } else {
        CodexThreadError::Protocol(format!("{message} (code {})", error.code))
    }
}

/// Codex words this `thread/delete` refusal without giving it a code of its
/// own.
const FORK_HISTORY_REFUSAL: &str = "forked history still references it";

async fn read_thread_server_stderr<R>(
    mut lines: Lines<BufReader<R>>,
    events: broadcast::Sender<CodexRuntimeEvent>,
) where
    R: AsyncRead + Unpin,
{
    loop {
        match lines.next_line().await {
            Ok(Some(line)) if !line.trim().is_empty() => {
                let _ = events.send(CodexRuntimeEvent::Diagnostic {
                    message: format!(
                        "Codex app-server stderr: {}",
                        mcp::redact_mcp_capabilities(&line)
                    ),
                });
            }
            Ok(Some(_)) => {}
            Ok(None) => return,
            Err(error) => {
                let _ = events.send(CodexRuntimeEvent::Diagnostic {
                    message: format!("Failed to read Codex app-server stderr: {error}"),
                });
                return;
            }
        }
    }
}

async fn fail_pending(inner: &CodexThreadClientInner, error: CodexThreadError) {
    let pending = std::mem::take(&mut *inner.pending.lock().await);
    for pending in pending.into_values() {
        let _ = pending.sender.send(Err(error.clone()));
    }
}

#[cfg(test)]
mod tests {
    use super::protocol::CAFFOLD_FIRST_TURN_NAMING_INSTRUCTIONS;
    use super::*;
    use crate::agent::http_mcp::{
        CAFFOLD_MCP_BINDING_HEADER, McpBindings, McpSessionAuthorization,
    };
    use tokio::io::AsyncWriteExt;

    #[tokio::test]
    async fn folder_reconnection_does_not_update_a_thread_that_became_busy_during_resume() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            THREAD_RESUME,
            json!({"thread": {"id": "busy", "cwd": "/old", "status": {"type": "active"}}, "cwd": "/old"}),
        )]);
        assert!(
            client
                .move_working_directory("busy", "/new", "default")
                .await
                .is_err()
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            [THREAD_RESUME]
        );
    }

    #[tokio::test]
    async fn archive_retry_requires_native_archived_membership() {
        for present in [false, true] {
            let thread = json!({"id": "retained", "preview": "history", "cwd": "/old",
                "createdAt": 1.0, "updatedAt": 1.0, "status": {"type": "notLoaded"}, "turns": []});
            let client = CodexThreadClient::mock(vec![
                MockCodexResponse::error(
                    THREAD_ARCHIVE,
                    CodexThreadError::Protocol("no rollout found".into()),
                ),
                MockCodexResponse::ok(THREAD_LIST, json!({"data": [], "nextCursor": "next"})),
                MockCodexResponse::ok(
                    THREAD_LIST,
                    json!({"data": if present {vec![thread]} else {vec![]}, "nextCursor": null}),
                ),
            ]);
            assert_eq!(
                client.ensure_thread_archived("retained").await.is_ok(),
                present
            );
            let requests = client.mock_requests().await;
            assert_eq!(requests.len(), 3);
            assert_eq!(requests[1].1["archived"], true);
            assert_eq!(requests[2].1["cursor"], "next");
        }

        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::error(
                THREAD_ARCHIVE,
                CodexThreadError::Protocol("no rollout found".into()),
            ),
            MockCodexResponse::ok(THREAD_LIST, json!({"data": [], "nextCursor": "same"})),
            MockCodexResponse::ok(THREAD_LIST, json!({"data": [], "nextCursor": "same"})),
        ]);
        assert!(
            matches!(client.ensure_thread_archived("retained").await, Err(CodexThreadError::Protocol(message)) if message.contains("repeated"))
        );
    }

    #[tokio::test]
    async fn interrupted_restore_requires_the_listed_conversation_to_be_readable() {
        let thread = json!({"id":"saved","cwd":"/project","status":{"type":"idle"}});
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(THREAD_LIST, json!({"data": [thread]})),
            MockCodexResponse::ok(THREAD_LIST, json!({"data": []})),
            MockCodexResponse::error(THREAD_READ, CodexThreadError::ProcessUnavailable),
        ]);

        let result = client.restore_thread("saved", true).await;
        assert!(matches!(result, Err(CodexThreadError::ProcessUnavailable)));
        assert_eq!(client.mock_requests().await.len(), 3);
    }

    #[tokio::test]
    async fn interrupted_restore_requires_unambiguous_native_membership() {
        let thread = json!({"id":"saved","cwd":"/project","status":{"type":"idle"}});
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(THREAD_LIST, json!({"data": [], "nextCursor": "next"})),
            MockCodexResponse::ok(THREAD_LIST, json!({"data": [thread]})),
            MockCodexResponse::ok(THREAD_LIST, json!({"data": []})),
        ]);
        assert!(client.thread_is_unarchived("saved").await.unwrap());
        let requests = client.mock_requests().await;
        assert_eq!(requests[0].1["archived"], false);
        assert_eq!(requests[1].1["cursor"], "next");
        assert_eq!(requests[2].1["archived"], true);

        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(THREAD_LIST, json!({"data": []})),
            MockCodexResponse::ok(THREAD_LIST, json!({"data": [thread]})),
        ]);
        assert!(!client.thread_is_unarchived("saved").await.unwrap());

        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(THREAD_LIST, json!({"data": [thread]})),
            MockCodexResponse::ok(THREAD_LIST, json!({"data": [thread]})),
        ]);
        assert!(matches!(
            client.thread_is_unarchived("saved").await,
            Err(CodexThreadError::Protocol(_))
        ));

        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(THREAD_LIST, json!({"data": [thread]})),
            MockCodexResponse::ok(THREAD_LIST, json!({"data": []})),
        ]);
        assert!(matches!(
            client.thread_is_unarchived("missing").await,
            Err(CodexThreadError::Protocol(_))
        ));

        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(THREAD_LIST, json!({"data": [thread]})),
            MockCodexResponse::ok(THREAD_LIST, json!({})),
        ]);
        assert!(matches!(
            client.thread_is_unarchived("saved").await,
            Err(CodexThreadError::Protocol(_))
        ));

        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(THREAD_LIST, json!({"data": [thread]})),
            MockCodexResponse::error(THREAD_LIST, CodexThreadError::ProcessUnavailable),
        ]);
        assert!(matches!(
            client.thread_is_unarchived("saved").await,
            Err(CodexThreadError::ProcessUnavailable)
        ));
    }

    #[test]
    fn reads_a_service_tier_as_the_speed_codex_named() {
        assert_eq!(speed_from_service_tier(None), NORMAL_SPEED);
        assert_eq!(speed_from_service_tier(Some("")), NORMAL_SPEED);
        assert_eq!(speed_from_service_tier(Some("default")), NORMAL_SPEED);
        assert_eq!(speed_from_service_tier(Some("priority")), "priority");
        assert_eq!(speed_from_service_tier(Some(" ultrafast ")), "ultrafast");
        assert_eq!(speed_from_service_tier(Some("flex")), "flex");
    }

    #[test]
    fn asks_for_a_speed_under_codexs_name_for_it() {
        assert_eq!(service_tier_for_speed(NORMAL_SPEED), "default");
        assert_eq!(service_tier_for_speed("priority"), "priority");
        assert_eq!(service_tier_for_speed("ultrafast"), "ultrafast");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn every_daemon_command_runs_after_automatic_updates_are_off() {
        let home = tempfile::TempDir::new().unwrap();
        daemon_start(
            &codex_requiring_updates_off(&home),
            Ok(home.path().to_path_buf()),
        )
        .await
        .expect("daemon start");

        let home = tempfile::TempDir::new().unwrap();
        daemon_restart(
            &codex_requiring_updates_off(&home),
            Ok(home.path().to_path_buf()),
        )
        .await
        .expect("daemon restart");

        let home = tempfile::TempDir::new().unwrap();
        daemon_update(
            &codex_requiring_updates_off(&home),
            Ok(home.path().to_path_buf()),
        )
        .await
        .expect("daemon update");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_setting_that_cannot_be_written_does_not_hold_back_the_daemon_command() {
        let codex = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/agent/codex/transport/fixtures/fake-codex-daemon");
        let home = tempfile::TempDir::new().unwrap();
        let settings = home.path().join("app-server-daemon/settings.json");
        std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
        std::fs::write(&settings, "{not json").unwrap();

        let daemon = daemon_start(&codex, Ok(home.path().to_path_buf()))
            .await
            .expect("daemon start runs anyway");
        assert_eq!(daemon.status, "started");
        assert_eq!(std::fs::read_to_string(&settings).unwrap(), "{not json");

        let daemon = daemon_restart(&codex, Err("the Codex home is unknown".to_string()))
            .await
            .expect("daemon restart runs anyway");
        assert_eq!(daemon.status, "restarted");
    }

    /// A Codex stand-in that answers a daemon command only when Codex's
    /// settings already turn the updater off: a link in `home` to a checked-in
    /// script, which reads the settings beside the link. Linux refuses to run
    /// a file that is open for writing, and a process another test is
    /// starting can still hold a script this test has just written.
    #[cfg(unix)]
    fn codex_requiring_updates_off(home: &tempfile::TempDir) -> PathBuf {
        let codex = home.path().join("codex");
        std::os::unix::fs::symlink(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src/agent/codex/fixtures/fake-codex-requiring-updates-off"),
            &codex,
        )
        .unwrap();
        codex
    }

    #[tokio::test]
    async fn user_turn_requests_carry_distinct_client_message_ids() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                TURN_START,
                json!({
                    "turn": {
                        "id": "turn_1",
                        "items": [],
                        "status": "inProgress"
                    }
                }),
            ),
            MockCodexResponse::ok(TURN_STEER, json!({ "turnId": "turn_1" })),
        ]);

        let started_turn = client
            .start_turn(
                "thread_1",
                "/workspace/project",
                "Inspect",
                &[],
                CodexTurnOptions::default(),
            )
            .await
            .expect("start a turn");
        let steered_turn = client
            .steer_turn("thread_1", "turn_1", "Continue", &[])
            .await
            .expect("steer the turn");

        let requests = client.mock_requests().await;
        let started_request_id = requests[0].1["clientUserMessageId"]
            .as_str()
            .expect("turn/start carries a client message id");
        let steered_request_id = requests[1].1["clientUserMessageId"]
            .as_str()
            .expect("turn/steer carries a client message id");
        assert!(uuid::Uuid::parse_str(started_request_id).is_ok());
        assert!(uuid::Uuid::parse_str(steered_request_id).is_ok());
        assert_ne!(started_request_id, steered_request_id);
        assert_eq!(started_request_id, started_turn.user_message_id);
        assert_eq!(steered_request_id, steered_turn.user_message_id);
    }

    #[tokio::test]
    #[ignore = "requires an installed Codex CLI and running daemon; no model usage"]
    async fn live_status_reads_the_current_daemon_versions() {
        let installation = inspect_codex_installation().await.expect("supported CLI");
        let daemon = transport::daemon_versions(&installation.path)
            .await
            .expect("running daemon");
        let client =
            CodexThreadClient::start_with_proxy(&installation.path, None, daemon.clone(), None)
                .await
                .expect("connect proxy without starting or changing the daemon");
        let status = client.status(&installation).await;
        client.shutdown().await;
        assert_eq!(
            status.readiness.detected_executable,
            Some(installation.executable)
        );
        assert_eq!(
            status.readiness.managed_executable,
            daemon.managed_executable()
        );
        assert_eq!(
            status.readiness.running_app_server_version,
            daemon.app_server_version
        );
        assert!(status.readiness.running_app_server_version.is_some());
    }

    #[tokio::test]
    #[ignore = "requires a real Codex task ID and authenticated Codex CLI"]
    async fn probes_live_thread_state_through_the_official_protocol() {
        use std::time::Instant;

        let thread_id = std::env::var("CAFFOLD_CODEX_PROBE_THREAD_ID")
            .expect("set CAFFOLD_CODEX_PROBE_THREAD_ID to a real Codex task ID");
        let installation = inspect_codex_installation()
            .await
            .expect("inspect Codex installation");
        let client = CodexThreadClient::start_with_installation(&installation)
            .await
            .expect("start Codex app-server");

        let list_started = Instant::now();
        let listed = client
            .list_threads(None, 100)
            .await
            .expect("list live Codex tasks")
            .data
            .into_iter()
            .find(|thread| thread.id == thread_id);
        let list_elapsed = list_started.elapsed();

        let loaded_started = Instant::now();
        let loaded = client
            .list_loaded_threads(None, 100)
            .await
            .expect("list loaded Codex tasks");
        let loaded_elapsed = loaded_started.elapsed();

        let resume_started = Instant::now();
        let resumed = client
            .resume_thread_with_page(&thread_id, true, NORMAL_SERVICE_TIER_ID)
            .await
            .expect("resume live Codex task state");
        let resume_elapsed = resume_started.elapsed();

        eprintln!(
            "LIVE_CODEX_PROBE list_ms={} listed_status={:?} loaded_ms={} loaded={} resume_ms={} resume_status={:?} resume_turns={}",
            list_elapsed.as_millis(),
            listed.as_ref().map(|thread| &thread.status),
            loaded_elapsed.as_millis(),
            loaded.data.iter().any(|loaded_id| loaded_id == &thread_id),
            resume_elapsed.as_millis(),
            resumed.thread.status,
            resumed
                .initial_turns_page
                .as_ref()
                .map_or(0, |page| page.data.len()),
        );
        client.shutdown().await;
    }

    #[test]
    fn gives_history_requests_enough_time_for_large_rollouts() {
        for method in [
            THREAD_LIST,
            THREAD_READ,
            THREAD_RESUME,
            THREAD_FORK,
            THREAD_TURNS_LIST,
        ] {
            assert_eq!(
                request_timeout(method),
                Duration::from_secs(120),
                "{method} should allow large Codex histories to load"
            );
        }
    }

    #[test]
    fn keeps_interactive_requests_on_the_short_timeout() {
        for method in [
            TURN_START,
            TURN_STEER,
            TURN_INTERRUPT,
            THREAD_ARCHIVE,
            THREAD_UNARCHIVE,
        ] {
            assert_eq!(
                request_timeout(method),
                Duration::from_secs(30),
                "{method} should fail promptly when the app-server is unavailable"
            );
        }
    }

    #[tokio::test]
    async fn loaded_thread_listing_follows_cursors_and_deduplicates_threads() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                THREAD_LOADED_LIST,
                json!({
                    "data": ["thread-1", "thread-2"],
                    "nextCursor": "page-2"
                }),
            ),
            MockCodexResponse::ok(
                THREAD_LOADED_LIST,
                json!({
                    "data": ["thread-2", "thread-3"],
                    "nextCursor": null
                }),
            ),
        ]);

        assert_eq!(
            client
                .list_all_loaded_threads()
                .await
                .expect("loaded threads"),
            ["thread-1", "thread-2", "thread-3"]
        );
        assert_eq!(
            client.mock_requests().await,
            [
                (THREAD_LOADED_LIST.to_string(), json!({ "limit": 100 })),
                (
                    THREAD_LOADED_LIST.to_string(),
                    json!({ "cursor": "page-2", "limit": 100 })
                )
            ]
        );
    }

    #[tokio::test]
    async fn loaded_thread_listing_rejects_a_repeated_cursor() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                THREAD_LOADED_LIST,
                json!({ "data": [], "nextCursor": "same" }),
            ),
            MockCodexResponse::ok(
                THREAD_LOADED_LIST,
                json!({ "data": [], "nextCursor": "same" }),
            ),
        ]);

        assert!(matches!(
            client.list_all_loaded_threads().await,
            Err(CodexThreadError::Protocol(message)) if message.contains("repeated")
        ));
    }

    #[tokio::test]
    async fn mcp_diagnostics_follow_cursors_and_retain_only_safe_status_fields() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                MCP_SERVER_STATUS_LIST,
                json!({
                    "data": [{
                        "name": "caffold",
                        "runtimeStatus": "connected",
                        "authStatus": "unsupported",
                        "tools": { "private": { "description": "not projected" } },
                        "resources": [{ "uri": "https://private.example/resource" }]
                    }],
                    "nextCursor": "mcp-page-2"
                }),
            ),
            MockCodexResponse::ok(
                MCP_SERVER_STATUS_LIST,
                json!({
                    "data": [
                        {
                            "name": "caffold",
                            "runtimeStatus": "failed",
                            "authStatus": "unsupported"
                        },
                        {
                            "name": "remote-tools",
                            "runtimeStatus": "authenticationRequired",
                            "authStatus": "oAuth"
                        }
                    ],
                    "nextCursor": null
                }),
            ),
        ]);

        let servers = client
            .list_all_mcp_server_diagnostics("thread-1")
            .await
            .expect("MCP server diagnostics");
        assert_eq!(
            serde_json::to_value(servers).unwrap(),
            json!([
                {
                    "name": "caffold",
                    "runtimeStatus": "connected",
                    "authStatus": "unsupported"
                },
                {
                    "name": "remote-tools",
                    "runtimeStatus": "authenticationRequired",
                    "authStatus": "oAuth"
                }
            ])
        );
        assert_eq!(
            client.mock_requests().await,
            [
                (
                    MCP_SERVER_STATUS_LIST.to_string(),
                    json!({
                        "limit": 100,
                        "detail": "toolsAndAuthOnly",
                        "threadId": "thread-1"
                    })
                ),
                (
                    MCP_SERVER_STATUS_LIST.to_string(),
                    json!({
                        "cursor": "mcp-page-2",
                        "limit": 100,
                        "detail": "toolsAndAuthOnly",
                        "threadId": "thread-1"
                    })
                )
            ]
        );
    }

    #[tokio::test]
    async fn mcp_diagnostics_reject_a_repeated_cursor() {
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                MCP_SERVER_STATUS_LIST,
                json!({ "data": [], "nextCursor": "same" }),
            ),
            MockCodexResponse::ok(
                MCP_SERVER_STATUS_LIST,
                json!({ "data": [], "nextCursor": "same" }),
            ),
        ]);

        assert!(matches!(
            client.list_all_mcp_server_diagnostics("thread-1").await,
            Err(CodexThreadError::Protocol(message)) if message.contains("repeated")
        ));
    }

    #[test]
    fn request_timeout_errors_identify_the_rpc_request() {
        let error = CodexThreadError::RequestTimeout {
            method: THREAD_RESUME,
            request_id: 42,
            timeout_ms: HISTORY_REQUEST_TIMEOUT.as_millis() as u64,
        };

        assert_eq!(
            error.to_string(),
            "Codex app-server thread/resume request 42 timed out after 120000ms."
        );
        assert!(!error.is_connection_failure());
    }

    #[tokio::test]
    async fn external_thread_sync_reads_without_resuming_or_unsubscribing() {
        let idle_thread = json!({
            "id": "thread-external",
            "preview": "External task",
            "status": { "type": "idle" },
            "cwd": "Workspace/rust/codger",
            "createdAt": 1.0,
            "updatedAt": 2.0,
            "turns": []
        });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/read",
                json!({
                    "thread": idle_thread
                }),
            ),
            MockCodexResponse::ok(
                "thread/turns/list",
                json!({
                    "data": [{
                        "id": "turn-external",
                        "status": "inProgress",
                        "items": [],
                        "error": null
                    }]
                }),
            ),
        ]);
        let (thread, turns) = tokio::try_join!(
            client.read_thread("thread-external"),
            client.list_thread_turns("thread-external", None, 8),
        )
        .unwrap();

        assert_eq!(thread.status, protocol::ThreadStatus::Idle);
        assert_eq!(turns.data[0].status, protocol::TurnStatus::InProgress);

        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/read", "thread/turns/list"]
        );
    }

    #[tokio::test]
    async fn lists_threads_from_the_app_server_state_db() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            THREAD_LIST,
            ThreadListResponse {
                data: Vec::new(),
                next_cursor: None,
                backwards_cursor: None,
            },
        )]);

        client.list_threads(None, 100).await.expect("list threads");

        assert_eq!(
            client.mock_requests().await,
            vec![(
                THREAD_LIST.to_string(),
                json!({
                    "limit": 100,
                    "sortKey": "recency_at",
                    "sortDirection": "desc",
                    "archived": false,
                    "useStateDbOnly": true
                })
            )]
        );
    }

    #[tokio::test]
    async fn unarchives_threads_with_the_canonical_app_server_method() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            THREAD_UNARCHIVE,
            json!({
                "thread": {
                    "id": "thread_1",
                    "preview": "Restored task",
                    "status": { "type": "idle" },
                    "cwd": "/tmp/project",
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": []
                }
            }),
        )]);

        let thread = client
            .unarchive_thread("thread_1")
            .await
            .expect("unarchive thread");

        assert_eq!(thread.id, "thread_1");
        assert_eq!(
            client.mock_requests().await,
            vec![(
                THREAD_UNARCHIVE.to_string(),
                json!({ "threadId": "thread_1" })
            )]
        );
    }

    #[tokio::test]
    async fn initial_history_requires_the_created_identity_and_a_full_page() {
        let thread = json!({"id":"empty", "preview":"", "status":{"type":"idle"}, "cwd":"/tmp/project", "turns":[]});
        let valid = json!({"thread":thread, "cwd":"/tmp/project", "initialTurnsPage":{"data":[],"nextCursor":null,"backwardsCursor":null}});
        let mut different = valid.clone();
        different["thread"]["id"] = json!("another-thread");
        let mut missing = valid.clone();
        missing.as_object_mut().unwrap().remove("initialTurnsPage");
        let mut partial = valid.clone();
        partial["initialTurnsPage"]["data"] =
            json!([{"id":"turn", "status":"completed", "items":[], "itemsView":"summary"}]);

        for response in [different, missing, partial] {
            let client =
                CodexThreadClient::mock(vec![MockCodexResponse::ok(THREAD_RESUME, response)]);
            assert!(matches!(
                client.initialize_thread_history("empty", "default").await,
                Err(CodexThreadError::Protocol(_))
            ));
        }

        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(THREAD_RESUME, valid)]);
        assert!(
            client
                .initialize_thread_history("empty", "default")
                .await
                .unwrap()
                .initial_turns_page
                .unwrap()
                .data
                .is_empty()
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "requires installed Codex and an isolated app-server socket; does not submit model turns"]
    async fn live_empty_codex_thread_survives_detach_and_runtime_restart() {
        let project = tempfile::tempdir().unwrap();
        let mut server = SocketAppServer::start()
            .await
            .expect("start test-owned app-server");
        let installation = inspect_codex_installation().await.unwrap();
        let daemon = CodexDaemonInfo {
            status: "isolatedTestRuntime".into(),
            backend: Some("unixSocket".into()),
            pid: None,
            managed_codex_path: Some(installation.path.display().to_string()),
            managed_codex_version: installation.executable.version.clone(),
            socket_path: Some(server.socket_path.display().to_string()),
            cli_version: installation.executable.version.clone(),
            app_server_version: installation.executable.version.clone(),
        };
        let client = CodexThreadClient::start_with_proxy(
            &installation.path,
            Some(&server.socket_path),
            daemon.clone(),
            None,
        )
        .await
        .unwrap();

        let mut cleanup = client.clone();
        let mut created = None;
        let result: Result<(), CodexThreadError> = async {
            let started = client
                .start_thread(project.path().to_str().unwrap(), None, "default")
                .await?;
            let id = started.thread_id;
            created = Some(id.clone());
            let initialized = client
                .initialize_created_thread(&id, "Empty restart test", NORMAL_SPEED)
                .await?;
            assert!(initialized.initial_turns_page.unwrap().data.is_empty());

            client.unsubscribe_thread(&id).await?;
            let resumed = client
                .resume_thread_with_page(&id, false, "default")
                .await?;
            assert_eq!(resumed.thread.id, id);

            client.shutdown().await;
            server
                .restart()
                .await
                .expect("restart only the test-owned daemon");
            let replacement = CodexThreadClient::start_with_proxy(
                &installation.path,
                Some(&server.socket_path),
                daemon,
                None,
            )
            .await?;
            cleanup = replacement.clone();
            let resumed = replacement
                .resume_thread_with_page(&id, true, "default")
                .await?;
            assert_eq!(resumed.thread.id, id);
            assert_eq!(resumed.thread.status, ThreadStatus::Idle);
            assert!(resumed.initial_turns_page.unwrap().data.is_empty());

            // Inspect only the provider-owned rollout of this test-created
            // thread. A readable empty page alone cannot prove that the first
            // turn's developer guidance survived the restart.
            let path = resumed.thread.path.as_deref().unwrap();
            let rollout = tokio::fs::read_to_string(path).await.unwrap();
            let naming_items = rollout
                .lines()
                .map(|line| serde_json::from_str::<Value>(line).unwrap())
                .filter(|record| {
                    record["type"] == "response_item"
                        && record["payload"]["role"] == "developer"
                        && record["payload"]["content"]
                            .as_array()
                            .is_some_and(|content| {
                                content.iter().any(|item| {
                                    item["text"] == CAFFOLD_FIRST_TURN_NAMING_INSTRUCTIONS
                                })
                            })
                })
                .count();
            assert_eq!(
                naming_items, 1,
                "creation must durably record the policy once"
            );
            eprintln!("EMPTY_THREAD_RESTART_VERIFIED thread={id}");
            Ok(())
        }
        .await;

        let deleted = match created {
            Some(id) => cleanup.delete_thread(&id).await,
            None => Ok(()),
        };
        cleanup.shutdown().await;
        client.shutdown().await;
        server.stop().await;
        result.expect(
            "empty thread must survive detachment and an app-server restart without a prompt",
        );
        deleted.expect("remove only the test-created provider thread");
    }

    #[tokio::test]
    async fn starts_new_threads_with_caffold_mcp_only() {
        let mut bindings =
            CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        bindings.preview_root = Some("/data/previews".into());
        let client = CodexThreadClient::mock_with_mcp(
            vec![
                MockCodexResponse::ok(
                    THREAD_START,
                    json!({
                        "thread": {
                            "id": "thread_mcp",
                            "preview": "MCP task",
                            "status": { "type": "idle" },
                            "cwd": "/tmp/project",
                            "turns": [],
                        },
                        "serviceTier": "default",
                    }),
                ),
                MockCodexResponse::ok_for(
                    MCP_SERVER_RESOURCE_READ,
                    json!({
                        "threadId": "thread_mcp",
                        "server": CAFFOLD_MCP_SERVER_NAME,
                        "uri": SESSION_READY.uri,
                    }),
                    SESSION_READY.read(),
                ),
                MockCodexResponse::ok(THREAD_NAME_SET, json!({})),
                MockCodexResponse::ok(THREAD_INJECT_ITEMS, json!({})),
                MockCodexResponse::ok(
                    THREAD_RESUME,
                    json!({
                        "thread": {"id":"thread_mcp", "preview":"MCP task", "status":{"type":"idle"}, "cwd":"/tmp/project", "turns":[]},
                        "cwd":"/tmp/project",
                        "initialTurnsPage":{"data":[],"nextCursor":null,"backwardsCursor":null}
                    }),
                ),
            ],
            bindings.clone(),
        );

        client
            .start_thread("/tmp/project", None, "default")
            .await
            .expect("start a Caffold MCP-backed thread");
        client
            .initialize_created_thread("thread_mcp", "MCP task", NORMAL_SPEED)
            .await
            .unwrap();

        let requests = client.mock_requests().await;
        let started = &requests[0].1;
        assert_eq!(
            started["runtimeWorkspaceRoots"],
            json!(["/tmp/project", "/data/previews"])
        );
        assert!(started.get("developerInstructions").is_none());
        assert_eq!(started.get("dynamicTools"), None);
        let server = &started["config"]["mcp_servers.caffold"];
        assert_eq!(server["url"], "http://127.0.0.1:5177/api/codex/mcp");
        let token = server["http_headers"][CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .expect("thread start carries an opaque binding header");
        assert_eq!(bindings.resolve(token).await, None);
        assert_eq!(requests[1].0, MCP_SERVER_RESOURCE_READ);
        assert_eq!(requests[3].0, THREAD_INJECT_ITEMS);
        assert_eq!(
            requests[3].1,
            json!({
                "threadId": "thread_mcp",
                "items": [{"type":"message","role":"developer","content":[{"type":"input_text","text":CAFFOLD_FIRST_TURN_NAMING_INSTRUCTIONS}]}]
            })
        );
        assert_eq!(requests.len(), 5);
        assert_eq!(requests[4].0, THREAD_RESUME);
        assert_eq!(requests[4].1["initialTurnsPage"]["itemsView"], "full");
        assert!(
            requests[4].1.get("config").is_none(),
            "initial history preserves the established MCP binding"
        );
    }

    #[tokio::test]
    async fn preview_access_follows_the_project_on_fork_move_and_turn() {
        let mut bindings =
            CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        bindings.preview_root = Some("/data/previews".into());

        // Only the outbound requests matter here. Stop at each RPC boundary.
        let responses = [THREAD_FORK, THREAD_RESUME, TURN_START, TURN_START]
            .into_iter()
            .map(|method| MockCodexResponse::error(method, CodexThreadError::ProcessUnavailable))
            .collect();
        let client = CodexThreadClient::mock_with_mcp(responses, bindings);

        assert!(client.fork_thread("task", "/project").await.is_err());
        assert!(
            client
                .move_working_directory("task", "/moved", "default")
                .await
                .is_err()
        );
        for cwd in ["/moved", "/data/previews"] {
            let result = client
                .start_turn("task", cwd, "Inspect", &[], CodexTurnOptions::default())
                .await;
            assert!(result.is_err());
        }

        let requests = client.mock_requests().await;
        let roots: Vec<_> = requests
            .iter()
            .map(|(_, params)| &params["runtimeWorkspaceRoots"])
            .collect();
        assert_eq!(roots[0], &json!(["/project", "/data/previews"]));
        assert_eq!(roots[1], &json!(["/moved", "/data/previews"]));
        assert_eq!(roots[2], roots[1]);
        assert_eq!(roots[3], &json!(["/data/previews"]));
    }

    #[tokio::test]
    async fn forks_threads_with_whole_history_a_project_root_and_fresh_caffold_mcp() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let client = CodexThreadClient::mock_with_mcp(
            vec![
                MockCodexResponse::ok(
                    THREAD_FORK,
                    json!({
                        "thread": {
                            "id": "thread_child",
                            "preview": "Inherited history",
                            "status": { "type": "idle" },
                            "cwd": "/tmp/project",
                            "forkedFromId": "thread_source",
                            "turns": []
                        },
                        "cwd": "/tmp/project",
                        "model": "gpt-5.5",
                        "reasoningEffort": "high",
                        "approvalPolicy": "on-request",
                        "approvalsReviewer": "auto_review",
                        "sandbox": { "type": "workspaceWrite" },
                        "serviceTier": "priority"
                    }),
                ),
                MockCodexResponse::ok_for(
                    MCP_SERVER_RESOURCE_READ,
                    json!({
                        "threadId": "thread_child",
                        "server": CAFFOLD_MCP_SERVER_NAME,
                        "uri": SESSION_READY.uri,
                    }),
                    SESSION_READY.read(),
                ),
            ],
            bindings.clone(),
        );

        let forked = client
            .fork_thread("thread_source", "/tmp/project")
            .await
            .expect("fork an idle thread");

        assert_eq!(forked.source_thread_id, "thread_source");
        assert_eq!(forked.thread_id, "thread_child");
        assert_eq!(forked.model.as_deref(), Some("gpt-5.5"));
        assert_eq!(forked.reasoning_effort.as_deref(), Some("high"));
        assert_eq!(
            forked.permission_mode,
            Some(CodexPermissionMode::ApproveForMe)
        );
        assert_eq!(forked.speed, "priority");

        let requests = client.mock_requests().await;
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0].0, THREAD_FORK);
        let request = &requests[0].1;
        assert_eq!(request["threadId"], "thread_source");
        assert_eq!(request["cwd"], "/tmp/project");
        assert_eq!(request["runtimeWorkspaceRoots"], json!(["/tmp/project"]));
        assert_eq!(request["excludeTurns"], true);
        assert_eq!(request["deferGoalContinuation"], true);
        assert_eq!(request.get("lastTurnId"), None);
        assert_eq!(request.get("beforeTurnId"), None);
        let token = request["config"]["mcp_servers.caffold"]["http_headers"]
            [CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .expect("fork carries a fresh opaque binding header");
        assert_eq!(bindings.resolve(token).await, None);
        assert_eq!(requests[1].0, MCP_SERVER_RESOURCE_READ);
    }

    #[tokio::test]
    async fn a_mismatched_fork_source_is_deleted_before_it_can_be_claimed() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let client = CodexThreadClient::mock_with_mcp(
            vec![
                MockCodexResponse::ok(
                    THREAD_FORK,
                    json!({
                        "thread": {
                            "id": "thread_child",
                            "preview": "Wrong source",
                            "status": { "type": "idle" },
                            "cwd": "/tmp/project",
                            "forkedFromId": "another_source",
                            "turns": []
                        },
                        "cwd": "/tmp/project"
                    }),
                ),
                MockCodexResponse::ok(THREAD_DELETE, json!({})),
            ],
            bindings.clone(),
        );

        let error = client
            .fork_thread("thread_source", "/tmp/project")
            .await
            .expect_err("a provider-mismatched child must be rejected");
        assert!(error.to_string().contains("different source thread id"));

        let requests = client.mock_requests().await;
        let token = requests[0].1["config"]["mcp_servers.caffold"]["http_headers"]
            [CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .unwrap();
        assert_eq!(bindings.resolve(token).await, None);
        assert_eq!(
            requests[1],
            (
                THREAD_DELETE.to_string(),
                json!({ "threadId": "thread_child" })
            )
        );
    }

    #[tokio::test]
    async fn a_failed_fork_request_discards_its_pending_caffold_mcp_binding() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let client = CodexThreadClient::mock_with_mcp(
            vec![MockCodexResponse::error(
                THREAD_FORK,
                CodexThreadError::Protocol("fork unavailable".to_string()),
            )],
            bindings.clone(),
        );

        let error = client
            .fork_thread("thread_source", "/tmp/project")
            .await
            .expect_err("provider fork failure must be reported");
        assert!(error.to_string().contains("fork unavailable"));

        let requests = client.mock_requests().await;
        assert_eq!(requests.len(), 1);
        let token = requests[0].1["config"]["mcp_servers.caffold"]["http_headers"]
            [CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .unwrap();
        assert_eq!(bindings.resolve(token).await, None);
    }

    #[tokio::test]
    async fn invalid_fork_children_are_never_returned_or_mistaken_for_the_source() {
        let cases = [
            (
                "empty id",
                "",
                json!("thread_source"),
                json!({ "type": "idle" }),
                "/tmp/project",
                false,
                "empty child thread id",
            ),
            (
                "source id",
                "thread_source",
                json!("thread_source"),
                json!({ "type": "idle" }),
                "/tmp/project",
                false,
                "source thread as its own fork",
            ),
            (
                "whitespace id",
                " thread_child ",
                json!("thread_source"),
                json!({ "type": "idle" }),
                "/tmp/project",
                true,
                "invalid child thread id",
            ),
            (
                "invalid provenance",
                "thread_child",
                json!(7),
                json!({ "type": "idle" }),
                "/tmp/project",
                true,
                "invalid fork source thread id",
            ),
            (
                "changed cwd",
                "thread_child",
                json!("thread_source"),
                json!({ "type": "idle" }),
                "/tmp/other",
                true,
                "silently changed the fork working directory",
            ),
            (
                "active child",
                "thread_child",
                json!("thread_source"),
                json!({ "type": "active", "activeFlags": [] }),
                "/tmp/project",
                true,
                "fork that was not idle",
            ),
        ];

        for (
            label,
            child_thread_id,
            forked_from_id,
            status,
            response_cwd,
            delete_child,
            expected_message,
        ) in cases
        {
            let mut responses = vec![MockCodexResponse::ok(
                THREAD_FORK,
                json!({
                    "thread": {
                        "id": child_thread_id,
                        "preview": "Invalid child",
                        "status": status,
                        "cwd": "/tmp/project",
                        "forkedFromId": forked_from_id,
                        "turns": []
                    },
                    "cwd": response_cwd
                }),
            )];
            if delete_child {
                responses.push(MockCodexResponse::ok(THREAD_DELETE, json!({})));
            }
            let client = CodexThreadClient::mock(responses);

            let error = client
                .fork_thread("thread_source", "/tmp/project")
                .await
                .unwrap_err();
            assert!(
                error.to_string().contains(expected_message),
                "{label}: {error}"
            );

            let requests = client.mock_requests().await;
            assert_eq!(requests.len(), usize::from(delete_child) + 1, "{label}");
            if delete_child {
                assert_eq!(requests[1].0, THREAD_DELETE, "{label}");
                assert_eq!(requests[1].1["threadId"], child_thread_id, "{label}");
            }
        }
    }

    #[tokio::test]
    async fn a_fork_whose_caffold_mcp_session_cannot_be_promoted_is_deleted() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let client = CodexThreadClient::mock_with_mcp(
            vec![
                MockCodexResponse::ok(
                    THREAD_FORK,
                    json!({
                        "thread": {
                            "id": "thread_child",
                            "preview": "Unreachable MCP",
                            "status": { "type": "idle" },
                            "cwd": "/tmp/project",
                            "forkedFromId": "thread_source",
                            "turns": []
                        },
                        "cwd": "/tmp/project"
                    }),
                ),
                MockCodexResponse::error(
                    MCP_SERVER_RESOURCE_READ,
                    CodexThreadError::Protocol("MCP readiness failed".to_string()),
                ),
                MockCodexResponse::ok(THREAD_DELETE, json!({})),
            ],
            bindings.clone(),
        );

        let error = client
            .fork_thread("thread_source", "/tmp/project")
            .await
            .expect_err("unpromoted child must not escape");
        assert!(error.to_string().contains("MCP readiness failed"));

        let requests = client.mock_requests().await;
        let token = requests[0].1["config"]["mcp_servers.caffold"]["http_headers"]
            [CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .unwrap();
        assert_eq!(bindings.resolve(token).await, None);
        assert_eq!(
            requests
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            [THREAD_FORK, MCP_SERVER_RESOURCE_READ, THREAD_DELETE]
        );
        assert_eq!(requests[2].1, json!({ "threadId": "thread_child" }));
    }

    #[tokio::test]
    async fn a_thread_start_without_a_confirmed_mcp_promotion_is_rolled_back() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let client = CodexThreadClient::mock_with_mcp(
            vec![
                MockCodexResponse::ok(
                    THREAD_START,
                    json!({
                        "thread": {
                            "id": "thread_unconfirmed",
                            "preview": "MCP task",
                            "status": { "type": "idle" },
                            "cwd": "/tmp/project",
                            "turns": [],
                        },
                        "serviceTier": "default",
                    }),
                ),
                MockCodexResponse::ok(MCP_SERVER_RESOURCE_READ, json!({ "contents": [] })),
                MockCodexResponse::ok(THREAD_DELETE, json!({})),
            ],
            bindings.clone(),
        );

        let error = client
            .start_thread("/tmp/project", None, "default")
            .await
            .expect_err("an unconfirmed MCP promotion must fail thread creation");
        assert!(
            error
                .to_string()
                .contains("did not confirm Caffold MCP session promotion")
        );

        let requests = client.mock_requests().await;
        let binding = requests[0].1["config"]["mcp_servers.caffold"]["http_headers"]
            [CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .unwrap();
        assert_eq!(bindings.resolve(binding).await, None);
        assert_eq!(requests[2].0, THREAD_DELETE);
        assert_eq!(requests[2].1, json!({ "threadId": "thread_unconfirmed" }));
    }

    #[tokio::test]
    async fn a_failed_thread_start_discards_its_pending_mcp_binding() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let client = CodexThreadClient::mock_with_mcp(
            vec![MockCodexResponse::error(
                THREAD_START,
                CodexThreadError::Protocol("start failed".to_string()),
            )],
            bindings.clone(),
        );

        assert!(
            client
                .start_thread("/tmp/project", None, "default")
                .await
                .is_err()
        );

        let requests = client.mock_requests().await;
        let token = requests[0].1["config"]["mcp_servers.caffold"]["http_headers"]
            [CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .unwrap();
        assert_eq!(bindings.resolve(token).await, None);
    }

    #[tokio::test]
    async fn resumes_legacy_threads_with_a_new_caffold_mcp_binding() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let client = CodexThreadClient::mock_with_mcp(
            vec![
                MockCodexResponse::ok(
                    THREAD_RESUME,
                    json!({
                        "thread": {
                            "id": "thread_legacy",
                            "preview": "Legacy dynamic tools",
                            "status": { "type": "idle" },
                            "cwd": "/tmp/project",
                            "turns": [],
                        },
                        "cwd": "/tmp/project",
                        "initialTurnsPage": null,
                    }),
                ),
                MockCodexResponse::ok_for(
                    MCP_SERVER_RESOURCE_READ,
                    json!({
                        "threadId": "thread_legacy",
                        "server": CAFFOLD_MCP_SERVER_NAME,
                        "uri": SESSION_READY.uri,
                    }),
                    SESSION_READY.read(),
                ),
            ],
            bindings.clone(),
        );

        client
            .resume_thread_with_page("thread_legacy", false, "default")
            .await
            .expect("resume with Caffold MCP");

        let requests = client.mock_requests().await;
        assert_eq!(
            requests
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            [THREAD_RESUME, MCP_SERVER_RESOURCE_READ]
        );
        assert!(requests[0].1.get("developerInstructions").is_none());
        let request = &requests[0].1;
        let token = request["config"]["mcp_servers.caffold"]["http_headers"]
            [CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .expect("resume carries a binding header");
        assert_eq!(bindings.resolve(token).await, None);
        assert_eq!(requests[1].0, MCP_SERVER_RESOURCE_READ);
    }

    #[tokio::test]
    async fn an_idle_report_for_another_thread_cannot_authorize_detachment() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            THREAD_READ,
            json!({
                "thread": {
                    "id": "another",
                    "preview": "",
                    "status": {"type": "idle"},
                    "cwd": "/tmp/project",
                    "turns": [],
                }
            }),
        )]);
        client
            .stale_caffold_tools
            .lock()
            .await
            .insert("original".into());

        let result = client.tool_refresh("original").await;
        assert!(
            matches!(result, Err(CodexThreadError::Protocol(message)) if message.contains("different thread"))
        );
        assert!(client.stale_caffold_tools.lock().await.contains("original"));
    }

    #[tokio::test]
    async fn a_different_thread_cannot_promote_the_staged_mcp_binding() {
        let bindings = CodexMcpBindings::memory("http://localhost/api/codex/mcp".into());
        let client = CodexThreadClient::mock_with_mcp(
            vec![MockCodexResponse::ok(
                THREAD_RESUME,
                json!({
                    "thread": {
                        "id": "another",
                        "preview": "",
                        "status": { "type": "idle" },
                        "cwd": "/tmp/project",
                        "turns": [],
                    },
                    "cwd": "/tmp/project",
                }),
            )],
            bindings.clone(),
        );

        let error = client
            .resume_thread_with_page("original", false, "default")
            .await
            .unwrap_err();
        assert!(error.to_string().contains("resumed a different thread"));
        let requests = client.mock_requests().await;
        assert_eq!(requests.len(), 1);
        let staged = requests[0].1["config"]["mcp_servers.caffold"]["http_headers"]
            [CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .unwrap();
        assert_eq!(bindings.resolve(staged).await, None);
    }

    #[tokio::test]
    async fn a_failed_reattach_promotion_keeps_an_older_live_session() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let existing_binding = bindings.begin_reattach("thread_legacy").await.unwrap();
        bindings
            .commit_reattach(&existing_binding, "thread_legacy")
            .await
            .unwrap();
        let existing_session = bindings
            .initialize_session(&existing_binding)
            .await
            .unwrap();
        bindings
            .complete_bootstrap(&existing_binding, "thread_legacy")
            .await
            .unwrap();

        let client = CodexThreadClient::mock_with_mcp(
            vec![
                MockCodexResponse::ok(
                    THREAD_RESUME,
                    json!({
                        "thread": {
                            "id": "thread_legacy",
                            "preview": "Legacy dynamic tools",
                            "status": { "type": "idle" },
                            "cwd": "/tmp/project",
                            "turns": [],
                        },
                        "cwd": "/tmp/project",
                        "initialTurnsPage": null,
                    }),
                ),
                MockCodexResponse::ok(MCP_SERVER_RESOURCE_READ, json!({ "contents": [] })),
            ],
            bindings.clone(),
        );

        client
            .resume_thread_with_page("thread_legacy", false, "default")
            .await
            .expect_err("an unconfirmed MCP promotion must fail reattachment");

        let requests = client.mock_requests().await;
        let staged_binding = requests[0].1["config"]["mcp_servers.caffold"]["http_headers"]
            [CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .unwrap();
        assert_eq!(bindings.resolve(staged_binding).await, None);
        assert_eq!(
            bindings
                .authorize_session(&existing_binding, &existing_session)
                .await,
            McpSessionAuthorization::Task("thread_legacy".to_string())
        );
    }

    #[tokio::test]
    async fn a_failed_resume_discards_only_its_staged_mcp_binding() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let existing = bindings.begin_reattach("thread_1").await.unwrap();
        bindings
            .commit_reattach(&existing, "thread_1")
            .await
            .unwrap();
        let client = CodexThreadClient::mock_with_mcp(
            vec![MockCodexResponse::error(
                THREAD_RESUME,
                CodexThreadError::Protocol("resume failed".to_string()),
            )],
            bindings.clone(),
        );

        assert!(
            client
                .resume_thread_with_page("thread_1", false, "default")
                .await
                .is_err()
        );

        let request = &client.mock_requests().await[0].1;
        let staged = request["config"]["mcp_servers.caffold"]["http_headers"]
            [CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .unwrap();
        assert_ne!(staged, existing);
        assert_eq!(bindings.resolve(staged).await, None);
        assert_eq!(
            bindings.resolve(&existing).await,
            Some(CodexMcpBindingTarget::Thread("thread_1".to_string()))
        );
    }

    #[tokio::test]
    async fn deletes_threads_with_the_canonical_app_server_method() {
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(THREAD_DELETE, json!({}))]);

        client
            .delete_thread("thread_1")
            .await
            .expect("delete thread");

        assert_eq!(
            client.mock_requests().await,
            vec![(THREAD_DELETE.to_string(), json!({ "threadId": "thread_1" }))]
        );
    }

    #[tokio::test]
    async fn delete_accepts_a_missing_rollout_only_for_the_requested_thread() {
        let error = classify_json_rpc_error(
            Some(THREAD_DELETE),
            &json!({"code": -32600, "message": "no rollout found for thread id thread_1"}),
        );
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(THREAD_DELETE, error)]);
        client.delete_thread("thread_1").await.unwrap();

        let error = classify_json_rpc_error(
            Some(THREAD_DELETE),
            &json!({"code": -32600, "message": "no rollout found for thread id thread_10"}),
        );
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(THREAD_DELETE, error)]);
        assert!(client.delete_thread("thread_1").await.is_err());

        let error = classify_json_rpc_error(
            Some(THREAD_DELETE),
            &json!({"code": -32603, "message": "no rollout found for thread id thread_1"}),
        );
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(THREAD_DELETE, error)]);
        assert!(client.delete_thread("thread_1").await.is_err());
    }

    #[tokio::test]
    async fn request_timeouts_do_not_publish_a_connection_error() {
        let request_error = CodexThreadError::RequestTimeout {
            method: THREAD_LIST,
            request_id: 7,
            timeout_ms: HISTORY_REQUEST_TIMEOUT.as_millis() as u64,
        };
        let client =
            CodexThreadClient::mock(vec![MockCodexResponse::error(THREAD_LIST, request_error)]);
        let mut events = client.subscribe();

        assert!(matches!(
            client.list_threads(None, 100).await,
            Err(CodexThreadError::RequestTimeout {
                method: THREAD_LIST,
                request_id: 7,
                timeout_ms: 120_000,
            })
        ));
        assert!(
            timeout(Duration::from_millis(100), events.recv())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn treats_app_server_stderr_as_diagnostic_output() {
        let (mut writer, reader) = tokio::io::duplex(256);
        let (events, mut receiver) = broadcast::channel(4);
        let reader = tokio::spawn(read_thread_server_stderr(
            BufReader::new(reader).lines(),
            events,
        ));

        writer
            .write_all(b"warning: diagnostic only\n")
            .await
            .expect("write stderr fixture");
        writer.shutdown().await.expect("close stderr fixture");

        assert_eq!(
            timeout(Duration::from_secs(1), receiver.recv())
                .await
                .expect("receive diagnostic")
                .expect("diagnostic channel remains readable"),
            CodexRuntimeEvent::Diagnostic {
                message: "Codex app-server stderr: warning: diagnostic only".to_string(),
            }
        );
        reader.await.expect("stderr reader exits cleanly");
    }

    #[tokio::test]
    async fn redacts_mcp_capabilities_from_app_server_stderr() {
        let (mut writer, reader) = tokio::io::duplex(512);
        let (events, mut receiver) = broadcast::channel(4);
        let reader = tokio::spawn(read_thread_server_stderr(
            BufReader::new(reader).lines(),
            events,
        ));
        let token = format!("p1.{}", "a".repeat(64));

        writer
            .write_all(format!("request config contained {token}\n").as_bytes())
            .await
            .expect("write capability-bearing stderr fixture");
        writer.shutdown().await.expect("close stderr fixture");

        let event = timeout(Duration::from_secs(1), receiver.recv())
            .await
            .expect("receive redacted diagnostic")
            .expect("diagnostic channel remains readable");
        let CodexRuntimeEvent::Diagnostic { message } = event else {
            panic!("expected a diagnostic")
        };
        assert!(!message.contains(&token));
        assert!(message.contains("[REDACTED CAFFOLD MCP CAPABILITY]"));
        reader.await.expect("stderr reader exits cleanly");
    }

    #[test]
    fn classifies_invalid_params_by_standard_code() {
        let error = classify_json_rpc_error(
            Some(TURN_START),
            &json!({
                "code": -32602,
                "message": "missing field `threadId`"
            }),
        );

        assert!(matches!(
            error,
            CodexThreadError::InvalidParams(message)
                if message == "missing field `threadId`"
        ));
    }

    #[test]
    fn redacts_mcp_capabilities_from_app_server_errors() {
        let token = format!("p1.{}", "a".repeat(64));
        let error = classify_json_rpc_error(
            Some(THREAD_START),
            &json!({
                "code": -32602,
                "message": format!("invalid config header {token}")
            }),
        );

        let CodexThreadError::InvalidParams(message) = error else {
            panic!("expected invalid parameters")
        };
        assert!(!message.contains(&token));
        assert!(message.contains("[REDACTED CAFFOLD MCP CAPABILITY]"));
    }

    #[test]
    fn classifies_unavailable_thread_by_request_method() {
        for method in [THREAD_READ, THREAD_RESUME, THREAD_TURNS_LIST] {
            let error = classify_json_rpc_error(
                Some(method),
                &json!({
                    "code": -32600,
                    "message": "no rollout found for thread id example"
                }),
            );

            assert!(matches!(
                error,
                CodexThreadError::ThreadUnavailable(message)
                    if message == "no rollout found for thread id example"
            ));
        }
    }

    #[test]
    fn classifies_stale_active_turn_by_request_method() {
        let error = classify_json_rpc_error(
            Some(TURN_STEER),
            &json!({
                "code": -32600,
                "message": "no active turn to steer"
            }),
        );

        assert!(matches!(
            error,
            CodexThreadError::TurnUnavailable(message)
                if message == "no active turn to steer"
        ));
    }

    #[test]
    fn explains_a_delete_refused_because_a_fork_reads_the_history() {
        use crate::agent::AgentError;

        // The refusal as Codex 0.162.1 words it.
        let error = classify_json_rpc_error(
            Some(THREAD_DELETE),
            &json!({
                "code": -32600,
                "message": "cannot delete thread 01a12000-0000-7000-8000-000000000001: forked history still references it"
            }),
        );

        assert!(matches!(error, CodexThreadError::ReferencedByFork));
        let AgentError::Failed(message) = AgentError::from(error) else {
            panic!("expected a failed deletion");
        };
        assert!(message.contains("Delete the fork first."));
        assert!(!message.contains("01a12000-0000-7000-8000-000000000001"));
        assert!(!message.contains("-32600"));
    }

    #[test]
    fn keeps_other_delete_refusals_in_codex_words() {
        let error = classify_json_rpc_error(
            Some(THREAD_DELETE),
            &json!({
                "code": -32600,
                "message": "thread not loaded: thread_1"
            }),
        );

        assert!(matches!(
            error,
            CodexThreadError::Protocol(message)
                if message == "thread not loaded: thread_1 (code -32600)"
        ));
    }

    #[test]
    fn keeps_non_thread_request_failures_as_protocol_errors() {
        let error = classify_json_rpc_error(
            Some(TURN_START),
            &json!({
                "code": -32600,
                "message": "request rejected"
            }),
        );

        assert!(matches!(
            error,
            CodexThreadError::Protocol(message)
                if message == "request rejected (code -32600)"
        ));
    }
}
