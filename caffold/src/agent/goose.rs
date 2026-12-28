//! One Goose ACP child per Task. Goose owns the conversation and tool loop.
//! A Task UUID identifies the native session, whose local ID can be reused.

mod binding;
mod catalog;
mod fork;
mod installation;
mod probe;
mod protocol;
mod record;
mod runtime;
mod session;
mod settings;
mod tools;

use super::driver::{
    AgentError, AgentInstallation, Driver, ModelOption, OpenedConversation, PermissionModes,
    PromptImage, StartedConversation, StartedTurn, TurnOptions,
};
use super::history::RecordedPage;
use super::http_mcp::{TaskMcpBindings, caffold_tools_digest};
use super::runner::{RunnerClient, RunnerStatus};
use super::{
    AgentCommand, ApprovalDecision, ApprovalOutcome, ApprovalRequest, Conversation,
    ConversationItem, ItemKind, MessageContent, SessionEvent, ThreadStatus, TurnPage, TurnState,
};
use crate::agent::driver::{loaded_handoff_source, unknown_writer};
use crate::agent::role::{ConversationRole, bot_tools};
use binding::{Binding, Bindings};
use catalog::Catalog;
pub(crate) use catalog::{GooseStatus, Visibility};
pub(in crate::agent) use fork::Revision;
pub(crate) use fork::fork_source_id;
use installation::{Cli, InstallationStatus};
use record::Records;
use serde_json::{Value, json};
use session::{Environment, InputOperation, Session};
pub(super) use settings::GooseTurnOptions;
use settings::Selection;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};
use tokio::sync::{Mutex, RwLock, broadcast};
use uuid::Uuid;

#[derive(Clone)]
pub(crate) struct GooseClient {
    inner: Arc<Inner>,
}

struct Inner {
    data: PathBuf,
    runner: RunnerClient,
    bindings: Bindings,
    records: Records,
    events: broadcast::Sender<GooseRuntimeEvent>,
    sessions: Mutex<HashMap<String, Arc<Mutex<Slot>>>>,
    environment: OnceLock<Arc<Environment>>,
    bot_environment: OnceLock<Arc<Environment>>,
    mcp: OnceLock<TaskMcpBindings>,
    catalog: Mutex<Option<Catalog>>,
    refresh_job: Mutex<Option<catalog::Refresh>>,
    visibility: Mutex<()>,
    runtime_gate: RwLock<()>,
    cli: Cli,
}

#[derive(Default)]
struct Slot {
    session: Option<Arc<Session>>,
}

enum Creation<'a> {
    New(ConversationRole),
    Fork(&'a str),
}

/// Only the creation path may start a new native session. Only an explicit
/// model choice on a prompt may replace a selection lost from the catalog.
enum Open<'a> {
    New {
        cwd: &'a str,
        selection: &'a Selection,
        fork: Option<&'a str>,
    },
    Resume,
    Move(&'a str),
    Prompt(&'a GooseTurnOptions),
}

impl GooseClient {
    /// Whether `goose` is installed and fit to run, without starting an ACP
    /// process or asking about the account.
    pub(crate) async fn installation(&self) -> AgentInstallation {
        self.inner.cli.installation().await
    }

    #[cfg(test)]
    pub(crate) fn uninstalled() -> Self {
        Self::in_data_dir(
            &std::env::temp_dir().join(format!("caffold-goose-test-{}", Uuid::new_v4())),
        )
    }

    pub(crate) fn in_data_dir(data: &Path) -> Self {
        let data = data.join("goose");
        let (events, _) = broadcast::channel(1024);
        let bindings = Bindings::new(data.join("bindings"));
        let runner = RunnerClient::at_socket(data.join("runner.sock"));
        let cli = Cli {
            #[cfg(test)]
            executable: Some(data.join("bin/goose")),
        };
        Self {
            inner: Arc::new(Inner {
                runner,
                records: Records::from_environment(),
                data,
                bindings,
                events,
                sessions: Mutex::new(HashMap::new()),
                environment: OnceLock::new(),
                bot_environment: OnceLock::new(),
                mcp: OnceLock::new(),
                catalog: Mutex::new(None),
                refresh_job: Mutex::new(None),
                visibility: Mutex::new(()),
                runtime_gate: RwLock::new(()),
                cli,
            }),
        }
    }

    /// Serve Task sessions the Caffold MCP endpoint, whose `tools` are the
    /// list it answers `tools/list` with.
    pub(crate) fn attach_mcp(&self, bindings: TaskMcpBindings, endpoint: String, tools: &[Value]) {
        let _ = self.inner.mcp.set(bindings);
        let environment = Environment {
            runner: self.inner.runner.clone(),
            bindings: self.inner.bindings.clone(),
            records: self.inner.records.clone(),
            events: self.inner.events.clone(),
            mcp_endpoint: endpoint,
            caffold_tools_digest: Some(caffold_tools_digest(tools)),
        };
        let _ = self.inner.bot_environment.set(Arc::new(Environment {
            caffold_tools_digest: Some(caffold_tools_digest(&bot_tools(tools))),
            ..environment.clone()
        }));
        let _ = self.inner.environment.set(Arc::new(environment));
    }

    pub(crate) fn subscribe(&self) -> broadcast::Receiver<GooseRuntimeEvent> {
        self.inner.events.subscribe()
    }

    pub(crate) fn driver(&self) -> Driver {
        Driver::Goose(self.clone())
    }

    pub(crate) async fn live_conversations(&self) -> Vec<String> {
        self.inner.runner.live_sessions().await
    }

    pub(crate) async fn has_unobserved_writer(&self, task: &str) -> Result<bool, GooseError> {
        Ok(self
            .inner
            .runner
            .checked_live_sessions()
            .await
            .map_err(|error| GooseError::Unreachable(error.to_string()))?
            .iter()
            .any(|id| id == task))
    }

    /// A closed Task retains its effective workspace independently of the
    /// native session's recorded cwd. No ACP child is loaded to record it.
    pub(crate) async fn retain_closed_directory(
        &self,
        task: &str,
        cwd: &str,
    ) -> Result<(), GooseError> {
        let slot = self.slot(task).await?;
        let slot = slot.lock().await;
        if slot.session.is_some() || self.has_unobserved_writer(task).await? {
            return Err(GooseError::InputBusy);
        }
        let mut binding = self.binding(task).await?;
        binding.cwd = cwd.to_string();
        self.inner.bindings.write(&binding)
    }

    /// Backend shutdown releases observation only. The runner owns its children.
    pub(crate) async fn stop(&self) {
        for slot in self.inner.sessions.lock().await.values() {
            let mut slot = slot.lock().await;
            if let Some(session) = slot.session.take() {
                session.retire().await;
            }
        }
        self.inner.runner.disconnect().await;
    }

    async fn slot(&self, task: &str) -> Result<Arc<Mutex<Slot>>, GooseError> {
        record::validate_session(task)?;
        Ok(self
            .inner
            .sessions
            .lock()
            .await
            .entry(task.into())
            .or_default()
            .clone())
    }

    async fn binding(&self, task: &str) -> Result<Binding, GooseError> {
        let bindings = self.inner.bindings.clone();
        let task = task.to_string();
        tokio::task::spawn_blocking(move || bindings.read(&task))
            .await
            .map_err(|e| GooseError::Binding(e.to_string()))??
            .ok_or_else(|| GooseError::ConversationGone("Task has no Goose binding".into()))
    }

    async fn open(&self, task: &str, request: Open<'_>) -> Result<Arc<Session>, GooseError> {
        let _runtime = self.runtime_access()?;
        let slot = self.slot(task).await?;
        let mut slot = slot.lock().await;

        if let Some(session) = &slot.session {
            if session.ready().await {
                return Ok(session.clone());
            }
            if session.requires_new_child().await {
                session.close().await?;
            }
            session.retire().await;
        }
        slot.session.take();

        let catalog = self.catalog().await?;
        let (binding, cwd, selection, fork) = match request {
            Open::New {
                cwd,
                selection,
                fork,
            } => (None, cwd.to_owned(), selection.clone(), fork),
            Open::Resume | Open::Move(_) | Open::Prompt(_) => {
                let binding = self.binding(task).await?;
                let cwd = match request {
                    Open::Move(cwd) => cwd.to_owned(),
                    _ => binding.cwd.clone(),
                };
                // Check ownership even when a new pair was explicitly chosen.
                // Goose can persist its fallback as soon as load begins.
                let saved = self.read_snapshot(task, None, 1).await?.selection;
                let selection = match request {
                    Open::Prompt(options) if !catalog.contains(&saved) => options
                        .selection
                        .clone()
                        .ok_or_else(settings::unavailable)?,
                    _ => saved,
                };
                (Some(binding), cwd, selection, None)
            }
        };
        let reconstructed = binding.is_some();
        if !catalog.contains(&selection) {
            return Err(settings::unavailable());
        }
        if !Path::new(&cwd).is_absolute() {
            return Err(GooseError::Binding(
                "Task directory must be absolute".into(),
            ));
        }

        let mcp = self
            .inner
            .mcp
            .get()
            .ok_or_else(|| GooseError::Unreachable("Caffold MCP is not attached".into()))?;
        let environment = if mcp.bots.role(task) == ConversationRole::Bot {
            &self.inner.bot_environment
        } else {
            &self.inner.environment
        }
        .get()
        .ok_or_else(|| GooseError::Unreachable("Caffold MCP is not attached".into()))?
        .clone();
        let executable = self.inner.cli.executable().await?;
        let spawn = caffold_runner::protocol::SpawnRequest {
            argv: vec![executable.display().to_string(), "acp".into()],
            cwd: cwd.clone(),
            env: selection.environment(),
        };
        let token = if let Some(binding) = &binding {
            mcp.restore(&binding.mcp_binding, task)
                .map_err(GooseError::Binding)?;
            binding.mcp_binding.clone()
        } else {
            mcp.bind(task)
        };

        let result = async {
            let session = match Session::attach(
                task.into(),
                binding.clone(),
                token.clone(),
                spawn.clone(),
                environment.clone(),
            )
            .await
            {
                Ok(session) => session,
                Err(GooseError::NativeEnded(_)) if reconstructed => {
                    self.inner
                        .runner
                        .close_recoverable(task)
                        .await
                        .map_err(|e| GooseError::Unreachable(e.to_string()))?;
                    Session::attach(task.into(), binding, token.clone(), spawn, environment).await?
                }
                Err(error) => return Err(error),
            };
            mcp.restore(&session.mcp_binding().await, task)
                .map_err(GooseError::Binding)?;
            slot.session = Some(session.clone());
            session.prepare(&cwd, fork).await?;
            let actual = Selection::current(&session.options().await)?;
            if actual != selection {
                session.close_idle().await?;
                return Err(GooseError::Protocol(
                    "Goose changed the selected provider or model. Select a model again.".into(),
                ));
            }
            let baseline = self.read_snapshot(task, None, 8).await?;
            session.continue_prompt().await?;
            session
                .publish_opened(reconstructed.then_some(baseline.page))
                .await;
            Ok(session)
        }
        .await;
        if result.is_err() && !reconstructed {
            mcp.release(&token);
        }
        result
    }

    async fn current(&self, task: &str) -> Result<Arc<Session>, GooseError> {
        self.slot(task)
            .await?
            .lock()
            .await
            .session
            .clone()
            .ok_or_else(|| GooseError::Unreachable("open this Task before controlling it".into()))
    }

    pub(super) async fn start_conversation_for(
        &self,
        role: ConversationRole,
        cwd: &str,
        options: &GooseTurnOptions,
    ) -> Result<StartedConversation, GooseError> {
        let (started, _) = self.create(Creation::New(role), cwd, options).await?;
        Ok(started)
    }

    async fn create(
        &self,
        creation: Creation<'_>,
        cwd: &str,
        options: &GooseTurnOptions,
    ) -> Result<(StartedConversation, TurnPage), GooseError> {
        let task = Uuid::new_v4().to_string();
        let fork = match creation {
            Creation::New(role) => {
                if role == ConversationRole::Bot
                    && let Some(mcp) = self.inner.mcp.get()
                {
                    mcp.bots.register(&task);
                }
                None
            }
            Creation::Fork(source) => Some(source),
        };

        let result = async {
            let selection = self.selection_for_start(options).await?;
            let session = self
                .open(
                    &task,
                    Open::New {
                        cwd,
                        selection: &selection,
                        fork,
                    },
                )
                .await?;
            let settings = self.apply_options(&session, options).await?;
            let snapshot = self.read_snapshot(&task, None, 8).await?;
            let conversation = snapshot.conversation(&task, cwd, ThreadStatus::Idle);
            Ok((
                StartedConversation {
                    conversation,
                    settings,
                },
                snapshot.page,
            ))
        }
        .await;

        if result.is_err() {
            self.forget_role(&task);
            self.erase(&task).await?;
        }
        result
    }

    pub(super) async fn initialize_conversation(
        &self,
        task: &str,
        name: &str,
    ) -> Result<Option<TurnPage>, AgentError> {
        if let Err(error) = self.rename(task, name).await {
            self.forget_role(task);
            if let Err(cleanup) = self.erase(task).await {
                tracing::warn!(%cleanup, "Could not clean up an unclaimed Goose session");
            }
            return Err(error.into());
        }
        Ok(None)
    }

    pub(super) async fn rename(&self, task: &str, name: &str) -> Result<(), GooseError> {
        self.current(task).await?.rename(name).await
    }

    pub(super) async fn rename_failed(&self, task: &str, previous: &str, error: String) -> String {
        if let Err(rollback) = self.rename(task, previous).await {
            tracing::warn!(%rollback, "Could not restore the Goose session title");
        }
        format!("Caffold renamed the Goose session but could not persist the Task name: {error}")
    }

    pub(super) async fn commands_of(&self, task: &str) -> Vec<AgentCommand> {
        match self.current(task).await {
            Ok(session) => session.commands().await,
            Err(_) => Vec::new(),
        }
    }

    pub(crate) async fn open_conversation(
        &self,
        task: &str,
        with_turns: bool,
    ) -> Result<OpenedConversation, GooseError> {
        // Opening a view must not replay pending work. Only a surviving
        // child needs an observer. Cold load is deferred to the next input.
        if !self.has_unobserved_writer(task).await? {
            let binding = self.binding(task).await?;
            let snapshot = self.read_snapshot(task, None, 8).await?;
            let conversation = snapshot.conversation(task, &binding.cwd, ThreadStatus::Idle);
            return Ok(OpenedConversation {
                cwd: binding.cwd,
                conversation,
                settings: snapshot.settings(),
                turns_page: with_turns.then_some(snapshot.page),
            });
        }
        let session = self.open(task, Open::Resume).await?;
        let observation = session.observation().await;
        let conversation = self
            .read_conversation(
                task,
                observation.activity.unwrap_or(ThreadStatus::NotLoaded),
            )
            .await?;
        let turns_page = if with_turns {
            Some(self.read_turns(task, None, 8).await?)
        } else {
            None
        };
        Ok(OpenedConversation {
            cwd: conversation.cwd.clone(),
            conversation,
            turns_page,
            settings: self.settings_of(task).await?,
        })
    }

    /// Reload a session whose child loaded another Caffold tool list than the
    /// one served now. The child keeps the list it loaded, so this replaces the
    /// child the way a permission change does, without a closed event.
    pub(crate) async fn refresh_stale_caffold_tools(&self, task: &str) -> Result<(), GooseError> {
        let session = self.open(task, Open::Resume).await?;
        if session.caffold_tools_current().await {
            return Ok(());
        }

        self.close_session(task, true).await?;
        self.open(task, Open::Resume).await?;
        Ok(())
    }

    pub(super) async fn start_turn(
        &self,
        task: &str,
        cwd: &str,
        text: &str,
        images: &[PromptImage],
        options: &GooseTurnOptions,
    ) -> Result<StartedTurn, GooseError> {
        let (session, baseline) = async {
            let mut session = self.open(task, Open::Prompt(options)).await?;
            if session.binding().await?.cwd != cwd {
                self.move_directory(task, cwd).await?;
                session = self.open(task, Open::Prompt(options)).await?;
            }
            let baseline = self.read_snapshot(task, None, 8).await?;
            Ok::<_, GooseError>((session, baseline))
        }
        .await
        .map_err(input_rejected)?;

        let reservation = session.reserve().await.map_err(input_rejected)?;
        let prepared = async {
            let applied = self.apply_options(&session, options).await?;
            let (content, display) = prompt_content(text, images).await?;
            Ok::<_, GooseError>((applied, content, display))
        }
        .await;
        let (applied, content, display) = match prepared {
            Ok(prepared) => prepared,
            Err(error) => {
                session.release_reservation(reservation).await;
                return Err(input_rejected(error));
            }
        };

        match session
            .prompt(reservation, content, text, display, baseline)
            .await
        {
            Ok(turn) => Ok(StartedTurn {
                user_message: turn.items[0].clone(),
                turn: TurnState::from(&turn),
                applied,
            }),
            Err(error @ GooseError::DispatchUnknown(_)) => Err(error),
            Err(error) => {
                session.release_reservation(reservation).await;
                Err(input_rejected(error))
            }
        }
    }

    pub(crate) async fn steer_turn(
        &self,
        task: &str,
        turn: &str,
        text: &str,
        images: &[PromptImage],
    ) -> Result<ConversationItem, GooseError> {
        let session = self.open(task, Open::Resume).await?;
        let (content, display) = prompt_content(text, images).await?;
        session.steer(turn, content, text, display).await
    }

    pub(crate) async fn interrupt(&self, task: &str) -> Result<(), GooseError> {
        self.current(task).await?.interrupt().await
    }

    pub(crate) async fn working_directory(&self, task: &str) -> Result<String, GooseError> {
        Ok(self.binding(task).await?.cwd)
    }

    pub(crate) async fn reviewed_permissions(&self, task: &str) -> Result<bool, GooseError> {
        Ok(self.current(task).await?.reviewed().await)
    }

    pub(crate) async fn resolve_approval(
        &self,
        task: &str,
        approval: &str,
        decision: ApprovalDecision,
    ) -> Result<(), GooseError> {
        self.current(task).await?.resolve(approval, decision).await
    }

    pub(crate) async fn read_turns(
        &self,
        task: &str,
        before: Option<&str>,
        limit: usize,
    ) -> Result<TurnPage, GooseError> {
        if let Ok(session) = self.current(task).await
            && let Some(page) = session.live_page(before, limit).await?
        {
            return Ok(page);
        }
        Ok(self.read_snapshot(task, before, limit).await?.page)
    }

    pub(crate) async fn read_recorded_history(
        &self,
        task: &str,
        before: Option<&str>,
    ) -> Result<RecordedPage, GooseError> {
        let binding = self.binding(task).await?;
        let page = self.read_snapshot(task, before, 1).await?.page;
        let after = self.binding(task).await?;
        if binding.native_id != after.native_id || binding.cwd != after.cwd {
            return Err(GooseError::Binding(
                "The history source changed while it was read.".into(),
            ));
        }
        Ok(RecordedPage {
            identity: format!("goose:{}:{}", binding.native_id, binding.cwd),
            page,
            warnings: Vec::new(),
        })
    }

    async fn read_snapshot(
        &self,
        task: &str,
        before: Option<&str>,
        limit: usize,
    ) -> Result<record::Snapshot, GooseError> {
        let binding = self.binding(task).await?;
        let records = self.inner.records.clone();
        let before = before.map(str::to_string);
        tokio::task::spawn_blocking(move || records.read(&binding, before.as_deref(), limit))
            .await
            .map_err(|e| GooseError::Record(e.to_string()))?
    }

    async fn read_conversation(
        &self,
        task: &str,
        status: ThreadStatus,
    ) -> Result<Conversation, GooseError> {
        let binding = self.binding(task).await?;
        let snapshot = self.read_snapshot(task, None, 8).await?;
        let mut conversation = snapshot.conversation(task, &binding.cwd, status);

        if let Ok(session) = self.current(task).await
            && let Some(page) = session.live_page(None, 8).await?
        {
            conversation.turns = page.turns;
            if let Some(turn) = conversation.turns.first() {
                conversation.updated_at_ms = turn
                    .completed_at_ms
                    .or(turn.started_at_ms)
                    .unwrap_or(conversation.updated_at_ms);
                if let Some(ItemKind::UserMessage { text, .. }) =
                    turn.items.first().map(|item| &item.kind)
                {
                    conversation.preview = text.clone();
                }
            }
        }
        Ok(conversation)
    }

    pub(crate) async fn describe(&self, task: &str) -> Result<Option<Conversation>, GooseError> {
        let status = match self.current(task).await {
            Ok(session) => session
                .observation()
                .await
                .activity
                .unwrap_or(ThreadStatus::NotLoaded),
            Err(_) => return Ok(None),
        };
        self.read_conversation(task, status).await.map(Some)
    }

    pub(crate) async fn conversation_exists(&self, task: &str) -> Result<bool, GooseError> {
        match self.read_snapshot(task, None, 1).await {
            Ok(_) => Ok(true),
            Err(GooseError::ConversationGone(_)) => Ok(false),
            Err(e) => Err(e),
        }
    }

    pub(in crate::agent) async fn handoff_source(
        &self,
        task: &str,
    ) -> Result<Option<Conversation>, AgentError> {
        match self.describe(task).await? {
            Some(source) => loaded_handoff_source(source),
            None if self.has_unobserved_writer(task).await? => Err(unknown_writer()),
            None => Ok(None),
        }
    }

    pub(in crate::agent) async fn release_for_handoff(
        &self,
        task: &str,
        cwd: &str,
    ) -> Result<(), AgentError> {
        self.close_conversation(task).await?;

        self.retain_closed_directory(task, cwd).await?;
        Ok(())
    }

    pub(super) fn forget_role(&self, id: &str) {
        if let Some(mcp) = self.inner.mcp.get() {
            mcp.bots.forget(id);
        }
    }

    pub(crate) async fn close_conversation(&self, task: &str) -> Result<(), GooseError> {
        self.close_session(task, false).await
    }

    async fn close_session(&self, task: &str, idle: bool) -> Result<(), GooseError> {
        let _runtime = self.runtime_access()?;
        let slot = self.slot(task).await?;
        let mut slot = slot.lock().await;
        if let Some(session) = &slot.session {
            if idle {
                session.close_idle().await?;
            } else {
                session.close().await?;
            }
            session.retire().await;
        } else {
            self.inner
                .runner
                .close_recoverable(task)
                .await
                .map_err(|e| GooseError::Unreachable(e.to_string()))?;
        }
        slot.session.take();
        Ok(())
    }

    pub(crate) async fn move_directory(
        &self,
        task: &str,
        cwd: &str,
    ) -> Result<Conversation, GooseError> {
        // A cold attachment can no longer spawn under the previous folder.
        // Require the existing binding before passing a directory to open.
        self.binding(task).await?;
        let session = self.open(task, Open::Move(cwd)).await?;
        if session.observation().await.operation != InputOperation::Idle {
            return Err(GooseError::InputBusy);
        }

        let session = if self.binding(task).await?.cwd == cwd {
            session
        } else {
            self.close_session(task, true).await?;
            self.open(task, Open::Move(cwd)).await?
        };

        self.read_conversation(
            task,
            session
                .observation()
                .await
                .activity
                .unwrap_or(ThreadStatus::NotLoaded),
        )
        .await
    }

    pub(crate) async fn erase_contents(&self, task: &str) -> Result<(), GooseError> {
        self.close_conversation(task).await?;
        let binding = match self.binding(task).await {
            Ok(binding) => binding,
            Err(GooseError::ConversationGone(_)) => return Ok(()),
            Err(error) => return Err(error),
        };
        let mut probe = self.probe().await?;
        match self.read_snapshot(task, None, 1).await {
            Ok(_) => {
                probe
                    .call("session/delete", json!({"sessionId":binding.native_id}))
                    .await?;
                Ok(())
            }
            Err(GooseError::ConversationGone(_)) => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub(crate) async fn forget_erased_binding(&self, task: &str) -> Result<(), GooseError> {
        let binding = match self.binding(task).await {
            Ok(binding) => binding,
            Err(GooseError::ConversationGone(_)) => {
                self.inner.sessions.lock().await.remove(task);
                return Ok(());
            }
            Err(error) => return Err(error),
        };
        let bindings = self.inner.bindings.clone();
        let task_id = task.to_string();
        tokio::task::spawn_blocking(move || bindings.remove(&task_id))
            .await
            .map_err(|e| GooseError::Binding(e.to_string()))??;
        self.inner.sessions.lock().await.remove(task);
        if let Some(mcp) = self.inner.mcp.get() {
            mcp.release(&binding.mcp_binding);
        }
        Ok(())
    }

    pub(crate) async fn erase(&self, task: &str) -> Result<(), GooseError> {
        self.erase_contents(task).await?;
        self.forget_erased_binding(task).await
    }
}

#[derive(Debug, Clone)]
pub(crate) enum GooseRuntimeEvent {
    Session(Box<SessionEvent>),
    Closed {
        conversation_id: String,
    },
    RecordChanged {
        conversation_id: String,
    },
    Approval {
        conversation_id: String,
        request: Box<ApprovalRequest>,
    },
    ApprovalEnded {
        conversation_id: String,
        approval_id: String,
        outcome: ApprovalOutcome,
    },
    Unreachable {
        conversation_id: String,
        message: String,
    },
}

#[derive(Debug, Clone, thiserror::Error)]
pub(crate) enum GooseError {
    #[error("Goose did not accept this input: {0}")]
    InputRejected(String),
    #[error(
        "Install Goose CLI {} or newer and make goose available on PATH",
        installation::MINIMUM_VERSION
    )]
    NotInstalled,
    #[error("Goose installation error: {0}")]
    Installation(String),
    #[error("Goose is unavailable: {0}")]
    Unreachable(String),
    #[error("Goose process ended: {0}")]
    NativeEnded(String),
    #[error("Goose protocol error: {0}")]
    Protocol(String),
    #[error("Goose record error: {0}")]
    Record(String),
    #[error("Goose conversation is unavailable: {0}")]
    ConversationGone(String),
    #[error("Goose RPC {code}: {message}")]
    Rpc { code: i64, message: String },
    #[error("Goose cannot accept this input while starting or stopping")]
    InputBusy,
    #[error("The Goose turn has ended")]
    InputGone,
    #[error("Goose input acceptance is unknown: {0}")]
    DispatchUnknown(String),
    #[error("Goose binding error: {0}")]
    Binding(String),
}

impl From<GooseError> for AgentError {
    fn from(error: GooseError) -> Self {
        match error {
            GooseError::InputRejected(message) => Self::Failed(message),
            GooseError::ConversationGone(message) => Self::ConversationGone(message),
            GooseError::InputGone => Self::TurnGone("The Goose turn has ended".into()),
            GooseError::InputBusy => {
                Self::TurnRunning("Goose already has an unresolved input request".into())
            }
            GooseError::Unreachable(message) | GooseError::NativeEnded(message) => {
                Self::Unreachable(message)
            }
            GooseError::DispatchUnknown(message) => Self::Unreachable(message),
            other => Self::Failed(other.to_string()),
        }
    }
}

async fn prompt_content(
    text: &str,
    images: &[PromptImage],
) -> Result<(Value, Vec<MessageContent>), GooseError> {
    use base64::Engine as _;
    let mut content = Vec::new();
    let mut display = Vec::new();
    if !text.is_empty() {
        content.push(json!({"type": "text", "text": text}));
        display.push(MessageContent::Text { text: text.into() });
    }
    for image in images {
        let bytes = tokio::fs::read(&image.path).await.map_err(|error| {
            GooseError::InputRejected(format!("could not read prompt image: {error}"))
        })?;
        content.push(json!({
            "type": "image",
            "mimeType": image.media_type,
            "data": base64::engine::general_purpose::STANDARD.encode(bytes)
        }));
        display.push(MessageContent::LocalImage {
            path: image.path.clone(),
        });
    }
    Ok((Value::Array(content), display))
}

fn input_rejected(error: GooseError) -> GooseError {
    match error {
        GooseError::InputBusy | GooseError::InputGone | GooseError::DispatchUnknown(_) => error,
        other => GooseError::InputRejected(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn images_cross_acp_as_bytes_while_the_display_keeps_the_local_path() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("image.png");
        std::fs::write(&path, b"test").unwrap();
        let image = PromptImage {
            path: path.display().to_string(),
            media_type: "image/png",
        };
        let (content, display) = prompt_content("", std::slice::from_ref(&image))
            .await
            .unwrap();
        assert_eq!(
            content,
            json!([{"type":"image","mimeType":"image/png","data":"dGVzdA=="}])
        );
        assert!(matches!(&display[..],[MessageContent::LocalImage{path}] if path==&image.path));
        std::fs::remove_file(path).unwrap();
        assert!(prompt_content("no partial send", &[image]).await.is_err());
    }
}
