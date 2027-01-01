//! Grok, driven through its own leader and stdio bridge.
//!
//! Grok's harness is a leader process that owns sessions and turns, and a
//! bridge process that speaks JSON-RPC to it over stdio. Caffold runs one
//! bridge and multiplexes every Grok Task over it. What the leader owns
//! survives a Caffold restart; what this driver keeps is how to reach it: a
//! binding file per Task naming the native session the Task runs on, and the
//! session state it watches while a bridge is up.
//!
//! A Task's identifier is chosen by Caffold and given to Grok as the first
//! session's id, so the two are one name until a worktree switch forks the
//! session — from then on the binding says which native session answers to
//! the Task.

mod binding;
mod commands;
mod driver;
mod fork;
mod history;
mod protocol;
mod reading;
mod session;
mod status;
mod switching;
mod translate;
mod transport;

pub(super) use fork::Revision;

pub(crate) use self::status::GrokStatus;
#[cfg(test)]
pub(crate) use self::transport::mock::MockLeader;
pub(crate) use super::http_mcp::TaskMcpBindings as GrokMcpBindings;

use super::history::RecordedPage;
use crate::agent::BackgroundWork;
use crate::agent::role::{ConversationRole, bot_instructions};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    env, fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    sync::{Arc, Mutex as StdMutex},
};

use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::{Value, from_value, json};
use std::time::Duration;
#[cfg(test)]
use tokio::sync::mpsc;
use tokio::sync::{Mutex as AsyncMutex, broadcast};
use tokio::time::timeout;
use uuid::Uuid;

#[cfg(test)]
use self::transport::mock::MockBridge;
use self::{
    binding::{BindingStore, NativeSession},
    history::Cursor,
    protocol::{
        CAFFOLD_FIRST_TURN_NAMING_INSTRUCTIONS, CONFIG_MODEL, CONFIG_REASONING_EFFORT, CloseResult,
        ConfigOption, ModelState, ModelsListResult, NewSession, PermissionMode, PromptResult,
        SessionContext, SessionInfoResult, SessionLoadResult, SessionNewResult,
        SetConfigOptionResult, Update, UpdatesResult, UpdatesWindow,
    },
    session::{Session, SessionState},
    transport::{ANSWER_TIMEOUT, Bridge, Incoming, LEADER_SOCKET_FILE_NAME, Transport},
};
use super::{
    ActivityStatus, AgentCommand, ApprovalDecision, ApprovalRequest, CAFFOLD_SESSION_INSTRUCTIONS,
    ContextUsage, Conversation, ConversationItem, ItemKind, SessionEvent, SessionEventKind,
    ThreadStatus, Turn, TurnPage, TurnState, TurnStatus,
    driver::{
        AgentError, Driver, ModelOption, ModelReasoning, PermissionModeOption, PermissionModes,
        REVIEWED_PERMISSION_MODE, Setting, TurnOptions, TurnRejected, bounded,
    },
    http_mcp::{CAFFOLD_MCP_BINDING_HEADER, CAFFOLD_MCP_SERVER_NAME},
};

/// Why an operation on a Grok session did not happen.
#[derive(Debug, thiserror::Error, Clone)]
pub(crate) enum GrokError {
    /// The leader or the bridge could not be started, reached, or kept.
    #[error("The Grok bridge is unavailable: {0}")]
    Unreachable(String),
    /// Waiting on the leader ran out.
    #[error("Grok did not answer in time: {0}")]
    TimedOut(String),
    /// The leader said something this release cannot read.
    #[error("Grok protocol error: {0}")]
    Protocol(String),
    /// The leader answered, and the answer was a refusal.
    #[error("Grok refused: {0}")]
    Agent(String),
    /// The session's files are not where the leader was told to look.
    #[error("Grok no longer has the conversation: {0}")]
    ConversationGone(String),
    /// The turn asked about is not the one running.
    #[error("The Grok turn is not running: {0}")]
    TurnGone(String),
    /// No session is being watched under that Task's name.
    #[error("Caffold is not watching Grok conversation {0}.")]
    NotWatching(String),
    /// The question was no longer waiting.
    #[error("Nothing is waiting on approval {0}.")]
    NoSuchApproval(String),
    /// The Task's binding to its native session could not be read or kept.
    #[error("Grok binding error: {0}")]
    Binding(String),
}

impl From<GrokError> for AgentError {
    fn from(error: GrokError) -> Self {
        match error {
            GrokError::Unreachable(_) => AgentError::Unreachable(error.to_string()),
            GrokError::TimedOut(_) => AgentError::TimedOut(error.to_string()),
            GrokError::ConversationGone(_) | GrokError::NotWatching(_) => {
                AgentError::ConversationGone(error.to_string())
            }
            GrokError::TurnGone(_) => AgentError::TurnGone(error.to_string()),
            GrokError::Protocol(_)
            | GrokError::Agent(_)
            | GrokError::NoSuchApproval(_)
            | GrokError::Binding(_) => AgentError::Failed(error.to_string()),
        }
    }
}

impl From<GrokError> for TurnRejected {
    fn from(error: GrokError) -> Self {
        Self::Unavailable(error.into())
    }
}

/// Something a Grok session did that the rest of Caffold acts on.
#[derive(Debug, Clone)]
pub(crate) enum GrokRuntimeEvent {
    /// The conversation moved, in the vocabulary every agent reports in.
    Session(Box<SessionEvent>),
    /// The agent is blocked until someone answers.
    Approval {
        conversation_id: String,
        request: Box<ApprovalRequest>,
    },
    /// The bridge this session was watched through is gone, or the leader
    /// behind it was replaced. Opening the Task again loads it afresh.
    Unreachable {
        conversation_id: String,
        message: String,
    },
    /// Something worth writing down that nothing acts on.
    Diagnostic { message: String },
}

/// Why a later turn that asks for another mode is refused.
const PERMISSION_FIXED_WHEN_CONVERSATION_STARTS: &str =
    "Grok fixes the permission mode when the conversation starts; start a new Task to change it.";

/// What a person chose for a turn, in Grok's terms.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct GrokTurnOptions {
    pub(crate) model: Option<String>,
    pub(crate) effort: Option<String>,
    pub(crate) permission_mode: Option<String>,
}

/// The agent Caffold drives when a Task belongs to Grok.
#[derive(Clone)]
pub(crate) struct GrokClient {
    inner: Arc<GrokClientInner>,
    saved_permission: Option<Arc<SavedTaskPermission>>,
}

struct SavedTaskPermission {
    thread_id: String,
    mode: PermissionMode,
}

struct GrokClientInner {
    transport: Transport,
    bindings: BindingStore,
    /// Grok's own store of session records, a directory per session under
    /// one named after the working directory.
    records: PathBuf,
    /// Watched sessions, by Task id.
    sessions: AsyncMutex<HashMap<String, Arc<Session>>>,
    /// Which Task each native session id belongs to, for routing what the
    /// leader says.
    natives: AsyncMutex<HashMap<String, String>>,
    events: broadcast::Sender<GrokRuntimeEvent>,
    /// The catalog, as the bridge of one generation reported it.
    catalog: AsyncMutex<Option<(u64, Vec<ModelOption>)>>,
    /// How sessions reach the tools Caffold serves, once the server exists.
    mcp: StdMutex<Option<McpCarrier>>,
    /// The binding each open session was started or loaded with, by Task.
    mcp_tokens: AsyncMutex<HashMap<String, String>>,
    /// Tasks whose binding carries a worktree switch, so that turn ends and
    /// idle reports look at the file only for them.
    switching: StdMutex<HashSet<String>>,
    /// One switch run per Task at a time.
    switch_runs: AsyncMutex<HashMap<String, Arc<AsyncMutex<()>>>>,
}

/// The Caffold MCP server, as declared to every session: Grok's own address,
/// and the bindings that say which Task a call through it belongs to.
struct McpCarrier {
    bindings: GrokMcpBindings,
    endpoint: String,
}

/// A binding offered to one session start or load, kept if that request
/// succeeds and released if it fails.
struct OfferedMcpBinding {
    token: String,
}

/// How long `session/load` may take: it replays the session's history.
const LOAD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

/// What Grok leaves as it is when it names a session directory after the
/// working directory: ASCII letters and digits, `-`, `_`, `.` and `~`. Every
/// other byte of the UTF-8 path is percent-encoded.
const SESSION_DIRECTORY_NAME: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

fn session_directory_name(cwd: &str) -> String {
    utf8_percent_encode(cwd, SESSION_DIRECTORY_NAME).to_string()
}

impl GrokClient {
    pub(super) fn forget_role(&self, id: &str) {
        if let Some(mcp) = self
            .inner
            .mcp
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .as_ref()
        {
            mcp.bindings.bots.forget(id);
        }
    }

    /// The agent as reached through Caffold's own leader.
    ///
    /// Bindings live under the data directory; the leader socket lives where
    /// Grok looks for leaders, under a name of Caffold's.
    pub(crate) fn in_data_dir(data_dir: &Path) -> Self {
        let home = env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| data_dir.to_path_buf());
        let grok_home = home.join(".grok");
        Self::with_transport(
            Transport::grok(executable_path(), grok_home.join(LEADER_SOCKET_FILE_NAME)),
            data_dir.join("grok").join("bindings"),
            grok_home.join("sessions"),
        )
    }

    #[cfg(test)]
    pub(crate) fn mock(data_dir: &Path) -> (Self, mpsc::UnboundedReceiver<MockBridge>) {
        let (transport, bridges) = Transport::mock();
        (
            Self::with_transport(
                transport,
                data_dir.join("grok").join("bindings"),
                data_dir.join(".grok").join("sessions"),
            ),
            bridges,
        )
    }

    /// A client whose bridge dies the moment it is spawned, for tests that
    /// need Grok present and unreachable.
    #[cfg(test)]
    pub(crate) fn unreachable() -> Self {
        let (transport, bridges) = Transport::mock();
        drop(bridges);
        let dir = env::temp_dir().join(format!("caffold-grok-test-{}", Uuid::new_v4()));
        Self::with_transport(transport, dir.join("bindings"), dir.join("sessions"))
    }

    fn with_transport(transport: Transport, bindings: PathBuf, records: PathBuf) -> Self {
        let (events, _) = broadcast::channel(256);
        Self {
            inner: Arc::new(GrokClientInner {
                transport,
                bindings: BindingStore::new(bindings),
                records,
                sessions: AsyncMutex::new(HashMap::new()),
                natives: AsyncMutex::new(HashMap::new()),
                events,
                catalog: AsyncMutex::new(None),
                mcp: StdMutex::new(None),
                mcp_tokens: AsyncMutex::new(HashMap::new()),
                switching: StdMutex::new(HashSet::new()),
                switch_runs: AsyncMutex::new(HashMap::new()),
            }),
            saved_permission: None,
        }
    }

    pub(crate) fn driver(&self) -> Driver {
        Driver::Grok(self.clone())
    }

    /// Bind the Task's saved permission choice to its own session opens.
    pub(crate) fn driver_for_task(&self, thread_id: &str, permission_mode: Option<&str>) -> Driver {
        let mut client = self.clone();
        client.saved_permission = grok_permission_mode(permission_mode)
            .and_then(PermissionMode::from_name)
            .map(|mode| {
                Arc::new(SavedTaskPermission {
                    thread_id: thread_id.to_string(),
                    mode,
                })
            });
        client.driver()
    }

    pub(crate) fn subscribe(&self) -> broadcast::Receiver<GrokRuntimeEvent> {
        self.inner.events.subscribe()
    }

    /// Tell sessions where Caffold's tools are served, and how to prove which
    /// Task calls them.
    pub(crate) fn attach_mcp(&self, bindings: GrokMcpBindings, endpoint: String) {
        *self.inner.mcp.lock().unwrap_or_else(|p| p.into_inner()) =
            Some(McpCarrier { bindings, endpoint });
    }

    /// Begin carrying what the leader says into events. Armed once, at
    /// startup; nothing is started by it.
    pub(crate) fn watch(&self) {
        self.spawn_router();
    }

    /// Put the bridge down. The leader keeps running.
    pub(crate) async fn stop(&self) {
        self.inner.transport.stop().await;
    }

    // -----------------------------------------------------------------------
    // What the installation offers
    // -----------------------------------------------------------------------

    /// The models the leader offers, in the order it lists them.
    /// Forget the catalog, so the next asking reads it again.
    async fn forget_catalog(&self) {
        *self.inner.catalog.lock().await = None;
    }

    pub(crate) async fn models(&self) -> Result<Vec<ModelOption>, GrokError> {
        let bridge = self.inner.transport.bridge().await?;
        if let Some((generation, models)) = &*self.inner.catalog.lock().await
            && *generation == bridge.generation
        {
            return Ok(models.clone());
        }

        let state = match &bridge.hello().meta.model_state {
            // The hello carries the catalog; asking again would only repeat it.
            Some(state) => state.clone(),
            None => {
                let listed: ModelsListResult = serde_json::from_value(
                    self.inner
                        .transport
                        .call("_x.ai/models/list", json!({}))
                        .await?,
                )
                .map_err(|error| GrokError::Protocol(format!("models/list: {error}")))?;
                listed.result
            }
        };
        let models = model_options(&state);
        *self.inner.catalog.lock().await = Some((bridge.generation, models.clone()));
        Ok(models)
    }

    /// The ways a person can let Grok work. Named here, because the leader
    /// takes them as exclusive `session/new` flags rather than listing them.
    /// The catalog also says a later turn cannot change the chosen flag.
    pub(crate) fn permission_modes(&self) -> PermissionModes {
        let option =
            |mode: &str, label: &str, description: &str, dangerous: bool| PermissionModeOption {
                mode: mode.to_string(),
                label: label.to_string(),
                description: description.to_string(),
                allowed: true,
                unavailable_reason: None,
                dangerous,
            };

        PermissionModes {
            default_mode: PermissionMode::ASK.to_string(),
            options: vec![
                option(
                    PermissionMode::ASK,
                    "Ask first",
                    "Grok asks before anything its own policy does not already allow.",
                    false,
                ),
                option(
                    PermissionMode::AUTO,
                    "Grok decides",
                    "Grok decides what to allow, and asks nobody.",
                    false,
                ),
                option(
                    PermissionMode::BYPASS,
                    "Allow all",
                    "Every tool call runs. Grok does not ask.",
                    true,
                ),
            ],
            fixed_when_conversation_starts: true,
        }
    }

    // -----------------------------------------------------------------------
    // Sessions
    // -----------------------------------------------------------------------

    /// Begin a conversation, under an identifier Caffold chose.
    ///
    /// The binding is written first: a session the leader has and Caffold
    /// cannot find again would be a conversation lost, so the address exists
    /// before the thing it addresses. A session the leader creates under any
    /// other name is closed and deleted rather than adopted.
    #[cfg(test)]
    pub(crate) async fn start_conversation(
        &self,
        cwd: &str,
        options: &GrokTurnOptions,
    ) -> Result<Conversation, GrokError> {
        self.start_conversation_for(ConversationRole::Task, cwd, options)
            .await
    }

    pub(crate) async fn start_conversation_for(
        &self,
        role: ConversationRole,
        cwd: &str,
        options: &GrokTurnOptions,
    ) -> Result<Conversation, GrokError> {
        let id = Uuid::now_v7().to_string();
        let mode = options
            .permission_mode
            .as_deref()
            .map(|name| {
                PermissionMode::from_name(name).ok_or_else(|| {
                    GrokError::Agent(format!("Grok has no permission mode named {name:?}"))
                })
            })
            .transpose()?
            .unwrap_or(PermissionMode::Ask);

        let bridge = self.inner.transport.bridge().await?;
        self.inner.bindings.create(&id, &id, cwd).await?;
        if role == ConversationRole::Bot
            && let Some(mcp) = self
                .inner
                .mcp
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
        {
            mcp.bindings.bots.register(&id);
        }

        let (mcp_servers, offered) = self.mcp_servers_for(&id).await;
        let rules = if role == ConversationRole::Bot {
            bot_instructions(true)
        } else {
            format!("{CAFFOLD_SESSION_INSTRUCTIONS}\n\n{CAFFOLD_FIRST_TURN_NAMING_INSTRUCTIONS}")
        };
        let created = self
            .inner
            .transport
            .call(
                "session/new",
                protocol::session_new_params(NewSession {
                    session_id: &id,
                    cwd,
                    mcp_servers,
                    rules: Some(&rules),
                    mode,
                }),
            )
            .await;
        let created: SessionNewResult = match created.and_then(|value| {
            serde_json::from_value(value)
                .map_err(|error| GrokError::Protocol(format!("session/new: {error}")))
        }) {
            Ok(created) => {
                self.settle_mcp_binding(offered, &id, true).await;
                created
            }
            Err(error) => {
                self.settle_mcp_binding(offered, &id, false).await;
                self.forget_role(&id);
                let _ = self.inner.bindings.remove(&id).await;
                return Err(error);
            }
        };

        if created.session_id != id {
            let stray = created.session_id.clone();
            let _ = self
                .inner
                .transport
                .call("session/close", protocol::session_params(&stray))
                .await;
            let _ = self
                .inner
                .transport
                .call("_x.ai/session/delete", protocol::session_params(&stray))
                .await;
            self.forget_role(&id);
            let _ = self.inner.bindings.remove(&id).await;
            return Err(GrokError::Protocol(format!(
                "Grok created session {stray} when Caffold asked for {id}"
            )));
        }

        let session = Arc::new(Session {
            thread_id: id.clone(),
            native: AsyncMutex::new(NativeSession {
                session_id: id.clone(),
                cwd: cwd.to_string(),
            }),
            state: AsyncMutex::new(SessionState::new(Some(mode), None, None)),
        });
        {
            let mut state = session.state.lock().await;
            state.loaded_on = bridge.generation;
            state.commands = commands::offered(&bridge.hello().meta.available_commands);
            apply_catalog_facts(
                &mut state,
                created.models.as_ref(),
                &created.config_options,
                &GrokTurnOptions::default(),
            );
        }
        self.remember(session.clone()).await;

        if let Err(error) = self.apply_config(&session, options).await {
            let _ = self
                .inner
                .transport
                .call("session/close", protocol::session_params(&id))
                .await;
            let _ = self
                .inner
                .transport
                .call("_x.ai/session/delete", protocol::session_params(&id))
                .await;
            self.forget_role(&id);
            let _ = self.inner.bindings.remove(&id).await;
            self.forget(&id).await;
            return Err(error);
        }
        Ok(self.conversation_of(&session).await)
    }

    /// Open a conversation Caffold already knows the identifier of, loading
    /// it on the bridge in hand if it is not loaded there yet.
    pub(crate) async fn open_conversation(
        &self,
        thread_id: &str,
    ) -> Result<Conversation, GrokError> {
        let session = self.ensure_loaded(thread_id).await?;
        Ok(self.conversation_of(&session).await)
    }

    /// A conversation as it stands, if it is being watched on the bridge in
    /// hand. Nothing is loaded to find out.
    pub(crate) async fn watched_conversation(&self, thread_id: &str) -> Option<Conversation> {
        let session = self.session(thread_id).await?;
        let generation = self.inner.transport.generation().await?;
        if session.state.lock().await.loaded_on != generation {
            return None;
        }
        Some(self.conversation_of(&session).await)
    }

    /// What the session's settings are, in the keys the driver reads back.
    pub(crate) async fn settings_of(&self, thread_id: &str) -> BTreeMap<String, Value> {
        let Some(session) = self.session(thread_id).await else {
            return BTreeMap::new();
        };
        let state = session.state.lock().await;
        let mut settings = BTreeMap::new();
        if let Some(model) = &state.model {
            settings.insert("model".to_string(), json!(model));
        }
        if let Some(effort) = &state.effort {
            settings.insert("reasoningEffort".to_string(), json!(effort));
        }
        if let Some(mode) = state.mode {
            settings.insert("permissionMode".to_string(), json!(mode.name()));
        }
        settings
    }

    /// The commands the session offers now, for the Composer's menu.
    pub(crate) async fn commands_of(&self, thread_id: &str) -> Vec<AgentCommand> {
        let Some(session) = self.session(thread_id).await else {
            return Vec::new();
        };
        session.state.lock().await.commands.clone()
    }

    /// Put a conversation away: the leader closes the session and keeps its
    /// files. The binding stays, because restoring is opening again.
    pub(crate) async fn close_conversation(&self, thread_id: &str) -> Result<(), GrokError> {
        self.close_with_confirmation(thread_id, false).await
    }

    pub(crate) async fn close_for_handoff(&self, thread_id: &str) -> Result<(), GrokError> {
        self.close_with_confirmation(thread_id, true).await
    }

    async fn close_with_confirmation(
        &self,
        thread_id: &str,
        required: bool,
    ) -> Result<(), GrokError> {
        let native = self.native_of(thread_id).await?;
        let closed: CloseResult = serde_json::from_value(
            self.inner
                .transport
                .call(
                    "session/close",
                    protocol::session_params(&native.session_id),
                )
                .await?,
        )
        .unwrap_or_default();
        if required && !closed.closed() {
            return Err(GrokError::Protocol("Grok did not confirm that the source session stopped; its worktree was not transferred.".into()));
        }

        if let Some(session) = self.session(thread_id).await {
            let mut state = session.state.lock().await;
            state.closed = true;
            state.loaded_on = 0;
            state.working = false;
        }
        self.forget_mcp_binding(thread_id).await;
        if !closed.closed() {
            self.publish(GrokRuntimeEvent::Diagnostic {
                message: format!(
                    "Grok did not report session {} as closed",
                    native.session_id
                ),
            });
        }
        Ok(())
    }

    /// Whether Grok still keeps the session's record. The leader is not
    /// asked: it describes a session it has no record of as an empty one,
    /// and only loading would tell the difference.
    pub(crate) async fn conversation_exists(&self, thread_id: &str) -> bool {
        let Ok(native) = self.native_of(thread_id).await else {
            return false;
        };
        let directory = self.session_directory(&native);
        tokio::task::spawn_blocking(move || directory.is_dir())
            .await
            .unwrap_or(false)
    }

    /// Where Grok keeps the session's record.
    fn session_directory(&self, native: &NativeSession) -> PathBuf {
        self.inner
            .records
            .join(session_directory_name(&native.cwd))
            .join(&native.session_id)
    }

    /// Remove every session this Task created, then the binding.
    pub(crate) async fn erase(&self, thread_id: &str) -> Result<(), GrokError> {
        self.erase_sessions(thread_id).await?;
        self.forget_erased_binding(thread_id).await
    }

    /// Keep the native session references until Caffold commits deletion of
    /// the broken Task. Failed filesystem/store cleanup can then repeat the
    /// native delete, whose explicit ConversationGone response is idempotent.
    pub(crate) async fn erase_sessions(&self, thread_id: &str) -> Result<(), GrokError> {
        let binding =
            self.inner.bindings.read(thread_id).await?.ok_or_else(|| {
                GrokError::Binding(format!("Task {thread_id} has no Grok binding"))
            })?;
        let mut sessions = binding
            .history
            .iter()
            .map(|closed| closed.session_id.clone())
            .collect::<Vec<_>>();
        sessions.push(binding.current.session_id.clone());
        // A copy the switch made, or only named, is the Task's as well.
        if let Some(switch) = &binding.switch
            && !sessions.contains(&switch.new_session_id)
        {
            sessions.push(switch.new_session_id.clone());
        }

        for session_id in sessions {
            let _ = self
                .inner
                .transport
                .call("session/close", protocol::session_params(&session_id))
                .await;
            match self
                .inner
                .transport
                .call(
                    "_x.ai/session/delete",
                    protocol::session_params(&session_id),
                )
                .await
            {
                Ok(_) | Err(GrokError::ConversationGone(_)) => {}
                Err(error) => return Err(error),
            }
        }

        self.settled_switch(thread_id);
        self.forget_mcp_binding(thread_id).await;
        self.forget(thread_id).await;
        Ok(())
    }

    pub(crate) async fn forget_erased_binding(&self, thread_id: &str) -> Result<(), GrokError> {
        self.inner.bindings.remove(thread_id).await
    }

    // -----------------------------------------------------------------------
    // Turns
    // -----------------------------------------------------------------------

    /// Begin a turn, under the identity Caffold chose for it.
    ///
    /// The prompt request returns when the turn ends, so it is sent and left
    /// running; the turn is reported as begun here and ended when the leader
    /// says so or the request comes back.
    pub(crate) async fn start_turn(
        &self,
        thread_id: &str,
        cwd: &str,
        prompt: &str,
        images: &[String],
        options: &GrokTurnOptions,
    ) -> Result<Turn, GrokError> {
        let session = self.ensure_loaded(thread_id).await?;
        // A move into a worktree that is planned or under way comes first:
        // the turn runs where the Task is going, or not at all.
        if let Some(switch) = self.advance_switch(thread_id, true).await? {
            return Err(GrokError::Agent(switching::turn_refusal(&switch)));
        }

        let native = session.native.lock().await.clone();
        if !same_directory(&native.cwd, cwd) {
            return Err(GrokError::Agent(format!(
                "this conversation works in {} and cannot run a turn in {cwd}",
                native.cwd
            )));
        }
        if let Some(mode) = options.permission_mode.as_deref() {
            let wanted = PermissionMode::from_name(mode).ok_or_else(|| {
                GrokError::Agent(format!("Grok has no permission mode named {mode:?}"))
            })?;
            let mut state = session.state.lock().await;
            match state.mode {
                Some(current) if current != wanted => {
                    return Err(GrokError::Agent(
                        PERMISSION_FIXED_WHEN_CONVERSATION_STARTS.to_string(),
                    ));
                }
                Some(_) => {}
                None => state.mode = Some(wanted),
            }
        }
        self.apply_config(&session, options).await?;

        let prompt_id = Uuid::new_v4().to_string();
        let mut blocks = Vec::new();
        if !prompt.is_empty() {
            blocks.push(protocol::text_block(prompt));
        }
        for image in images {
            blocks.push(protocol::image_block(image).ok_or_else(|| {
                GrokError::Agent("an image must be a base64 data URL".to_string())
            })?);
        }
        let item = ConversationItem {
            id: format!("{prompt_id}:prompt"),
            observed_at_ms: Some(session::now_ms()),
            status: ActivityStatus::Completed,
            kind: ItemKind::UserMessage {
                text: prompt.to_string(),
                content: translate::prompt_content_of(prompt, images),
            },
        };

        let turn = {
            let mut state = session.state.lock().await;
            if let Some(running) = state.active_turn.as_deref() {
                return Err(GrokError::Agent(format!(
                    "turn {running} is still running on conversation {thread_id}"
                )));
            }
            if state.closed {
                return Err(GrokError::Agent(format!(
                    "Grok conversation {thread_id} is closed"
                )));
            }
            state.working = true;
            state.prompt_in_flight = Some(prompt_id.clone());
            state.open_turn(&prompt_id, item.clone())
        };
        let params = protocol::prompt_params(&native.session_id, &prompt_id, blocks);

        self.report(
            thread_id,
            SessionEventKind::StatusChanged {
                status: ThreadStatus::Active {
                    active_flags: Vec::new(),
                },
            },
        );
        self.report(
            thread_id,
            SessionEventKind::TurnStarted {
                turn: TurnState::from(&turn),
            },
        );
        self.report(
            thread_id,
            SessionEventKind::ItemChanged {
                turn_id: prompt_id.clone(),
                at_ms: item.observed_at_ms.unwrap_or_default(),
                item,
            },
        );

        let client = self.clone();
        let thread = thread_id.to_string();
        tokio::spawn(async move {
            if let Err(error) = client
                .inner
                .transport
                .send_prompt(thread.clone(), prompt_id.clone(), params)
                .await
            {
                client
                    .prompt_returned(&thread, &prompt_id, None, Err(error))
                    .await;
            }
        });
        Ok(turn)
    }

    /// Add to the running turn. The leader reads it at its next safe point.
    pub(crate) async fn steer_turn(
        &self,
        thread_id: &str,
        turn_id: &str,
        prompt: &str,
        images: &[String],
    ) -> Result<ConversationItem, GrokError> {
        let session = self.require_session(thread_id).await?;
        let native = session.native.lock().await.clone();
        {
            let state = session.state.lock().await;
            if state.active_turn.as_deref() != Some(turn_id) {
                return Err(GrokError::TurnGone(format!(
                    "turn {turn_id} is not running on conversation {thread_id}"
                )));
            }
        }

        let interjection_id = Uuid::new_v4().to_string();
        let mut blocks = vec![protocol::text_block(prompt)];
        for image in images {
            blocks.push(protocol::image_block(image).ok_or_else(|| {
                GrokError::Agent("an image must be a base64 data URL".to_string())
            })?);
        }
        self.inner
            .transport
            .call(
                "_x.ai/interject",
                protocol::interject_params(&native.session_id, &interjection_id, prompt, blocks),
            )
            .await?;

        let item = ConversationItem {
            id: interjection_id,
            observed_at_ms: Some(session::now_ms()),
            status: ActivityStatus::Completed,
            kind: ItemKind::UserMessage {
                text: prompt.to_string(),
                content: translate::prompt_content_of(prompt, images),
            },
        };
        session.state.lock().await.place(item.clone());
        self.report(
            thread_id,
            SessionEventKind::ItemChanged {
                turn_id: turn_id.to_string(),
                at_ms: item.observed_at_ms.unwrap_or_default(),
                item: item.clone(),
            },
        );
        Ok(item)
    }

    /// Stop the running turn where it stands.
    pub(crate) async fn interrupt_turn(
        &self,
        thread_id: &str,
        turn_id: &str,
    ) -> Result<(), GrokError> {
        let session = self.require_session(thread_id).await?;
        let native = session.native.lock().await.clone();
        if session.state.lock().await.active_turn.as_deref() != Some(turn_id) {
            return Err(GrokError::TurnGone(format!(
                "turn {turn_id} is not running on conversation {thread_id}"
            )));
        }
        self.inner
            .transport
            .notify(
                "session/cancel",
                protocol::cancel_params(&native.session_id),
            )
            .await
    }

    /// A conversation's turns, newest first, from the leader's log.
    pub(crate) async fn read_turns(
        &self,
        thread_id: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<TurnPage, GrokError> {
        self.read_turns_with_live(thread_id, cursor, limit, true)
            .await
    }

    pub(crate) async fn read_recorded_history(
        &self,
        thread_id: &str,
        cursor: Option<&str>,
    ) -> Result<RecordedPage, GrokError> {
        let native = self.native_of(thread_id).await?;
        self.require_recorded_session(&native).await?;
        let page = self
            .read_turns_with_live(thread_id, cursor, 1, false)
            .await?;
        let after = self.native_of(thread_id).await?;
        if native != after {
            return Err(GrokError::Binding(
                "The history source changed while it was read.".into(),
            ));
        }
        self.require_recorded_session(&native).await?;
        Ok(RecordedPage {
            identity: format!("grok:{}:{}", native.session_id, native.cwd),
            page,
            warnings: Vec::new(),
        })
    }

    /// Updates alone cannot distinguish a missing session from an empty one.
    /// Keep filesystem failures explicit without loading the native session.
    async fn require_recorded_session(&self, native: &NativeSession) -> Result<(), GrokError> {
        let directory = self.session_directory(native);
        tokio::task::spawn_blocking(move || {
            let inspect = || -> io::Result<()> {
                if !fs::symlink_metadata(&directory)?.file_type().is_dir() {
                    return Err(io::Error::other(
                        "The recorded session is not an ordinary directory.",
                    ));
                }
                // Opening the directory also checks access; metadata alone
                // does not establish that its records can be inspected.
                fs::read_dir(&directory)?;
                Ok(())
            };
            inspect().map_err(|error| {
                if error.kind() == ErrorKind::NotFound {
                    GrokError::ConversationGone(directory.display().to_string())
                } else {
                    GrokError::Unreachable(format!(
                        "Cannot inspect recorded session {}: {error}",
                        directory.display()
                    ))
                }
            })
        })
        .await
        .map_err(|error| GrokError::Unreachable(error.to_string()))?
    }

    async fn read_turns_with_live(
        &self,
        thread_id: &str,
        cursor: Option<&str>,
        limit: usize,
        include_live: bool,
    ) -> Result<TurnPage, GrokError> {
        let native = self.native_of(thread_id).await?;
        let limit = limit.max(1);
        let (mut result, mut window_start) = match cursor {
            None => {
                let result: UpdatesResult = self
                    .updates(&native, UpdatesWindow::LastTurns(limit))
                    .await?;
                let window_start = result.total_count.saturating_sub(result.updates.len());
                (result, window_start)
            }
            Some(cursor) => {
                let cursor = Cursor::read(cursor).ok_or_else(|| {
                    GrokError::Agent(format!("{cursor:?} is not a Grok history cursor"))
                })?;
                let probe: UpdatesResult = self
                    .updates(
                        &native,
                        UpdatesWindow::Range {
                            offset: cursor.oldest_start,
                            limit: 1,
                        },
                    )
                    .await?;
                let Some((start, len)) =
                    history::older_window(&probe.prompt_starts, cursor.oldest_start, limit)
                else {
                    return Ok(TurnPage::default());
                };
                let result: UpdatesResult = self
                    .updates(
                        &native,
                        UpdatesWindow::Range {
                            offset: start,
                            limit: len,
                        },
                    )
                    .await?;
                (result, start)
            }
        };

        // Native prompt starts include interjections. Both latest and older
        // windows must reach the real turn start before they can be projected.
        while window_start > 0 && !begins_a_turn(&result) {
            let (start, len) = history::older_window(&result.prompt_starts, window_start, 1)
                .ok_or_else(|| {
                    GrokError::Protocol("Cannot locate the recorded turn's start.".into())
                })?;
            let earlier: UpdatesResult = self
                .updates(
                    &native,
                    UpdatesWindow::Range {
                        offset: start,
                        limit: len,
                    },
                )
                .await?;
            if earlier.updates.len() != len {
                return Err(GrokError::Protocol(
                    "The recorded turn's earlier updates are incomplete.".into(),
                ));
            }
            let mut updates = earlier.updates;
            updates.append(&mut result.updates);
            result.updates = updates;
            window_start = start;
        }

        if !include_live {
            return Ok(history::turns_page(&result, window_start, None));
        }
        let live_turn = match self.session(thread_id).await {
            Some(session) => session.state.lock().await.active_turn.clone(),
            None => None,
        };
        let mut page = history::turns_page(&result, window_start, live_turn.as_deref());
        if let Some(session) = self.session(thread_id).await {
            let state = session.state.lock().await;
            for turn in &state.turns {
                if let Some(known) = page.turns.iter_mut().find(|known| known.id == turn.id) {
                    *known = turn.clone();
                }
            }
        }
        Ok(page)
    }

    // -----------------------------------------------------------------------
    // Approvals
    // -----------------------------------------------------------------------

    /// Answer a question the agent is blocked on.
    pub(crate) async fn resolve_approval(
        &self,
        thread_id: &str,
        approval_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), GrokError> {
        let session = self.require_session(thread_id).await?;
        let (pending, option_id) = {
            let mut state = session.state.lock().await;
            let pending = state
                .pending_approvals
                .get(approval_id)
                .ok_or_else(|| GrokError::NoSuchApproval(approval_id.to_string()))?;
            let kind = translate::option_kind_for(decision).ok_or_else(|| {
                GrokError::Protocol("approval decision is not supported by Grok".to_string())
            })?;
            let option_id = pending
                .options
                .iter()
                .find(|option| option.kind == kind)
                .map(|option| option.option_id.clone())
                .ok_or_else(|| {
                    GrokError::Protocol(format!("Grok did not offer {kind} for this request"))
                })?;
            let pending = state
                .pending_approvals
                .remove(approval_id)
                .expect("checked pending approval");
            if decision == ApprovalDecision::Deny {
                state.declined.insert(approval_id.to_string());
            }
            (pending, option_id)
        };

        self.inner
            .transport
            .respond(
                pending.generation,
                &pending.request_id,
                protocol::permission_selected(&option_id),
            )
            .await?;
        self.report_activity(thread_id, &session).await;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Inside
    // -----------------------------------------------------------------------

    async fn session(&self, thread_id: &str) -> Option<Arc<Session>> {
        self.inner.sessions.lock().await.get(thread_id).cloned()
    }

    async fn require_session(&self, thread_id: &str) -> Result<Arc<Session>, GrokError> {
        self.session(thread_id)
            .await
            .ok_or_else(|| GrokError::NotWatching(thread_id.to_string()))
    }

    async fn session_by_native(&self, session_id: &str) -> Option<Arc<Session>> {
        let thread_id = self.inner.natives.lock().await.get(session_id).cloned()?;
        self.session(&thread_id).await
    }

    async fn remember(&self, session: Arc<Session>) {
        let native = session.native.lock().await.session_id.clone();
        self.inner
            .natives
            .lock()
            .await
            .insert(native, session.thread_id.clone());
        self.inner
            .sessions
            .lock()
            .await
            .insert(session.thread_id.clone(), session);
    }

    async fn forget(&self, thread_id: &str) {
        let removed = self.inner.sessions.lock().await.remove(thread_id);
        if let Some(session) = removed {
            let native = session.native.lock().await.session_id.clone();
            self.inner.natives.lock().await.remove(&native);
        }
    }

    /// Where the Task runs, from the watched session or else the binding.
    async fn native_of(&self, thread_id: &str) -> Result<NativeSession, GrokError> {
        if let Some(session) = self.session(thread_id).await {
            return Ok(session.native.lock().await.clone());
        }
        let binding =
            self.inner.bindings.read(thread_id).await?.ok_or_else(|| {
                GrokError::Binding(format!("Task {thread_id} has no Grok binding"))
            })?;
        Ok(binding.current)
    }

    /// The session, loaded on the bridge in hand.
    async fn ensure_loaded(&self, thread_id: &str) -> Result<Arc<Session>, GrokError> {
        let bridge = self.inner.transport.bridge().await?;
        let session = match self.session(thread_id).await {
            Some(session) => session,
            None => {
                let binding = self.inner.bindings.read(thread_id).await?.ok_or_else(|| {
                    GrokError::Binding(format!("Task {thread_id} has no Grok binding"))
                })?;
                if binding.switch.is_some() {
                    self.note_switching(thread_id);
                }
                let session = Arc::new(Session {
                    thread_id: thread_id.to_string(),
                    native: AsyncMutex::new(binding.current),
                    state: AsyncMutex::new(SessionState::new(None, None, None)),
                });
                self.remember(session.clone()).await;
                session
            }
        };

        {
            let mut state = session.state.lock().await;
            if let Some(saved) = &self.saved_permission
                && saved.thread_id == thread_id
            {
                state.load_permission_mode.get_or_insert(saved.mode);
            }
            if state.loaded_on == bridge.generation {
                return Ok(session.clone());
            }
        }

        // A worktree switch that got past the fork loads the copy, not the
        // source; one that has not waits until the source is loaded and seen
        // idle. Either way the switch is not what opening is for, so its
        // trouble is reported rather than returned.
        self.resume_switch(thread_id).await;
        if session.state.lock().await.loaded_on == bridge.generation {
            return Ok(session);
        }

        let native = session.native.lock().await.clone();
        // Claimed for this bridge before the load is asked for, so that what
        // the leader streams while loading — a turn another client left
        // running — is routed rather than dropped. A failed load takes the
        // claim back.
        let mode = {
            let mut state = session.state.lock().await;
            state.loaded_on = bridge.generation;
            // A session lists its own commands only when they change, so a
            // load starts it on the connection's list again.
            state.commands = commands::offered(&bridge.hello().meta.available_commands);
            state.load_permission_mode
        };
        let loaded = self.load_and_check(&bridge, thread_id, &native, mode).await;
        let (loaded, info) = match loaded {
            Ok(answered) => answered,
            Err(error) => {
                session.state.lock().await.loaded_on = 0;
                return Err(error);
            }
        };

        self.absorb_loaded(&session, loaded, info).await;
        self.reconcile_turn(thread_id, &session, &native).await;
        self.resume_switch(thread_id).await;
        Ok(session)
    }

    /// After a gap in observation, the record says whether the turn this
    /// process knew as running still runs. Its end is taken from the record
    /// when the record has it. A turn the record no longer shows as its
    /// newest is over as well, though how it ended is not written where this
    /// reader looked, and that is what its note says.
    async fn reconcile_turn(
        &self,
        thread_id: &str,
        session: &Arc<Session>,
        native: &NativeSession,
    ) {
        let Some(active) = session.state.lock().await.active_turn.clone() else {
            return;
        };
        let result = match self.updates(native, UpdatesWindow::LastTurns(3)).await {
            Ok(result) => result,
            Err(error) => {
                self.publish(GrokRuntimeEvent::Diagnostic {
                    message: format!(
                        "the record of Grok conversation {thread_id} could not be read after reconnecting: {error}"
                    ),
                });
                return;
            }
        };

        let window_start = result.total_count.saturating_sub(result.updates.len());
        let page = history::turns_page(&result, window_start, Some(&active));
        let (status, failure) = match page.turns.iter().find(|turn| turn.id == active) {
            Some(turn) if turn.status == TurnStatus::InProgress => return,
            Some(turn) => (turn.status, None),
            None => (
                TurnStatus::Failed,
                Some(
                    "Caffold lost sight of this turn while disconnected; how it ended is not in the record it read."
                        .to_string(),
                ),
            ),
        };

        let ended = session
            .state
            .lock()
            .await
            .end_turn(&active, status, failure, false);
        if let Some((turn, changed)) = ended {
            self.report_turn_ended(thread_id, turn, changed);
        }
    }

    /// Take in what a load and the session's own account said.
    async fn absorb_loaded(
        &self,
        session: &Arc<Session>,
        loaded: SessionLoadResult,
        info: SessionInfoResult,
    ) {
        let ask = {
            let mut state = session.state.lock().await;
            state.closed = false;
            if let Some(mode) = state.load_permission_mode {
                state.mode = Some(mode);
            }
            apply_catalog_facts(
                &mut state,
                loaded.models.as_ref(),
                &loaded.config_options,
                &GrokTurnOptions::default(),
            );
            if let Some(model) = info.result.model {
                state.model = Some(model);
            }
            if let Some(context) = &info.result.context {
                state.context_window = context.total.or(state.context_window);
                state.session_tokens = context.used;
            }
            state.next_context_ask()
        };
        self.report_context(session, ask, info.result.context).await;
    }

    /// Ask the leader how full this session's context is, and report the
    /// answer when it comes.
    ///
    /// Asked off the router, so that every other session's updates are not
    /// held up behind the leader's answer. A leader that cannot answer leaves
    /// the last report standing.
    async fn ask_how_full_the_context_is(&self, session: &Arc<Session>) {
        let ask = session.state.lock().await.next_context_ask();
        let client = self.clone();
        let session = session.clone();
        tokio::spawn(async move {
            let native = session.native.lock().await.session_id.clone();
            let Ok(answer) = client
                .inner
                .transport
                .call("_x.ai/session/info", protocol::session_params(&native))
                .await
            else {
                return;
            };
            let Ok(info) = serde_json::from_value::<SessionInfoResult>(answer) else {
                return;
            };
            client
                .report_context(&session, ask, info.result.context)
                .await;
        });
    }

    /// Report what the leader said the context holds, unless a later ask has
    /// already been reported. The window is the leader's when it names one,
    /// and otherwise the one its model list gave for the session's model.
    async fn report_context(&self, session: &Session, ask: u64, context: Option<SessionContext>) {
        let mut state = session.state.lock().await;
        let Some(used_tokens) = context.as_ref().and_then(|context| context.used) else {
            return;
        };
        let Some(window_tokens) = context
            .and_then(|context| context.total)
            .or(state.context_window)
        else {
            return;
        };
        if ask < state.context_reported {
            return;
        }
        state.context_reported = ask;
        self.report(
            &session.thread_id,
            SessionEventKind::ContextReported {
                context: ContextUsage {
                    used_tokens,
                    window_tokens,
                },
            },
        );
    }

    /// Load the session on this bridge and check it runs where the binding
    /// says. The load replays history as notifications; the check reads the
    /// leader's own account of the session afterwards.
    async fn load_and_check(
        &self,
        bridge: &Bridge,
        thread_id: &str,
        native: &NativeSession,
        mode: Option<PermissionMode>,
    ) -> Result<(SessionLoadResult, SessionInfoResult), GrokError> {
        let (mcp_servers, offered) = self.mcp_servers_for(thread_id).await;
        let loaded = bridge
            .call(
                "session/load",
                protocol::session_load_params(&native.session_id, &native.cwd, mcp_servers, mode),
                Some(LOAD_TIMEOUT),
            )
            .await;
        self.settle_mcp_binding(offered, thread_id, loaded.is_ok())
            .await;
        let loaded: SessionLoadResult = serde_json::from_value(loaded?).unwrap_or_default();

        let info: SessionInfoResult = serde_json::from_value(
            bridge
                .call(
                    "_x.ai/session/info",
                    protocol::session_params(&native.session_id),
                    Some(ANSWER_TIMEOUT),
                )
                .await?,
        )
        .map_err(|error| GrokError::Protocol(format!("session/info: {error}")))?;
        if let Some(cwd) = info.result.cwd.as_deref()
            && !same_directory(cwd, &native.cwd)
        {
            return Err(GrokError::Binding(format!(
                "Grok runs session {} in {cwd}, not in {} as the Task's binding says",
                native.session_id, native.cwd
            )));
        }
        Ok((loaded, info))
    }

    /// The MCP servers a session is started or loaded with: Caffold's own,
    /// bound to this Task, when the server exists.
    async fn mcp_servers_for(&self, thread_id: &str) -> (Vec<Value>, Option<OfferedMcpBinding>) {
        let carrier = {
            let mcp = self.inner.mcp.lock().unwrap_or_else(|p| p.into_inner());
            mcp.as_ref()
                .map(|carrier| (carrier.bindings.clone(), carrier.endpoint.clone()))
        };
        let Some((bindings, endpoint)) = carrier else {
            return (Vec::new(), None);
        };
        let token = bindings.bind(thread_id);
        let server = protocol::http_mcp_server(
            CAFFOLD_MCP_SERVER_NAME,
            &endpoint,
            &[(CAFFOLD_MCP_BINDING_HEADER, token.as_str())],
        );
        (vec![server], Some(OfferedMcpBinding { token }))
    }

    async fn settle_mcp_binding(
        &self,
        offered: Option<OfferedMcpBinding>,
        thread_id: &str,
        succeeded: bool,
    ) {
        let Some(offered) = offered else {
            return;
        };
        let bindings = {
            let mcp = self.inner.mcp.lock().unwrap_or_else(|p| p.into_inner());
            mcp.as_ref().map(|carrier| carrier.bindings.clone())
        };
        let Some(bindings) = bindings else {
            return;
        };
        if !succeeded {
            bindings.release(&offered.token);
            return;
        }
        let previous = self
            .inner
            .mcp_tokens
            .lock()
            .await
            .insert(thread_id.to_string(), offered.token);
        if let Some(previous) = previous {
            bindings.release(&previous);
        }
    }

    /// Let go of the binding a session was open under.
    async fn forget_mcp_binding(&self, thread_id: &str) {
        let token = self.inner.mcp_tokens.lock().await.remove(thread_id);
        let bindings = {
            let mcp = self.inner.mcp.lock().unwrap_or_else(|p| p.into_inner());
            mcp.as_ref().map(|carrier| carrier.bindings.clone())
        };
        if let (Some(token), Some(bindings)) = (token, bindings) {
            bindings.release(&token);
        }
    }

    /// Where the Task works now, from its binding.
    pub(crate) async fn working_directory(&self, thread_id: &str) -> Result<String, GrokError> {
        Ok(self.native_of(thread_id).await?.cwd)
    }

    /// Retitle the leader's own session, so its surfaces show the name
    /// Caffold keeps.
    pub(crate) async fn rename_conversation(
        &self,
        thread_id: &str,
        title: &str,
    ) -> Result<(), GrokError> {
        let native = self.native_of(thread_id).await?;
        self.inner
            .transport
            .call(
                "_x.ai/session/rename",
                protocol::rename_params(&native.session_id, title),
            )
            .await
            .map(|_| ())
    }

    pub(super) async fn update_settings(
        &self,
        task: &str,
        setting: &Setting,
    ) -> Result<(), GrokError> {
        let session = self.require_session(task).await?;
        let native = session.native.lock().await.clone();
        let generation = {
            let state = session.state.lock().await;
            if state.loaded_on == 0
                || state.closed
                || state.working
                || state.active_turn.is_some()
                || state.prompt_in_flight.is_some()
                || !state.pending_approvals.is_empty()
            {
                return Err(GrokError::Agent(
                    "Grok needs an idle, open conversation.".into(),
                ));
            }
            state.loaded_on
        };

        let (model, effort) = match setting {
            Setting::Model { model, effort, .. } => (Some(model), effort.as_ref()),
            Setting::Effort(effort) => (None, Some(effort)),
            Setting::Permission(_) | Setting::Speed(_) => {
                return Err(GrokError::Agent("Grok cannot change this setting.".into()));
            }
        };

        for (id, value) in [(CONFIG_MODEL, model), (CONFIG_REASONING_EFFORT, effort)] {
            let Some(value) = value else { continue };
            let options = self
                .set_and_confirm(&native.session_id, generation, id, value)
                .await?;

            let mut state = session.state.lock().await;
            apply_catalog_facts(&mut state, None, &options, &GrokTurnOptions::default());
        }

        Ok(())
    }

    async fn set_and_confirm(
        &self,
        session_id: &str,
        generation: u64,
        id: &str,
        value: &str,
    ) -> Result<Vec<ConfigOption>, GrokError> {
        // Some leaders publish the options separately from the RPC reply.
        let mut events = self.inner.transport.subscribe();
        let params = protocol::set_config_option_params(session_id, id, value);
        let reply = self
            .inner
            .transport
            .call("session/set_config_option", params)
            .await?;
        let mut applied: SetConfigOptionResult =
            from_value(reply).map_err(|e| GrokError::Protocol(e.to_string()))?;

        if !applied.config_options.iter().any(|option| option.id == id) {
            let notification = async {
                while let Ok(event) = events.recv().await {
                    let Incoming::Notification {
                        generation: seen,
                        method,
                        params,
                    } = event
                    else {
                        continue;
                    };

                    if seen == generation
                        && method == protocol::SESSION_UPDATE
                        && params["sessionId"] == session_id
                        && params["update"]["sessionUpdate"] == "config_option_update"
                        && params["_meta"]["isReplay"] != true
                    {
                        return from_value(params["update"].clone()).ok();
                    }
                }
                None
            };

            applied = timeout(Duration::from_secs(10), notification)
                .await
                .ok()
                .flatten()
                .ok_or_else(|| GrokError::Protocol("Grok did not report its settings.".into()))?;
        }

        let confirmed = applied
            .config_options
            .iter()
            .any(|option| option.id == id && option.current_value.as_deref() == Some(value));
        if !confirmed {
            return Err(GrokError::Protocol(
                "Grok did not confirm the selected setting.".into(),
            ));
        }

        Ok(applied.config_options)
    }

    /// Bring the session to the model and depth chosen, where they differ.
    async fn apply_config(
        &self,
        session: &Arc<Session>,
        options: &GrokTurnOptions,
    ) -> Result<(), GrokError> {
        let native = session.native.lock().await.clone();
        let (model, effort) = {
            let state = session.state.lock().await;
            (
                options
                    .model
                    .clone()
                    .filter(|wanted| state.model.as_ref() != Some(wanted)),
                options
                    .effort
                    .clone()
                    .filter(|wanted| state.effort.as_ref() != Some(wanted)),
            )
        };

        for (config_id, value) in [(CONFIG_MODEL, model), (CONFIG_REASONING_EFFORT, effort)] {
            let Some(value) = value else { continue };
            let applied: SetConfigOptionResult = serde_json::from_value(
                self.inner
                    .transport
                    .call(
                        "session/set_config_option",
                        protocol::set_config_option_params(&native.session_id, config_id, &value),
                    )
                    .await?,
            )
            .unwrap_or_default();
            let mut state = session.state.lock().await;
            apply_catalog_facts(
                &mut state,
                None,
                &applied.config_options,
                &GrokTurnOptions::default(),
            );
            match config_id {
                CONFIG_MODEL => state.model = Some(value),
                _ => state.effort = Some(value),
            }
        }
        Ok(())
    }

    async fn updates(
        &self,
        native: &NativeSession,
        window: UpdatesWindow,
    ) -> Result<UpdatesResult, GrokError> {
        serde_json::from_value(
            self.inner
                .transport
                .call(
                    "_x.ai/session/updates",
                    protocol::updates_params(&native.session_id, &native.cwd, window),
                )
                .await?,
        )
        .map_err(|error| GrokError::Protocol(format!("session/updates: {error}")))
    }

    /// The prompt request came back: the turn is over as far as the leader
    /// is concerned, whether or not it said so on the stream first.
    async fn prompt_returned(
        &self,
        thread_id: &str,
        prompt_id: &str,
        generation: Option<u64>,
        result: Result<Value, GrokError>,
    ) {
        let Some(session) = self.session(thread_id).await else {
            return;
        };
        let mut state = session.state.lock().await;
        if state.prompt_in_flight.as_deref() == Some(prompt_id) {
            state.prompt_in_flight = None;
        }

        let (status, failure, observed_end_turn) = match result {
            Ok(value) => {
                let returned: PromptResult =
                    serde_json::from_value(value).unwrap_or(PromptResult { stop_reason: None });
                let stop_reason = returned.stop_reason.as_deref();
                (
                    translate::turn_status(stop_reason),
                    stop_reason.and_then(translate::failure_text),
                    stop_reason == Some("end_turn") && generation == Some(state.loaded_on),
                )
            }
            // The bridge went away under the request. The leader may well be
            // finishing the turn without an audience; that is an observation
            // gap, not a failure, and the session has already been reported
            // as one to open again.
            Err(GrokError::Unreachable(_)) => return,
            Err(error) => (TurnStatus::Failed, Some(error.to_string()), false),
        };

        let ended = state.end_turn(prompt_id, status, failure, observed_end_turn);
        drop(state);
        if let Some((turn, changed)) = ended {
            self.report_turn_ended(thread_id, turn, changed);
        }
        // The answer to the prompt is the leader's last word on the turn; a
        // move waiting for it can go now.
        self.trigger_switch(thread_id);
    }

    fn report_turn_ended(&self, thread_id: &str, turn: Turn, changed: Vec<ConversationItem>) {
        let at_ms = turn.completed_at_ms.unwrap_or_else(session::now_ms);
        for item in changed {
            self.report(
                thread_id,
                SessionEventKind::ItemChanged {
                    turn_id: turn.id.clone(),
                    item,
                    at_ms,
                },
            );
        }
        self.report(
            thread_id,
            SessionEventKind::TurnEnded {
                turn: TurnState::from(&turn),
            },
        );
        self.trigger_switch(thread_id);
    }

    async fn report_activity(&self, thread_id: &str, session: &Arc<Session>) {
        let status = {
            let state = session.state.lock().await;
            translate::thread_status(state.working, state.waiting_on_approval())
        };
        self.report(thread_id, SessionEventKind::ActivityChanged { status });
    }

    async fn conversation_of(&self, session: &Arc<Session>) -> Conversation {
        let cwd = session.native.lock().await.cwd.clone();
        let state = session.state.lock().await;
        Conversation {
            id: session.thread_id.clone(),
            title: state.title.clone(),
            preview: state
                .turns
                .last()
                .and_then(|turn| turn.items.first())
                .map(|item| match &item.kind {
                    ItemKind::UserMessage { text, .. }
                    | ItemKind::AssistantMessage { text, .. } => text.chars().take(120).collect(),
                    _ => String::new(),
                })
                .unwrap_or_default(),
            status: translate::thread_status(state.working, state.waiting_on_approval()),
            // Grok's leader reports no work of its own running outside a turn.
            background_work: BackgroundWork::None,
            cwd,
            transcript_path: None,
            created_at_ms: state.opened_at_ms,
            updated_at_ms: state.moved_at_ms,
            recency_at_ms: Some(state.moved_at_ms),
            turns: state.turns.clone(),
        }
    }

    fn publish(&self, event: GrokRuntimeEvent) {
        let _ = self.inner.events.send(event);
    }

    fn report(&self, thread_id: &str, kind: SessionEventKind) {
        self.publish(GrokRuntimeEvent::Session(Box::new(SessionEvent {
            thread_id: thread_id.to_string(),
            kind,
        })));
    }

    fn transport(&self) -> &Transport {
        &self.inner.transport
    }
}

/// Whether the leader's window begins where a turn begins.
fn begins_a_turn(result: &UpdatesResult) -> bool {
    match result.updates.first() {
        Some(first) => matches!(
            Update::read(&first.params.update),
            Update::UserMessage(_, meta) if !meta.interjection
        ),
        None => true,
    }
}

/// Take what a catalog or option list says about the session.
fn apply_catalog_facts(
    state: &mut SessionState,
    models: Option<&ModelState>,
    config_options: &[ConfigOption],
    chosen: &GrokTurnOptions,
) {
    for option in config_options {
        match option.id.as_str() {
            CONFIG_MODEL => state.model = option.current_value.clone().or(state.model.clone()),
            CONFIG_REASONING_EFFORT => {
                state.effort = option.current_value.clone().or(state.effort.clone())
            }
            _ => {}
        }
    }

    if let Some(models) = models {
        let current = state
            .model
            .clone()
            .or_else(|| models.current_model_id.clone());
        state.context_window = models
            .available_models
            .iter()
            .find(|model| Some(&model.model_id) == current.as_ref())
            .and_then(|model| model.meta.total_context_tokens)
            .or(state.context_window);
    }

    if let Some(model) = &chosen.model {
        state.model = Some(model.clone());
    }
    if let Some(effort) = &chosen.effort {
        state.effort = Some(effort.clone());
    }
}

fn model_options(state: &ModelState) -> Vec<ModelOption> {
    state
        .available_models
        .iter()
        .map(|model| ModelOption {
            model: model.model_id.clone(),
            display_name: model.name.clone().unwrap_or_else(|| model.model_id.clone()),
            description: model.description.clone(),
            is_default: state.current_model_id.as_deref() == Some(model.model_id.as_str()),
            reasoning: ModelReasoning::known(
                model
                    .meta
                    .reasoning_efforts
                    .iter()
                    .map(|effort| effort.value.clone())
                    .collect(),
                model.meta.reasoning_effort.clone(),
            ),
            // Grok has no faster tier.
            speeds: Vec::new(),
            supports_auto_mode: true,
        })
        .collect()
}

fn same_directory(left: &str, right: &str) -> bool {
    let trim = |path: &str| path.trim_end_matches('/').to_string();
    if trim(left) == trim(right) {
        return true;
    }
    match (fs::canonicalize(left), fs::canonicalize(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

/// Where `grok` is, looking where its installer puts it when the shell's
/// path does not say.
fn executable_path() -> PathBuf {
    if let Some(paths) = env::var_os("PATH") {
        for dir in env::split_paths(&paths) {
            let candidate = dir.join("grok");
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        for candidate in [home.join(".grok/bin/grok"), home.join(".local/bin/grok")] {
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    PathBuf::from("grok")
}

/// Grok's own name for the posture a session runs under.
///
/// Caffold's reviewed mode is not one of Grok's. What it needs from Grok is the
/// posture that asks about the most, because the reviewer can only answer what
/// the agent actually asks: with neither `_meta` flag Grok asks, while
/// `autoMode` lets Grok decide for itself and ask nobody.
fn grok_permission_mode(mode: Option<&str>) -> Option<&str> {
    match mode {
        Some(REVIEWED_PERMISSION_MODE) => Some(PermissionMode::ASK),
        mode => mode,
    }
}

/// What Grok will accept for a turn, given what the person asked for.
pub(crate) async fn grok_turn_options(
    client: &GrokClient,
    options: &TurnOptions,
) -> Result<GrokTurnOptions, TurnRejected> {
    let model = bounded(options.model.as_deref(), 128).ok_or(TurnRejected::Model)?;
    let effort = bounded(options.effort.as_deref(), 32).ok_or(TurnRejected::Effort)?;
    let permission_mode = bounded(grok_permission_mode(options.permission_mode.as_deref()), 64)
        .ok_or(TurnRejected::Model)?;
    if let Some(mode) = permission_mode.as_deref()
        && PermissionMode::from_name(mode).is_none()
    {
        return Err(TurnRejected::Model);
    }
    if model.is_none() && effort.is_none() {
        return Ok(GrokTurnOptions {
            model,
            effort,
            permission_mode,
        });
    }

    let models = client.models().await?;
    let selected = match model.as_deref() {
        Some(requested) => models.iter().find(|candidate| candidate.model == requested),
        None => models
            .iter()
            .find(|candidate| candidate.is_default)
            .or_else(|| models.first()),
    };
    let Some(selected) = selected else {
        return Err(if model.is_some() {
            TurnRejected::Model
        } else {
            TurnRejected::Effort
        });
    };
    if effort.as_deref().is_some_and(|requested| {
        !selected
            .reasoning
            .efforts()
            .iter()
            .any(|offered| offered == requested)
    }) {
        return Err(TurnRejected::Effort);
    }
    Ok(GrokTurnOptions {
        model,
        effort,
        permission_mode,
    })
}

#[cfg(test)]
pub(crate) mod test_support {
    //! A scripted leader that answers the way `grok 1.0.30` did, for tests
    //! above this driver that need a Grok Task to exist.

    use std::{
        collections::HashMap,
        fs,
        path::Path,
        sync::{Arc, Mutex},
    };

    use serde_json::{Value, json};
    use tokio::sync::mpsc;

    use super::transport::mock::{MockAnswer, MockBridge, MockLeader};

    fn fixture(name: &str) -> Value {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/agent/grok/fixtures")
            .join(name);
        serde_json::from_str(&fs::read_to_string(path).expect("fixture exists"))
            .expect("fixture is JSON")
    }

    /// The leader's catalog, as recorded.
    pub(crate) fn model_state() -> Value {
        fixture("initialize-result.json")["_meta"]["modelState"].clone()
    }

    fn config_options(model: &str, effort: &str) -> Value {
        json!([
            { "id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": model,
              "options": [{ "value": "grok-4.6", "name": "Grok 4.6" }, { "value": "grok-4.5", "name": "Grok 4.5" }] },
            { "id": "reasoning_effort", "name": "Reasoning Effort", "category": "thought_level", "type": "select", "currentValue": effort,
              "options": [{ "value": "xhigh", "name": "Extra High Effort" }, { "value": "high", "name": "High Effort" }, { "value": "medium", "name": "Medium Effort" }, { "value": "low", "name": "Low Effort" }] }
        ])
    }

    /// What the scripted leader remembers about its sessions.
    #[derive(Default)]
    pub(crate) struct LeaderMemory {
        /// Session id to working directory, from `session/new` and `session/load`.
        pub(crate) cwds: HashMap<String, String>,
        /// The stored updates `_x.ai/session/updates` answers with, by session.
        pub(crate) updates: HashMap<String, Value>,
        /// Per-session config values as last set.
        pub(crate) config: HashMap<String, (String, String)>,
        pub(crate) close_outcome: Option<&'static str>,
    }

    /// A leader that answers every question a Task needs answered, and holds
    /// `session/prompt` until the test ends the turn.
    pub(crate) fn scripted_leader(
        bridges: mpsc::UnboundedReceiver<MockBridge>,
    ) -> (MockLeader, Arc<Mutex<LeaderMemory>>) {
        scripted_leader_with(bridges, |_, _| None)
    }

    /// The scripted leader, with `answer_instead` getting the first say on
    /// every request: `Some` replaces the script's answer for that request.
    pub(crate) fn scripted_leader_with(
        bridges: mpsc::UnboundedReceiver<MockBridge>,
        answer_instead: impl Fn(&str, &Value) -> Option<MockAnswer> + Send + Sync + 'static,
    ) -> (MockLeader, Arc<Mutex<LeaderMemory>>) {
        let memory = Arc::new(Mutex::new(LeaderMemory::default()));
        let remembered = memory.clone();
        let leader = MockLeader::start(bridges, move |method, params| {
            if let Some(answer) = answer_instead(method, params) {
                return answer;
            }
            let mut memory = remembered.lock().unwrap();
            let session_id = params
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            match method {
                "initialize" => MockAnswer::Result(fixture("initialize-result.json")),
                "_x.ai/models/list" => MockAnswer::Result(json!({ "result": model_state() })),
                "session/new" => {
                    let id = params["_meta"]["sessionId"]
                        .as_str()
                        .expect("Caffold names the session")
                        .to_string();
                    memory
                        .cwds
                        .insert(id.clone(), params["cwd"].as_str().unwrap_or("").to_string());
                    memory
                        .config
                        .insert(id.clone(), ("grok-4.6".to_string(), "xhigh".to_string()));
                    MockAnswer::Result(
                        json!({ "sessionId": id, "models": model_state(), "configOptions": config_options("grok-4.6", "xhigh"), "_meta": {} }),
                    )
                }
                "session/load" => {
                    if !memory.cwds.contains_key(&session_id) {
                        return MockAnswer::Error(-32603, "Path not found.");
                    }
                    memory.cwds.insert(
                        session_id.clone(),
                        params["cwd"].as_str().unwrap_or("").to_string(),
                    );
                    let (model, effort) = memory
                        .config
                        .get(&session_id)
                        .cloned()
                        .unwrap_or(("grok-4.6".to_string(), "xhigh".to_string()));
                    MockAnswer::Result(
                        json!({ "models": model_state(), "configOptions": config_options(&model, &effort), "_meta": {} }),
                    )
                }
                "session/set_config_option" => {
                    let entry = memory
                        .config
                        .entry(session_id.clone())
                        .or_insert(("grok-4.6".to_string(), "xhigh".to_string()));
                    let value = params["value"].as_str().unwrap_or("").to_string();
                    match params["configId"].as_str() {
                        Some("model") => entry.0 = value,
                        Some("reasoning_effort") => entry.1 = value,
                        _ => return MockAnswer::Error(-32602, "unknown config option"),
                    }
                    let (model, effort) = entry.clone();
                    MockAnswer::Result(json!({ "configOptions": config_options(&model, &effort) }))
                }
                "_x.ai/session/info" => match memory.cwds.get(&session_id) {
                    Some(cwd) => {
                        let (model, _) = memory
                            .config
                            .get(&session_id)
                            .cloned()
                            .unwrap_or(("grok-4.6".to_string(), "xhigh".to_string()));
                        MockAnswer::Result(
                            json!({ "result": { "sessionId": session_id, "cwd": cwd, "model": model, "context": { "used": 1500, "total": 500000 } } }),
                        )
                    }
                    None => MockAnswer::Result(json!({ "result": {} })),
                },
                // A session the leader has no record of is described as an
                // empty one, as `grok 1.0.30` does.
                "_x.ai/session/updates" => match memory.updates.get(&session_id) {
                    Some(updates) => MockAnswer::Result(updates.clone()),
                    None => MockAnswer::Result(
                        json!({ "updates": [], "totalCount": 0, "hasMore": false, "lastEventId": null, "promptStarts": [] }),
                    ),
                },
                "session/prompt" => MockAnswer::Hold,
                "_x.ai/interject" => {
                    MockAnswer::Result(json!({ "result": { "status": "queued" } }))
                }
                "session/close" => MockAnswer::Result(
                    json!({ "_meta": { "x.ai/closeOutcome": memory.close_outcome.unwrap_or("closed") } }),
                ),
                "_x.ai/session/delete" => {
                    memory.cwds.remove(&session_id);
                    MockAnswer::Result(json!({ "success": true }))
                }
                "_x.ai/session/rename" => MockAnswer::Result(json!({ "success": true })),
                "_x.ai/session/fork" => {
                    let new_id = params["newSessionId"].as_str().unwrap_or("").to_string();
                    memory.cwds.insert(
                        new_id.clone(),
                        params["newCwd"].as_str().unwrap_or("").to_string(),
                    );
                    let source_id = params["sourceSessionId"].as_str().unwrap_or("");
                    if let Some(updates) = memory.updates.get(source_id).cloned() {
                        memory.updates.insert(new_id.clone(), updates);
                    }
                    if let Some(config) = memory.config.get(source_id).cloned() {
                        memory.config.insert(new_id.clone(), config);
                    }
                    MockAnswer::Result(
                        json!({ "newSessionId": new_id, "chatMessagesCopied": 2, "updatesCopied": 4, "planStateCopied": false, "newCwd": params["newCwd"], "parentSessionId": params["sourceSessionId"] }),
                    )
                }
                _ => MockAnswer::Error(-32601, "Method not found"),
            }
        });
        (leader, memory)
    }

    /// One live update frame for a session, as the leader sends them.
    pub(crate) fn update_frame(
        session_id: &str,
        event_id: &str,
        prompt_id: &str,
        update: Value,
    ) -> Value {
        json!({ "sessionId": session_id, "update": update, "_meta": { "eventId": event_id, "agentTimestampMs": 1_789_197_957_299u64, "promptId": prompt_id } })
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, path::Path, time::Duration};

    #[test]
    fn the_reviewed_mode_runs_grok_under_the_posture_that_asks_the_most() {
        assert_eq!(
            grok_permission_mode(Some(REVIEWED_PERMISSION_MODE)),
            Some("ask")
        );
    }

    #[test]
    fn groks_own_modes_are_carried_back_unchanged() {
        for mode in ["ask", "autoMode", "yoloMode", "somethingElse"] {
            assert_eq!(grok_permission_mode(Some(mode)), Some(mode));
        }
        assert_eq!(grok_permission_mode(None), None);
    }

    use serde_json::json;
    use tokio::{sync::broadcast, time::timeout};

    use super::binding::ClosedSession;
    use super::test_support::{scripted_leader, update_frame};
    use super::*;
    use crate::agent::{
        ApprovalDecision, ThreadActiveFlag,
        http_mcp::{McpBindings, McpSessionAuthorization, McpSessionSigner},
    };

    const CWD: &str = "/Users/example/project";
    const WAIT: Duration = Duration::from_secs(5);

    async fn client() -> (GrokClient, MockLeader, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let (client, bridges) = GrokClient::mock(dir.path());
        let (leader, _memory) = scripted_leader(bridges);
        client.watch();
        (client, leader, dir)
    }

    async fn next_event(events: &mut broadcast::Receiver<GrokRuntimeEvent>) -> GrokRuntimeEvent {
        timeout(WAIT, events.recv())
            .await
            .expect("an event in time")
            .expect("the channel is open")
    }

    /// The next session event other than a context report, which lands
    /// whenever the leader answers the ask; tests about it read it with
    /// [`next_context_report`].
    async fn next_session_event(
        events: &mut broadcast::Receiver<GrokRuntimeEvent>,
    ) -> SessionEvent {
        loop {
            match next_event(events).await {
                GrokRuntimeEvent::Session(event)
                    if matches!(event.kind, SessionEventKind::ContextReported { .. }) =>
                {
                    continue;
                }
                GrokRuntimeEvent::Session(event) => return *event,
                GrokRuntimeEvent::Diagnostic { .. } => continue,
                other => panic!("expected a session event, got {other:?}"),
            }
        }
    }

    async fn next_context_report(
        events: &mut broadcast::Receiver<GrokRuntimeEvent>,
    ) -> ContextUsage {
        loop {
            if let GrokRuntimeEvent::Session(event) = next_event(events).await
                && let SessionEventKind::ContextReported { context } = event.kind
            {
                return context;
            }
        }
    }

    #[tokio::test]
    async fn loading_a_session_reports_how_full_the_leader_says_its_context_is() {
        let (client, leader, _dir) = client().await;
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        leader.wait_for("session/new").await;
        client.forget(&conversation.id).await;
        let mut events = client.subscribe();

        client.open_conversation(&conversation.id).await.unwrap();

        assert_eq!(
            next_context_report(&mut events).await,
            ContextUsage {
                used_tokens: 1_500,
                window_tokens: 500_000,
            }
        );
    }

    #[tokio::test]
    async fn an_ended_turn_asks_the_leader_again_how_full_the_context_is() {
        let (client, leader, _dir) = client().await;
        let mut events = client.subscribe();
        let id = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap()
            .id;
        let turn = client
            .start_turn(&id, CWD, "hello", &[], &GrokTurnOptions::default())
            .await
            .unwrap();
        leader.wait_for("session/prompt").await;

        leader.notify("_x.ai/session_notification", update_frame(&id, "e-1", &turn.id, json!({ "sessionUpdate": "turn_completed", "prompt_id": turn.id, "stop_reason": "end_turn" }))).await;

        assert_eq!(
            next_context_report(&mut events).await,
            ContextUsage {
                used_tokens: 1_500,
                window_tokens: 500_000,
            }
        );
    }

    #[tokio::test]
    async fn a_context_report_needs_the_used_count_and_a_window_and_the_newest_ask() {
        let (client, leader, _dir) = client().await;
        let id = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap()
            .id;
        leader.wait_for("session/new").await;
        let session = client.session(&id).await.unwrap();
        let (older, newer) = {
            let mut state = session.state.lock().await;
            state.context_window = None;
            (state.next_context_ask(), state.next_context_ask())
        };
        let counted = |used, total| {
            Some(SessionContext {
                used: Some(used),
                total,
            })
        };
        let mut events = client.subscribe();

        client
            .report_context(&session, newer, counted(5_000, None))
            .await;
        session.state.lock().await.context_window = Some(256_000);
        client
            .report_context(&session, newer, Some(SessionContext::default()))
            .await;
        client
            .report_context(&session, newer, counted(9_000, None))
            .await;
        client
            .report_context(&session, older, counted(4_000, Some(500_000)))
            .await;

        let reported = std::iter::from_fn(|| events.try_recv().ok())
            .filter_map(|event| match event {
                GrokRuntimeEvent::Session(event) => match event.kind {
                    SessionEventKind::ContextReported { context } => Some(context),
                    _ => None,
                },
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(
            reported,
            vec![ContextUsage {
                used_tokens: 9_000,
                window_tokens: 256_000,
            }],
            "nothing without a window or a used count; the model list's window stands in for the leader's; an older ask is dropped"
        );
    }

    #[tokio::test]
    async fn a_grok_conversation_reports_no_background_work() {
        let (client, _leader, _dir) = client().await;

        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .expect("the conversation opens");

        assert!(!conversation.background_work.is_active());
    }

    #[tokio::test]
    async fn a_conversation_is_started_under_the_identifier_caffold_chose_and_written_down() {
        let (client, leader, _dir) = client().await;
        let conversation = client
            .start_conversation(
                CWD,
                &GrokTurnOptions {
                    model: Some("grok-4.5".to_string()),
                    effort: Some("low".to_string()),
                    permission_mode: Some("yoloMode".to_string()),
                },
            )
            .await
            .expect("the conversation opens");
        let created = leader.wait_for("session/new").await;
        assert_eq!(created["_meta"]["sessionId"], conversation.id);
        assert_eq!(created["_meta"]["yoloMode"], true);
        assert!(created["_meta"].get("autoMode").is_none());
        assert!(
            created["_meta"]["rules"]
                .as_str()
                .unwrap()
                .contains("PLAN.md")
        );
        assert_eq!(created["cwd"], CWD);
        assert_eq!(conversation.cwd, CWD);
        assert_eq!(conversation.status, ThreadStatus::Idle);
        let set = leader.requests("session/set_config_option");
        assert_eq!(set.len(), 2, "the model and the depth were asked for");
        assert_eq!(set[0]["configId"], "model");
        assert_eq!(set[0]["value"], "grok-4.5");
        let binding = client
            .inner
            .bindings
            .read(&conversation.id)
            .await
            .unwrap()
            .expect("a binding");
        assert_eq!(binding.current.session_id, conversation.id);
        assert_eq!(binding.current.cwd, CWD);
        let settings = client.settings_of(&conversation.id).await;
        assert_eq!(settings["model"], "grok-4.5");
        assert_eq!(settings["reasoningEffort"], "low");
        assert_eq!(settings["permissionMode"], "yoloMode");
        assert!(
            client
                .watched_conversation(&conversation.id)
                .await
                .is_some()
        );
    }

    #[tokio::test]
    async fn the_catalog_is_offered_in_caffolds_words() {
        let (client, _leader, _dir) = client().await;
        let models = client.models().await.expect("the catalog");
        assert_eq!(models[0].model, "grok-4.6");
        assert_eq!(models[0].display_name, "Grok 4.6");
        assert!(models[0].is_default);
        assert_eq!(models[0].reasoning.default_effort(), Some("xhigh"));
        assert_eq!(
            models[0].reasoning.efforts(),
            ["xhigh", "high", "medium", "low"]
        );
        assert!(models[0].speeds.is_empty());
        assert!(!models[1].is_default);

        let modes = client.permission_modes();
        assert_eq!(modes.default_mode, "ask");
        assert_eq!(
            modes
                .options
                .iter()
                .map(|o| o.mode.as_str())
                .collect::<Vec<_>>(),
            ["ask", "autoMode", "yoloMode"]
        );
        assert_eq!(modes.options[0].label, "Ask first");
        assert_eq!(modes.options[1].label, "Grok decides");
        assert_eq!(modes.options[2].label, "Allow all");
        assert!(modes.options[2].dangerous);
        assert!(modes.fixed_when_conversation_starts);

        let rejected = grok_turn_options(
            &client,
            &TurnOptions {
                model: Some("gpt-9".to_string()),
                ..TurnOptions::default()
            },
        )
        .await;
        assert!(matches!(rejected, Err(TurnRejected::Model)));
        let rejected = grok_turn_options(
            &client,
            &TurnOptions {
                effort: Some("max".to_string()),
                ..TurnOptions::default()
            },
        )
        .await;
        assert!(matches!(rejected, Err(TurnRejected::Effort)));
        let accepted = grok_turn_options(
            &client,
            &TurnOptions {
                model: Some("grok-4.5".to_string()),
                effort: Some("low".to_string()),
                speed: "priority".to_string(),
                permission_mode: Some("autoMode".to_string()),
            },
        )
        .await
        .unwrap();
        assert_eq!(accepted.model.as_deref(), Some("grok-4.5"));
        assert_eq!(accepted.permission_mode.as_deref(), Some("autoMode"));

        for unknown in ["auto", "bypass", "default", "askForApproval"] {
            let rejected = grok_turn_options(
                &client,
                &TurnOptions {
                    permission_mode: Some(unknown.to_string()),
                    ..TurnOptions::default()
                },
            )
            .await;
            assert!(matches!(rejected, Err(TurnRejected::Model)), "{unknown}");
        }
    }

    #[tokio::test]
    async fn a_turn_is_named_by_caffold_and_what_the_leader_streams_becomes_the_conversation() {
        let (client, leader, _dir) = client().await;
        let mut events = client.subscribe();
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let id = conversation.id.clone();
        let turn = client
            .start_turn(
                &id,
                CWD,
                "hello",
                &["data:image/png;base64,AAAA".to_string()],
                &GrokTurnOptions::default(),
            )
            .await
            .expect("the turn begins");
        let prompt = leader.wait_for("session/prompt").await;
        assert_eq!(prompt["_meta"]["promptId"], turn.id);
        assert_eq!(prompt["prompt"][0]["text"], "hello");
        assert_eq!(prompt["prompt"][1]["type"], "image");
        assert_eq!(prompt["prompt"][1]["mimeType"], "image/png");
        assert!(matches!(
            next_session_event(&mut events).await.kind,
            SessionEventKind::StatusChanged {
                status: ThreadStatus::Active { .. }
            }
        ));
        assert!(matches!(
            next_session_event(&mut events).await.kind,
            SessionEventKind::TurnStarted { .. }
        ));
        let SessionEventKind::ItemChanged { item, .. } = next_session_event(&mut events).await.kind
        else {
            panic!("the prompt item")
        };
        assert!(matches!(item.kind, ItemKind::UserMessage { ref text, .. } if text == "hello"));

        leader.notify("session/update", update_frame(&id, "e-30", &turn.id, json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "think" } }))).await;
        leader.notify("session/update", update_frame(&id, "e-31", &turn.id, json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "ing" } }))).await;
        leader.notify("session/update", update_frame(&id, "e-40", &turn.id, json!({ "sessionUpdate": "tool_call", "toolCallId": "call-1", "title": "run_terminal_command", "rawInput": { "command": "ls" }, "_meta": { "x.ai/tool": { "name": "run_terminal_command", "kind": "execute" } } }))).await;
        leader.notify("session/update", update_frame(&id, "e-41", &turn.id, json!({ "sessionUpdate": "tool_call_update", "toolCallId": "call-1", "status": "completed", "rawOutput": { "type": "Bash", "output_for_prompt": "exit: 0\na\n", "exit_code": 0, "current_dir": CWD } }))).await;
        leader.notify("session/update", update_frame(&id, "e-50", &turn.id, json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "done" } }))).await;
        let SessionEventKind::ItemChanged { item: first, .. } =
            next_session_event(&mut events).await.kind
        else {
            panic!()
        };
        let SessionEventKind::ItemChanged { item: second, .. } =
            next_session_event(&mut events).await.kind
        else {
            panic!()
        };
        assert_eq!(first.id, second.id, "streamed chunks are one item");
        assert_eq!(
            second.kind,
            ItemKind::Reasoning {
                summary: vec![],
                content: vec!["thinking".to_string()]
            }
        );
        let SessionEventKind::ItemChanged { item: call, .. } =
            next_session_event(&mut events).await.kind
        else {
            panic!()
        };
        assert_eq!(call.id, "call-1");
        assert_eq!(call.status, ActivityStatus::InProgress);
        let SessionEventKind::ItemChanged { item: finished, .. } =
            next_session_event(&mut events).await.kind
        else {
            panic!()
        };
        assert_eq!(finished.status, ActivityStatus::Completed);
        let ItemKind::CommandExecution(command) = &finished.kind else {
            panic!("a command")
        };
        assert_eq!(command.output.as_deref(), Some("exit: 0\na\n"));
        assert!(matches!(
            next_session_event(&mut events).await.kind,
            SessionEventKind::DiffChanged
        ));
        let SessionEventKind::ItemChanged { item: answer, .. } =
            next_session_event(&mut events).await.kind
        else {
            panic!()
        };
        assert!(
            matches!(answer.kind, ItemKind::AssistantMessage { ref text, .. } if text == "done")
        );

        leader.notify("_x.ai/session_notification", update_frame(&id, "e-60", &turn.id, json!({ "sessionUpdate": "turn_completed", "prompt_id": turn.id, "stop_reason": "end_turn", "usage": { "inputTokens": 100, "outputTokens": 10, "totalTokens": 110, "cachedReadTokens": 0, "cacheCreationTokens": 0, "reasoningTokens": 2 } }))).await;
        let SessionEventKind::UsageReported { turn_id, usage } =
            next_session_event(&mut events).await.kind
        else {
            panic!("usage")
        };
        assert_eq!(turn_id, turn.id);
        assert_eq!(usage.last.input_tokens, 100);
        assert_eq!(usage.model_context_window, Some(500_000));
        let SessionEventKind::ItemChanged {
            item: final_answer, ..
        } = next_session_event(&mut events).await.kind
        else {
            panic!("the answer is marked final")
        };
        assert_eq!(final_answer.id, answer.id);
        assert!(matches!(final_answer.kind, ItemKind::AssistantMessage {
            text, phase: Some(crate::agent::MessagePhase::Final), ..
        } if text == "done"));
        let SessionEventKind::TurnEnded { turn: ended } =
            next_session_event(&mut events).await.kind
        else {
            panic!("the end")
        };
        assert_eq!(ended.id, turn.id);
        assert_eq!(ended.status, TurnStatus::Completed);

        // The request coming back afterwards changes nothing.
        leader
            .answer("session/prompt", json!({ "stopReason": "end_turn" }))
            .await;
        leader.notify("_x.ai/sessions/changed", json!({ "upserted": [{ "sessionId": id, "activity": "idle", "resident": true, "yolo": false }], "removed": [] })).await;
        let SessionEventKind::ActivityChanged { status } =
            next_session_event(&mut events).await.kind
        else {
            panic!("activity")
        };
        assert_eq!(status, ThreadStatus::Idle);
        assert!(
            client.watched_conversation(&id).await.unwrap().turns[0]
                .items
                .len()
                >= 4
        );
    }

    #[tokio::test]
    async fn a_session_offers_the_connections_commands_until_it_lists_its_own() {
        let (client, leader, _dir) = client().await;
        let mut events = client.subscribe();
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let id = conversation.id.clone();
        let names = |commands: &[AgentCommand]| {
            commands
                .iter()
                .map(|command| command.name.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            names(&client.commands_of(&id).await),
            [
                "compact",
                "context",
                "session-info",
                "deep-research",
                "workflow",
                "goal"
            ],
            "the connection's list, without what Caffold keeps"
        );

        leader.notify("session/update", update_frame(&id, "e-10", "", json!({ "sessionUpdate": "available_commands_update", "availableCommands": [
            { "name": "compact", "description": "Compress conversation history", "input": { "hint": "optional context" } },
            { "name": "always-approve", "description": "Toggle always-approve mode", "input": { "hint": "on|off" } },
            { "name": "feedback", "description": "Send feedback about the current session", "input": { "hint": "feedback text" } },
        ] }))).await;
        let reported = loop {
            if let SessionEventKind::CommandsReported { commands } =
                next_session_event(&mut events).await.kind
            {
                break commands;
            }
        };

        assert_eq!(names(&reported), ["compact", "feedback"]);
        assert_eq!(client.commands_of(&id).await, reported);
    }

    #[tokio::test]
    async fn a_compaction_the_leader_finishes_is_drawn_in_its_turn() {
        let (client, leader, _dir) = client().await;
        let mut events = client.subscribe();
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let id = conversation.id.clone();
        let turn = client
            .start_turn(&id, CWD, "/compact", &[], &GrokTurnOptions::default())
            .await
            .expect("the turn begins");
        leader.wait_for("session/prompt").await;

        leader.notify("session/update", update_frame(&id, "e-60", &turn.id, json!({ "sessionUpdate": "auto_compact_completed", "tokens_before": 161_500, "tokens_after": 14_492, "summary_preview": null }))).await;
        let (turn_id, item) = loop {
            if let SessionEventKind::ItemChanged { turn_id, item, .. } =
                next_session_event(&mut events).await.kind
                && item.id == "e-60"
            {
                break (turn_id, item);
            }
        };

        assert_eq!(turn_id, turn.id);
        assert_eq!(item.status, ActivityStatus::Completed);
        assert_eq!(item.kind, ItemKind::ContextCompaction);
    }

    #[tokio::test]
    async fn a_prompt_reply_is_applied_after_the_chunks_it_followed() {
        use crate::agent::MessagePhase;

        let (client, leader, _dir) = client().await;
        let mut events = client.subscribe();
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let turn = client
            .start_turn(
                &conversation.id,
                CWD,
                "hi",
                &[],
                &GrokTurnOptions::default(),
            )
            .await
            .unwrap();
        leader.wait_for("session/prompt").await;

        leader.notify("session/update", update_frame(&conversation.id, "e-1", &turn.id, json!({
            "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "The " }
        }))).await;
        leader.notify("session/update", update_frame(&conversation.id, "e-2", &turn.id, json!({
            "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "answer." }
        }))).await;
        leader
            .answer("session/prompt", json!({ "stopReason": "end_turn" }))
            .await;

        let final_answer = loop {
            match next_session_event(&mut events).await.kind {
                SessionEventKind::ItemChanged { item, turn_id, .. } => {
                    if let ItemKind::AssistantMessage {
                        text,
                        phase: Some(MessagePhase::Final),
                        ..
                    } = item.kind
                    {
                        assert_eq!(turn_id, turn.id);
                        break text;
                    }
                }
                SessionEventKind::TurnEnded { .. } => {
                    panic!("the final answer must precede the end")
                }
                _ => {}
            }
        };
        assert_eq!(final_answer, "The answer.");
        assert!(
            matches!(next_session_event(&mut events).await.kind, SessionEventKind::TurnEnded { turn } if turn.status == TurnStatus::Completed)
        );
    }

    #[tokio::test]
    async fn a_prompt_request_that_fails_ends_the_turn_as_failed() {
        let (client, leader, _dir) = client().await;
        let mut events = client.subscribe();
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let turn = client
            .start_turn(
                &conversation.id,
                CWD,
                "hi",
                &[],
                &GrokTurnOptions::default(),
            )
            .await
            .unwrap();
        leader.wait_for("session/prompt").await;
        for _ in 0..3 {
            next_session_event(&mut events).await;
        }

        leader.send(json!({ "jsonrpc": "2.0", "id": leader.requests("session/prompt").len() + 5, "result": {} })).await;
        // The leader answers the held prompt with an error.
        leader
            .answer("session/prompt", json!({ "stopReason": "refusal" }))
            .await;
        let SessionEventKind::ItemChanged { item, .. } = next_session_event(&mut events).await.kind
        else {
            panic!("the failure note")
        };
        assert!(matches!(item.kind, ItemKind::Failure { .. }));
        let SessionEventKind::TurnEnded { turn: ended } =
            next_session_event(&mut events).await.kind
        else {
            panic!()
        };
        assert_eq!(ended.id, turn.id);
        assert_eq!(ended.status, TurnStatus::Failed);
    }

    #[tokio::test]
    async fn a_permission_request_is_answered_with_the_option_the_decision_names() {
        let (client, leader, _dir) = client().await;
        let mut events = client.subscribe();
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let id = conversation.id.clone();
        let turn = client
            .start_turn(&id, CWD, "run it", &[], &GrokTurnOptions::default())
            .await
            .unwrap();
        leader.wait_for("session/prompt").await;
        for _ in 0..3 {
            next_session_event(&mut events).await;
        }

        leader.ask(7, "session/request_permission", json!({
            "sessionId": id,
            "toolCall": { "toolCallId": "call-9", "kind": "execute", "title": "Execute `rm -rf x`", "rawInput": { "variant": "Bash", "command": "rm -rf x" }, "_meta": { "x.ai/tool": { "name": "run_terminal_command", "kind": "execute" } } },
            "options": [{ "optionId": "always-allow", "name": "always", "kind": "allow_always" }, { "optionId": "allow-once", "name": "once", "kind": "allow_once" }, { "optionId": "reject-once", "name": "no", "kind": "reject_once" }, { "optionId": "reject-always", "name": "never", "kind": "reject_always" }]
        })).await;
        let GrokRuntimeEvent::Approval {
            conversation_id,
            request,
        } = next_event(&mut events).await
        else {
            panic!("an approval")
        };
        assert_eq!(conversation_id, id);
        assert_eq!(request.id, "call-9");
        assert_eq!(request.turn_id.as_deref(), Some(turn.id.as_str()));
        assert_eq!(request.title, "Command approval requested");
        assert_eq!(request.reason, None);
        assert_eq!(request.detail.command.as_deref(), Some("rm -rf x"));
        assert_eq!(request.detail.cwd.as_deref(), Some(CWD));
        assert_eq!(
            request.decisions,
            [
                ApprovalDecision::Allow,
                ApprovalDecision::AllowAlways,
                ApprovalDecision::Deny
            ]
        );
        let SessionEventKind::ActivityChanged { status } =
            next_session_event(&mut events).await.kind
        else {
            panic!()
        };
        assert_eq!(
            status,
            ThreadStatus::Active {
                active_flags: vec![ThreadActiveFlag::WaitingOnApproval]
            }
        );

        assert!(matches!(
            client
                .resolve_approval(&id, "call-9", ApprovalDecision::Cancel)
                .await,
            Err(GrokError::Protocol(_))
        ));
        client
            .resolve_approval(&id, "call-9", ApprovalDecision::Deny)
            .await
            .expect("answered");
        let reply = leader.wait_for_notification("<response>").await;
        assert_eq!(reply["id"], 7);
        assert_eq!(reply["result"]["outcome"]["optionId"], "reject-once");
        assert!(matches!(
            client
                .resolve_approval(&id, "call-9", ApprovalDecision::Deny)
                .await,
            Err(GrokError::NoSuchApproval(_))
        ));
        let SessionEventKind::ActivityChanged { status } =
            next_session_event(&mut events).await.kind
        else {
            panic!()
        };
        assert_eq!(
            status,
            ThreadStatus::Active {
                active_flags: vec![]
            }
        );

        // The refused call reads as declined, not failed.
        leader.notify("session/update", update_frame(&id, "e-70", &turn.id, json!({ "sessionUpdate": "tool_call", "toolCallId": "call-9", "title": "run_terminal_command", "rawInput": { "command": "rm -rf x" }, "_meta": { "x.ai/tool": { "name": "run_terminal_command", "kind": "execute" } } }))).await;
        leader.notify("session/update", update_frame(&id, "e-71", &turn.id, json!({ "sessionUpdate": "tool_call_update", "toolCallId": "call-9", "status": "failed", "content": [{ "type": "content", "content": { "type": "text", "text": "User rejected" } }] }))).await;
        next_session_event(&mut events).await;
        let SessionEventKind::ItemChanged { item, .. } = next_session_event(&mut events).await.kind
        else {
            panic!()
        };
        assert_eq!(item.status, ActivityStatus::Declined);
    }

    #[tokio::test]
    async fn steering_and_stopping_reach_the_leader_under_the_running_turn() {
        let (client, leader, _dir) = client().await;
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let id = conversation.id.clone();
        assert!(matches!(
            client.interrupt_turn(&id, "nothing").await,
            Err(GrokError::TurnGone(_))
        ));

        let turn = client
            .start_turn(&id, CWD, "go", &[], &GrokTurnOptions::default())
            .await
            .unwrap();
        leader.wait_for("session/prompt").await;
        assert!(matches!(
            client
                .start_turn(&id, CWD, "again", &[], &GrokTurnOptions::default())
                .await,
            Err(GrokError::Agent(_))
        ));

        let item = client
            .steer_turn(&id, &turn.id, "faster", &[])
            .await
            .expect("steered");
        let interject = leader.wait_for("_x.ai/interject").await;
        assert_eq!(interject["interjectionId"], item.id);
        assert_eq!(interject["text"], "faster");
        assert!(matches!(
            client.steer_turn(&id, "other", "x", &[]).await,
            Err(GrokError::TurnGone(_))
        ));

        client
            .interrupt_turn(&id, &turn.id)
            .await
            .expect("cancelled");
        let cancel = leader.wait_for_notification("session/cancel").await;
        assert_eq!(cancel["sessionId"], id);

        let mismatched = client
            .start_turn(&id, "/elsewhere", "x", &[], &GrokTurnOptions::default())
            .await;
        assert!(matches!(mismatched, Err(GrokError::Agent(_))));
    }

    #[tokio::test]
    async fn the_permission_mode_cannot_change_after_the_session_started() {
        let (client, leader, _dir) = client().await;
        let conversation = client
            .start_conversation(
                CWD,
                &GrokTurnOptions {
                    permission_mode: Some("autoMode".to_string()),
                    ..GrokTurnOptions::default()
                },
            )
            .await
            .unwrap();
        let created = leader.wait_for("session/new").await;
        assert_eq!(created["_meta"]["autoMode"], true);
        assert!(created["_meta"].get("yoloMode").is_none());

        let refused = client
            .start_turn(
                &conversation.id,
                CWD,
                "x",
                &[],
                &GrokTurnOptions {
                    permission_mode: Some("yoloMode".to_string()),
                    ..GrokTurnOptions::default()
                },
            )
            .await;
        assert!(
            matches!(refused, Err(GrokError::Agent(ref message)) if message.contains("permission mode"))
        );

        client
            .start_turn(
                &conversation.id,
                CWD,
                "x",
                &[],
                &GrokTurnOptions {
                    permission_mode: Some("autoMode".to_string()),
                    ..GrokTurnOptions::default()
                },
            )
            .await
            .expect("the same mode is fine");
    }

    #[tokio::test]
    async fn reopening_on_a_replacement_bridge_reapplies_explicit_allow_all() {
        let dir = tempfile::tempdir().unwrap();
        let (client, bridges) = GrokClient::mock(dir.path());
        let (leader, _) = scripted_leader(bridges);
        client.watch();
        let conversation = client
            .start_conversation(
                CWD,
                &GrokTurnOptions {
                    permission_mode: Some("yoloMode".into()),
                    ..GrokTurnOptions::default()
                },
            )
            .await
            .unwrap();
        let id = conversation.id;

        let mut events = client.subscribe();
        leader.drop_bridge();
        assert!(matches!(
            next_event(&mut events).await,
            GrokRuntimeEvent::Unreachable { .. }
        ));

        client.open_conversation(&id).await.unwrap();

        let loaded = leader.wait_for("session/load").await;
        assert_eq!(loaded["sessionId"], id);
        assert_eq!(
            loaded["_meta"],
            json!({ "autoMode": false, "yoloMode": true })
        );
    }

    #[tokio::test]
    async fn a_reopened_session_does_not_invent_ask() {
        let (client, leader, _dir) = client().await;
        let conversation = client
            .start_conversation(
                CWD,
                &GrokTurnOptions {
                    permission_mode: Some("autoMode".to_string()),
                    ..GrokTurnOptions::default()
                },
            )
            .await
            .unwrap();
        leader.wait_for("session/new").await;

        client.forget(&conversation.id).await;
        assert!(
            !client
                .settings_of(&conversation.id)
                .await
                .contains_key("permissionMode")
        );

        client.open_conversation(&conversation.id).await.unwrap();
        assert!(leader.wait_for("session/load").await.get("_meta").is_none());
        assert!(
            !client
                .settings_of(&conversation.id)
                .await
                .contains_key("permissionMode"),
            "load does not invent Ask"
        );

        client
            .start_turn(
                &conversation.id,
                CWD,
                "x",
                &[],
                &GrokTurnOptions {
                    permission_mode: Some("autoMode".to_string()),
                    ..GrokTurnOptions::default()
                },
            )
            .await
            .expect("the mode the session was created with is still accepted");
        assert_eq!(
            client.settings_of(&conversation.id).await["permissionMode"],
            "autoMode"
        );
    }

    #[tokio::test]
    async fn handoff_close_requires_the_leaders_confirmation_and_keeps_an_unconfirmed_session_observable()
     {
        let dir = tempfile::tempdir().unwrap();
        let (client, bridges) = GrokClient::mock(dir.path());
        let (_leader, memory) = scripted_leader(bridges);
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();

        memory.lock().unwrap().close_outcome = Some("still_running");
        assert!(client.close_for_handoff(&conversation.id).await.is_err());
        assert!(
            client
                .watched_conversation(&conversation.id)
                .await
                .is_some()
        );

        memory.lock().unwrap().close_outcome = Some("closed");
        client.close_for_handoff(&conversation.id).await.unwrap();
        assert!(
            client
                .watched_conversation(&conversation.id)
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn recorded_history_reads_the_bound_leader_log_without_loading_a_session() {
        let dir = tempfile::tempdir().unwrap();
        let (client, bridges) = GrokClient::mock(dir.path());
        let (_leader, memory) = scripted_leader(bridges);
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();

        let mut stored: Value =
            serde_json::from_str(include_str!("grok/fixtures/updates-result.json")).unwrap();
        let end = stored["promptStarts"][1].as_u64().unwrap() as usize;
        stored["updates"].as_array_mut().unwrap().truncate(end);
        stored["promptStarts"] = json!([0]);
        stored["totalCount"] = json!(end);

        let (cold, bridges) = GrokClient::mock(dir.path());
        let (leader, cold_memory) = scripted_leader(bridges);
        cold_memory
            .lock()
            .unwrap()
            .updates
            .insert(conversation.id.clone(), stored);
        fs::create_dir_all(
            cold.session_directory(&cold.native_of(&conversation.id).await.unwrap()),
        )
        .unwrap();

        let page = cold
            .read_recorded_history(&conversation.id, None)
            .await
            .unwrap();
        assert_eq!(page.page.turns.len(), 1);
        assert!(!page.page.turns[0].items.is_empty());
        assert!(cold.watched_conversation(&conversation.id).await.is_none());
        leader.wait_for("_x.ai/session/updates").await;
        assert!(memory.lock().unwrap().updates.is_empty());
    }

    #[tokio::test]
    async fn recorded_history_reaches_older_interjections_and_pages_every_item_once() {
        use super::test_support::scripted_leader_with;
        use super::transport::mock::MockAnswer;
        use crate::agent::history::HistoryArguments;

        let dir = tempfile::tempdir().unwrap();
        let (client, bridges) = GrokClient::mock(dir.path());
        let mut log: Value =
            serde_json::from_str(include_str!("grok/fixtures/updates-result.json")).unwrap();

        // The fixture's fifth turn contains an interjection. A later turn
        // places that interjection at the start of an older native window.
        let mut user = log["updates"][0].clone();
        user["params"]["_meta"]["eventId"] = json!("last-user");
        user["params"]["update"]["content"]["text"] = json!("New turn after interjection");
        let mut end = log["updates"].as_array().unwrap().last().unwrap().clone();
        end["params"]["update"]["prompt_id"] = json!("last-turn");
        end["params"]["_meta"]["eventId"] = json!("last-end");
        let start = log["updates"].as_array().unwrap().len();
        log["promptStarts"]
            .as_array_mut()
            .unwrap()
            .push(json!(start));
        log["updates"].as_array_mut().unwrap().extend([user, end]);
        log["totalCount"] = json!(start + 2);

        let native: UpdatesResult = serde_json::from_value(log.clone()).unwrap();
        let full = history::turns_page(&native, 0, None);
        assert_eq!(full.turns.len(), 6);
        let expected = full
            .turns
            .iter()
            .rev()
            .flat_map(|turn| {
                turn.items
                    .iter()
                    .map(|item| (turn.id.clone(), item.id.clone()))
            })
            .collect::<Vec<_>>();

        let (_leader, _) = scripted_leader_with(bridges, move |method, params| {
            if method != "_x.ai/session/updates" {
                return None;
            }
            let total = log["updates"].as_array().unwrap().len();
            let (start, end) = if let Some(turns) = params["turnIndex"].as_u64() {
                let starts = log["promptStarts"].as_array().unwrap();
                (
                    starts[starts.len().saturating_sub(turns as usize)]
                        .as_u64()
                        .unwrap() as usize,
                    total,
                )
            } else {
                let start = params["offset"].as_u64().unwrap() as usize;
                (
                    start,
                    (start + params["limit"].as_u64().unwrap() as usize).min(total),
                )
            };
            let mut answer = log.clone();
            answer["updates"] = json!(&log["updates"].as_array().unwrap()[start..end]);
            Some(MockAnswer::Result(answer))
        });

        let task = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        fs::create_dir_all(client.session_directory(&client.native_of(&task.id).await.unwrap()))
            .unwrap();
        client.close_conversation(&task.id).await.unwrap();

        let driver = client.driver();
        let page = driver
            .read_history(&HistoryArguments {
                task_id: task.id.clone(),
                cursor: None,
                limit: Some(100),
            })
            .await
            .unwrap();
        assert_eq!(page.turns.len(), 6);
        assert!(page.next_cursor.is_none());
        assert!(page.warnings.is_empty());

        let mut cursor = None;
        let mut seen = HashSet::new();
        let mut actual = Vec::new();
        loop {
            assert!(
                seen.insert(cursor.clone()),
                "a history cursor must make progress"
            );
            let page = driver
                .read_history(&HistoryArguments {
                    task_id: task.id.clone(),
                    cursor,
                    limit: Some(2),
                })
                .await
                .unwrap();
            let value = serde_json::to_value(&page).unwrap();
            for turn in value["turns"].as_array().unwrap().iter().rev() {
                for item in turn["items"].as_array().unwrap().iter().rev() {
                    actual.push((
                        turn["id"].as_str().unwrap().to_string(),
                        item["id"].as_str().unwrap().to_string(),
                    ));
                }
            }
            cursor = page.next_cursor;
            if cursor.is_none() {
                break;
            }
        }
        actual.reverse();
        assert_eq!(actual, expected);
        assert!(client.watched_conversation(&task.id).await.is_none());
    }

    #[tokio::test]
    async fn recorded_history_rejects_an_unrecoverable_interjection_prefix() {
        use super::test_support::scripted_leader_with;
        use super::transport::mock::MockAnswer;

        for (missing_index, expected) in [
            (true, "Cannot locate the recorded turn's start."),
            (false, "The recorded turn's earlier updates are incomplete."),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let (client, bridges) = GrokClient::mock(dir.path());
            let log: Value =
                serde_json::from_str(include_str!("grok/fixtures/updates-result.json")).unwrap();
            let start = log["promptStarts"]
                .as_array()
                .unwrap()
                .last()
                .unwrap()
                .as_u64()
                .unwrap() as usize;

            let (_leader, _) = scripted_leader_with(bridges, move |method, params| {
                if method != "_x.ai/session/updates" {
                    return None;
                }
                let mut answer = log.clone();
                answer["updates"] = if params["turnIndex"].is_number() {
                    json!(&log["updates"].as_array().unwrap()[start..])
                } else {
                    // The leader cannot return the requested preceding span.
                    json!([])
                };
                if missing_index {
                    answer["promptStarts"] = json!([start]);
                }
                Some(MockAnswer::Result(answer))
            });

            let task = client
                .start_conversation(CWD, &GrokTurnOptions::default())
                .await
                .unwrap();
            fs::create_dir_all(
                client.session_directory(&client.native_of(&task.id).await.unwrap()),
            )
            .unwrap();
            client.close_conversation(&task.id).await.unwrap();

            assert!(matches!(
                client.read_recorded_history(&task.id, None).await,
                Err(GrokError::Protocol(message)) if message == expected
            ));
            assert!(client.watched_conversation(&task.id).await.is_none());
        }
    }

    #[tokio::test]
    async fn recorded_history_distinguishes_empty_missing_and_unreadable_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let (client, bridges) = GrokClient::mock(dir.path());
        let (_leader, _) = scripted_leader(bridges);
        let task = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        client.close_conversation(&task.id).await.unwrap();
        let directory = client.session_directory(&client.native_of(&task.id).await.unwrap());
        fs::create_dir_all(&directory).unwrap();
        let empty = client.read_recorded_history(&task.id, None).await.unwrap();
        assert!(empty.page.turns.is_empty());
        assert!(empty.page.next_cursor.is_none());

        fs::remove_dir(&directory).unwrap();
        assert!(matches!(
            client.read_recorded_history(&task.id, None).await,
            Err(GrokError::ConversationGone(_))
        ));

        fs::write(&directory, "not a session directory").unwrap();
        assert!(matches!(
            client.read_recorded_history(&task.id, None).await,
            Err(GrokError::Unreachable(_))
        ));

        fs::remove_file(&directory).unwrap();
        std::os::unix::fs::symlink(dir.path(), &directory).unwrap();
        assert!(matches!(
            client.read_recorded_history(&task.id, None).await,
            Err(GrokError::Unreachable(_))
        ));

        assert!(client.watched_conversation(&task.id).await.is_none());
    }

    #[tokio::test]
    async fn recorded_history_rejects_a_native_record_removed_during_the_leader_read() {
        use super::test_support::scripted_leader_with;
        use super::transport::mock::MockAnswer;

        let dir = tempfile::tempdir().unwrap();
        let (client, bridges) = GrokClient::mock(dir.path());
        let removing = Arc::new(StdMutex::new(None::<PathBuf>));
        let pending = removing.clone();
        let (_leader, _) = scripted_leader_with(bridges, move |method, _| {
            if method != "_x.ai/session/updates" {
                return None;
            }
            if let Some(path) = pending.lock().unwrap().take() {
                fs::remove_dir(path).unwrap();
            }
            Some(MockAnswer::Result(
                json!({"updates":[], "totalCount":0, "promptStarts":[]}),
            ))
        });

        let task = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let directory = client.session_directory(&client.native_of(&task.id).await.unwrap());
        fs::create_dir_all(&directory).unwrap();
        *removing.lock().unwrap() = Some(directory);
        client.close_conversation(&task.id).await.unwrap();

        assert!(matches!(
            client.read_recorded_history(&task.id, None).await,
            Err(GrokError::ConversationGone(_))
        ));
        assert!(client.watched_conversation(&task.id).await.is_none());
    }

    #[tokio::test]
    async fn opening_loads_the_session_from_its_binding_and_history_comes_from_the_log() {
        let dir = tempfile::tempdir().unwrap();
        let (client, bridges) = GrokClient::mock(dir.path());
        let (leader, memory) = scripted_leader(bridges);
        client.watch();
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let id = conversation.id.clone();
        let stored = serde_json::from_str::<Value>(
            &fs::read_to_string(
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("src/agent/grok/fixtures/updates-result.json"),
            )
            .unwrap(),
        )
        .unwrap();
        memory.lock().unwrap().updates.insert(id.clone(), stored);

        // A second client over the same data directory is what a backend
        // replacement is: nothing watched, the binding on disk.
        let (again, bridges) = GrokClient::mock(dir.path());
        let (leader_again, memory_again) = scripted_leader(bridges);
        memory_again
            .lock()
            .unwrap()
            .cwds
            .insert(id.clone(), CWD.to_string());
        memory_again.lock().unwrap().updates = memory.lock().unwrap().updates.clone();
        again.watch();

        assert!(again.watched_conversation(&id).await.is_none());
        let opened = again
            .open_conversation(&id)
            .await
            .expect("loaded from the binding");
        assert_eq!(opened.cwd, CWD);
        let loaded = leader_again.wait_for("session/load").await;
        assert_eq!(loaded["sessionId"], id);
        assert_eq!(loaded["cwd"], CWD);
        leader_again.wait_for("_x.ai/session/info").await;

        let page = again.read_turns(&id, None, 3).await.expect("history");
        assert_eq!(
            page.turns.len(),
            5,
            "the scripted leader answers the whole log"
        );
        let asked = leader_again.wait_for("_x.ai/session/updates").await;
        assert_eq!(asked["turnIndex"], 3);
        drop(leader);
    }

    #[test]
    fn a_session_directory_is_named_after_the_working_directory_as_grok_names_it() {
        // Two names `grok 1.0.30` gave, one of them for a path with every kind
        // of character a person's directory can carry.
        assert_eq!(
            session_directory_name(
                "/Users/example/Library/Application Support/Caffold/data/worktrees/0f24e647-6d10-4753-bda4-c2a1a6ec827b"
            ),
            "%2FUsers%2Fexample%2FLibrary%2FApplication%20Support%2FCaffold%2Fdata%2Fworktrees%2F0f24e647-6d10-4753-bda4-c2a1a6ec827b"
        );
        assert_eq!(
            session_directory_name("/private/tmp/caffold-enc-probe/한글 a~b+c(d),e@f:g'h;i=j&k"),
            "%2Fprivate%2Ftmp%2Fcaffold-enc-probe%2F%ED%95%9C%EA%B8%80%20a~b%2Bc%28d%29%2Ce%40f%3Ag%27h%3Bi%3Dj%26k"
        );
    }

    #[tokio::test]
    async fn a_conversation_exists_while_grok_keeps_its_session_directory() {
        let (client, _leader, _dir) = client().await;
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let id = conversation.id.clone();
        assert!(!client.conversation_exists(&id).await);
        let directory = client.session_directory(&NativeSession {
            session_id: id.clone(),
            cwd: CWD.to_string(),
        });
        fs::create_dir_all(&directory).unwrap();
        assert!(client.conversation_exists(&id).await);
        fs::remove_dir_all(&directory).unwrap();
        assert!(!client.conversation_exists(&id).await);
    }

    #[tokio::test]
    async fn closing_keeps_the_binding_and_erasing_removes_every_session_and_the_binding() {
        let (client, leader, _dir) = client().await;
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let id = conversation.id.clone();
        client.close_conversation(&id).await.expect("closed");
        assert_eq!(leader.wait_for("session/close").await["sessionId"], id);
        assert!(client.inner.bindings.read(&id).await.unwrap().is_some());
        assert!(
            client.watched_conversation(&id).await.is_none(),
            "a closed session is not being watched"
        );

        let generation = client
            .inner
            .bindings
            .read(&id)
            .await
            .unwrap()
            .unwrap()
            .generation;
        client
            .inner
            .bindings
            .update_if(&id, generation, |binding| {
                binding.history.push(ClosedSession {
                    session_id: "older".to_string(),
                    cwd: CWD.to_string(),
                    close_pending: false,
                });
            })
            .await
            .unwrap();

        client.erase(&id).await.expect("erased");
        let deleted = leader.requests("_x.ai/session/delete");
        assert_eq!(
            deleted
                .iter()
                .map(|p| p["sessionId"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["older", id.as_str()]
        );
        assert!(client.inner.bindings.read(&id).await.unwrap().is_none());
        assert!(!client.conversation_exists(&id).await);
    }

    #[tokio::test]
    async fn a_bridge_that_goes_away_reports_every_watched_session_and_the_next_opening_loads_again()
     {
        let (client, leader, _dir) = client().await;
        let mut events = client.subscribe();
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let id = conversation.id.clone();

        leader.drop_bridge();
        let GrokRuntimeEvent::Unreachable {
            conversation_id, ..
        } = next_event(&mut events).await
        else {
            panic!("unreachable")
        };
        assert_eq!(conversation_id, id);
        assert!(client.watched_conversation(&id).await.is_none());

        client
            .open_conversation(&id)
            .await
            .expect("opened on the next bridge");
        assert_eq!(leader.requests("session/load").len(), 1);
        assert!(client.watched_conversation(&id).await.is_some());
    }

    #[tokio::test]
    async fn a_question_caffold_does_not_implement_is_refused_rather_than_left_blocking() {
        let (client, leader, _dir) = client().await;
        client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        leader
            .ask(3, "fs/read_text_file", json!({ "path": "/x" }))
            .await;
        let reply = leader.wait_for_notification("<response>").await;
        assert_eq!(reply["id"], 3);
        assert_eq!(reply["error"]["code"], -32601);
    }

    #[tokio::test]
    async fn sessions_carry_caffolds_tools_bound_to_the_task_and_a_new_task_is_told_to_name_itself()
    {
        let dir = tempfile::tempdir().unwrap();
        let (client, bridges) = GrokClient::mock(dir.path());
        let (leader, _memory) = scripted_leader(bridges);
        let bindings = GrokMcpBindings::new(McpSessionSigner::memory());
        client.attach_mcp(
            bindings.clone(),
            "http://127.0.0.1:1/api/grok/mcp".to_string(),
        );
        client.watch();
        let mut events = client.subscribe();
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let id = conversation.id.clone();

        let asked = leader.wait_for("session/new").await;
        let server = &asked["mcpServers"][0];
        assert_eq!(server["name"], "caffold");
        assert_eq!(server["type"], "http");
        assert_eq!(server["url"], "http://127.0.0.1:1/api/grok/mcp");
        assert_eq!(server["headers"][0]["name"], "x-caffold-mcp-binding");
        let token = server["headers"][0]["value"].as_str().unwrap();
        // The Task was named before the session was asked for, so the very
        // first `initialize` at Grok's address answers with the signed
        // session, and so does every later one while the session is open.
        for _ in 0..2 {
            let session = bindings.initialize_session(token).await.expect("a session");
            assert_eq!(
                bindings.authorize_session(token, &session).await,
                McpSessionAuthorization::Task(id.clone())
            );
        }
        let rules = asked["_meta"]["rules"].as_str().unwrap();
        assert!(rules.contains(".caffold/plans/current/PLAN.md"));
        assert!(rules.contains("/notes/<noteId>?beside=<otherNoteId>"));
        assert!(rules.contains("caffold__rename_current_task"));

        // Loaded again on the next bridge, the Task gets a fresh binding to
        // the same address and no naming rule: it is not new any more.
        leader.drop_bridge();
        let GrokRuntimeEvent::Unreachable { .. } = next_event(&mut events).await else {
            panic!("unreachable")
        };
        client.open_conversation(&id).await.expect("loaded again");
        let loaded = leader.wait_for("session/load").await;
        let again = loaded["mcpServers"][0]["headers"][0]["value"]
            .as_str()
            .unwrap();
        assert_ne!(again, token);
        assert!(
            bindings.initialize_session(token).await.is_none(),
            "the binding the lost bridge's session ran under is let go"
        );
        let session = bindings.initialize_session(again).await.expect("a session");
        assert_eq!(
            bindings.authorize_session(again, &session).await,
            McpSessionAuthorization::Task(id.clone())
        );
        assert!(loaded["_meta"].get("rules").is_none());
        assert_eq!(
            loaded["_meta"],
            json!({ "autoMode": false, "yoloMode": false })
        );

        client.close_conversation(&id).await.unwrap();
        assert!(
            bindings.initialize_session(again).await.is_none(),
            "a closed session's binding is let go too"
        );

        // A client that knows the Task only from its binding on disk — the
        // next process — loads it with a binding of its own.
        let (cold, bridges) = GrokClient::mock(dir.path());
        let (cold_leader, cold_memory) = scripted_leader(bridges);
        cold_memory
            .lock()
            .unwrap()
            .cwds
            .insert(id.clone(), CWD.to_string());
        cold.attach_mcp(
            bindings.clone(),
            "http://127.0.0.1:1/api/grok/mcp".to_string(),
        );
        cold.watch();
        cold.open_conversation(&id).await.expect("loaded cold");
        let loaded = cold_leader.wait_for("session/load").await;
        let cold_token = loaded["mcpServers"][0]["headers"][0]["value"]
            .as_str()
            .unwrap();
        let session = bindings
            .initialize_session(cold_token)
            .await
            .expect("a session");
        assert_eq!(
            bindings.authorize_session(cold_token, &session).await,
            McpSessionAuthorization::Task(id)
        );
        drop(leader);
    }

    fn stored(session_id: &str, event_id: &str, prompt_id: &str, update: Value) -> Value {
        json!({
            "timestamp": 1_789_197_957u64,
            "method": "session/update",
            "params": update_frame(session_id, event_id, prompt_id, update),
        })
    }

    /// The record of one turn as the leader keeps it, ended or not.
    fn stored_log(session_id: &str, prompt_id: &str, ended: bool) -> Value {
        let mut updates = vec![
            stored(
                session_id,
                "e-1",
                prompt_id,
                json!({ "sessionUpdate": "user_message_chunk", "content": { "type": "text", "text": "build it" } }),
            ),
            stored(
                session_id,
                "e-2",
                prompt_id,
                json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "working" } }),
            ),
        ];
        if ended {
            updates.push(stored(session_id, "e-3", prompt_id, json!({ "sessionUpdate": "turn_completed", "prompt_id": prompt_id, "stop_reason": "end_turn" })));
        }
        json!({ "updates": updates, "totalCount": updates.len(), "hasMore": false, "lastEventId": "e-3", "promptStarts": [0] })
    }

    async fn next_turn_ended(events: &mut broadcast::Receiver<GrokRuntimeEvent>) -> TurnState {
        loop {
            if let SessionEventKind::TurnEnded { turn } = next_session_event(events).await.kind {
                return turn;
            }
        }
    }

    /// A gap in observation, with the session running a turn of this
    /// process when the bridge went. Opening again reads the record: a turn
    /// the leader has ended is ended here from the record, one it has not is
    /// left running until the leader says otherwise, and no prompt is ever
    /// sent again on the Task's behalf.
    #[tokio::test]
    async fn after_a_gap_the_record_says_whether_the_turn_ended() {
        for ended_meanwhile in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let (client, bridges) = GrokClient::mock(dir.path());
            let (leader, memory) = scripted_leader(bridges);
            client.watch();
            let mut events = client.subscribe();
            let conversation = client
                .start_conversation(CWD, &GrokTurnOptions::default())
                .await
                .unwrap();
            let id = conversation.id.clone();
            let turn = client
                .start_turn(&id, CWD, "build it", &[], &GrokTurnOptions::default())
                .await
                .unwrap();
            leader.wait_for("session/prompt").await;
            for _ in 0..3 {
                next_session_event(&mut events).await;
            }
            leader
                .notify(
                    "session/update",
                    update_frame(&id, "e-2", &turn.id, json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "working" } })),
                )
                .await;
            next_session_event(&mut events).await;

            leader.drop_bridge();
            let GrokRuntimeEvent::Unreachable { .. } = next_event(&mut events).await else {
                panic!("unreachable")
            };
            memory
                .lock()
                .unwrap()
                .updates
                .insert(id.clone(), stored_log(&id, &turn.id, ended_meanwhile));

            client.open_conversation(&id).await.expect("opened again");
            assert_eq!(leader.requests("session/load").len(), 1);
            if ended_meanwhile {
                let ended = next_turn_ended(&mut events).await;
                assert_eq!(ended.id, turn.id);
                assert_eq!(ended.status, TurnStatus::Completed);
            } else {
                let still_running = client
                    .start_turn(&id, CWD, "next", &[], &GrokTurnOptions::default())
                    .await;
                assert!(
                    matches!(&still_running, Err(GrokError::Agent(message)) if message.contains("still running")),
                    "{still_running:?}"
                );
                leader
                    .notify(
                        "_x.ai/session_notification",
                        update_frame(&id, "e-3", &turn.id, json!({ "sessionUpdate": "turn_completed", "prompt_id": turn.id, "stop_reason": "end_turn" })),
                    )
                    .await;
                let ended = next_turn_ended(&mut events).await;
                assert_eq!(ended.id, turn.id);
            }
            assert_eq!(
                leader.requests("session/prompt").len(),
                1,
                "the interrupted prompt is not sent again"
            );

            client
                .start_turn(&id, CWD, "next", &[], &GrokTurnOptions::default())
                .await
                .expect("the Task takes the next turn");
            assert_eq!(
                client
                    .inner
                    .bindings
                    .read(&id)
                    .await
                    .unwrap()
                    .unwrap()
                    .current
                    .session_id,
                id
            );
        }
    }

    /// The leader itself was replaced under a running turn. The bridge stays;
    /// the session has to be opened again, and the prompt ends the way the
    /// leader ends it — with an error, which is a failed turn, not a gap.
    #[tokio::test]
    async fn a_replaced_leader_is_a_session_to_open_again_and_its_prompt_ends_failed() {
        let (client, leader, _dir) = client().await;
        let mut events = client.subscribe();
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        let id = conversation.id.clone();
        let turn = client
            .start_turn(&id, CWD, "hi", &[], &GrokTurnOptions::default())
            .await
            .unwrap();
        leader.wait_for("session/prompt").await;
        for _ in 0..3 {
            next_session_event(&mut events).await;
        }

        leader
            .notify("_x.ai/leader_reconnected", json!({ "sessionId": id }))
            .await;
        let GrokRuntimeEvent::Unreachable {
            conversation_id,
            message,
        } = next_event(&mut events).await
        else {
            panic!("unreachable")
        };
        assert_eq!(conversation_id, id);
        assert!(message.contains("leader was replaced"), "{message}");
        assert!(client.watched_conversation(&id).await.is_none());

        leader
            .refuse("session/prompt", -32603, "the leader restarted")
            .await;
        let ended = next_turn_ended(&mut events).await;
        assert_eq!(ended.id, turn.id);
        assert_eq!(ended.status, TurnStatus::Failed);

        client.open_conversation(&id).await.expect("opened again");
        assert_eq!(leader.requests("session/load").len(), 1);
        assert_eq!(leader.requests("session/prompt").len(), 1);
        assert!(client.watched_conversation(&id).await.is_some());
    }

    #[tokio::test]
    async fn renaming_reaches_the_leader_under_the_tasks_session() {
        let (client, leader, _dir) = client().await;
        let conversation = client
            .start_conversation(CWD, &GrokTurnOptions::default())
            .await
            .unwrap();
        client
            .rename_conversation(&conversation.id, "Grok bridge")
            .await
            .unwrap();
        let asked = leader.wait_for("_x.ai/session/rename").await;
        assert_eq!(asked["sessionId"], conversation.id);
        assert_eq!(asked["title"], "Grok bridge");

        assert!(
            client
                .rename_conversation("no-such-task", "x")
                .await
                .is_err(),
            "a Task without a binding cannot be renamed"
        );
    }
}
