//! Session identities, subscriptions and drive ownership. Creating an empty
//! conversation deliberately does not submit a turn.

use super::ConversationRole;
use super::{
    AgentError, Binding, Connection, MuseClient, MuseEvent, Result, Subscription, View, Watch,
    command_id, failed, field,
    settings::{ASK, explicit_model, profile, session_options},
};
use crate::agent::{
    Conversation, OpenedConversation, SessionEvent, TurnOptions,
    driver::StartedConversation,
    fork::{ForkRevision, ForkSource, ForkSourceId, ForkedConversation},
    muse::Revision,
};
use serde_json::{Value, json};
use std::{path::Path, sync::Arc, time::Duration};
use tokio::{sync::oneshot, time::timeout};

impl MuseClient {
    pub(crate) fn invalidate_subscriptions(&self) {
        let lost = std::mem::take(&mut *self.sessions());
        for (_, sub) in lost {
            self.emit(MuseEvent::Lost(sub.task))
        }
    }

    fn watch(&self, b: &Binding, generation: u64) {
        self.sessions().insert(
            b.native_id.clone(),
            Subscription {
                task: b.task_id.clone(),
                generation,
                state: Watch::Opening(Vec::new()),
                leave: None,
            },
        );
    }

    fn unwatch(&self, b: &Binding, generation: u64) -> Option<Subscription> {
        let mut sessions = self.sessions();
        if sessions.get(&b.native_id)?.generation != generation {
            return None;
        }

        sessions.remove(&b.native_id)
    }

    pub(crate) async fn start_conversation_for(
        &self,
        role: ConversationRole,
        cwd: &str,
        options: &TurnOptions,
    ) -> Result<StartedConversation> {
        let c = self.connection().await?;
        c.require_trust()?;

        let task = command_id();
        let tools = self.tools()?;
        if role == ConversationRole::Bot {
            tools.bindings.bots.register(&task);
        }
        let key = tools.bindings.bind(&task);
        let result = self.create(&c, &task, cwd, options, &key).await;
        if result.is_err() {
            tools.bindings.bots.forget(&task);
            tools.bindings.release(&key);
        }

        result
    }

    async fn create(
        &self,
        c: &Arc<Connection>,
        task: &str,
        cwd: &str,
        options: &TurnOptions,
        key: &str,
    ) -> Result<StartedConversation> {
        let root = working_root(cwd)?;
        let mode = profile(options.permission_mode.as_deref().unwrap_or(ASK));
        let tools = self.tools()?;
        let mut params = json!({
            "sessionId": task,
            "commandId": command_id(),
            "workspaceRoot": root,
            "permissionProfile": mode,
            "config": tools.config(task, key, true),
            "limits": { "workspaceTrusted": true },
        });

        if let Some(id) = explicit_model(options) {
            params["modelId"] = json!(id);
        }

        let reply = c.call("session/start", params).await?;
        let s = &reply["session"];
        if field(s, "sessionId")? != task
            || s["workspaceRoot"] != root
            || s["permissionState"]["profileId"] != mode
        {
            return Err(failed(
                "Muse did not confirm the requested Task, directory or permission profile.",
            ));
        }

        if explicit_model(options).is_some_and(|id| s["modelId"] != id) {
            return Err(failed("Muse did not start with the requested model."));
        }
        check_limits(s)?;

        let settings = session_options(options, s);
        let (log, directory) = c.session_log(s)?;
        let binding = Binding {
            erasing: false,
            directory,
            version: 1,
            task_id: task.into(),
            native_id: task.into(),
            cwd: cwd.into(),
            mcp_binding: key.into(),
            settings: settings.clone(),
            first_attempted: false,
            log,
            endpoint: tools.url.clone(),
            tools_digest: tools.catalog(task).digest.clone(),
        };

        self.bindings()?.write(&binding)?;

        let conversation = binding.conversation(s)?;
        let mut view = View::new(task);
        view.watch_background(self, c, task, false);
        self.sessions().insert(
            task.to_string(),
            Subscription {
                task: task.into(),
                generation: c.generation,
                state: Watch::Live(Box::new(view)),
                leave: None,
            },
        );

        Ok(StartedConversation {
            conversation,
            settings,
        })
    }

    pub(crate) async fn open_conversation(
        &self,
        task: &str,
        with_turns: bool,
    ) -> Result<OpenedConversation> {
        let mut binding = self.binding(task)?;
        let c = self.connection().await?;
        c.require_trust()?;

        if binding.erasing {
            return Err(AgentError::Held("This Muse Task is being deleted.".into()));
        }
        if binding.endpoint != self.tools()?.url {
            return Err(AgentError::Held(
                "Muse is bound to a different Caffold address.".into(),
            ));
        }

        self.restore_binding(task)?;
        let mut workspace = None;
        let loaded = match c.read(&binding, false).await {
            Err(AgentError::ConversationGone(_))
                if !binding.first_attempted
                    && binding.native_id == task
                    && !binding.log.try_exists().map_err(failed)? =>
            {
                // Empty sessions can be collected at daemon startup. A start
                // with a fixed id cannot replace an existing session.
                self.create(
                    &c,
                    task,
                    &binding.cwd,
                    &binding.settings,
                    &binding.mcp_binding,
                )
                .await?;
                binding = self.binding(task)?;
                true
            }
            other => {
                let body = other?;
                workspace = body["session"]["workspaceRoot"].as_str().map(str::to_owned);
                body["session"]["status"] != "notLoaded"
            }
        };

        // Changing MCP servers on a loaded runtime is rejected. Reattach
        // with its current tools until the next idle prompt can reload them.
        let tools = self.tools()?;
        let config = (!loaded || binding.tools_digest == tools.catalog(task).digest)
            .then(|| tools.config(task, &binding.mcp_binding, !binding.first_attempted));

        self.resume_subscription(&c, &binding, with_turns, config, workspace.as_deref())
            .await
    }

    // Muse loads HTTP MCP definitions when it loads the session. Keep the
    // signed Task binding registered throughout the release and resume.
    pub(super) async fn reload_tool_session(&self, c: &Arc<Connection>, b: &Binding) -> Result<()> {
        c.require_trust()?;
        self.restore_binding(&b.task_id)?;
        self.leave(c, b).await?;

        let config = self
            .tools()?
            .config(&b.task_id, &b.mcp_binding, !b.first_attempted);
        let metadata = c.read(b, false).await?;
        let workspace = metadata["session"]["workspaceRoot"].as_str();
        if let Err(error) = self
            .resume_subscription(c, b, false, Some(config), workspace)
            .await
        {
            self.emit(MuseEvent::Lost(b.task_id.clone()));
            return Err(error);
        }

        Ok(())
    }

    async fn resume_subscription(
        &self,
        c: &Arc<Connection>,
        binding: &Binding,
        with_turns: bool,
        config: Option<Value>,
        workspace: Option<&str>,
    ) -> Result<OpenedConversation> {
        let mut params = json!({
            "sessionId": binding.native_id,
            "commandId": command_id(),
            "excludeItems": false,
            "history": "snapshot",
        });

        if let Some(config) = config {
            params["config"] = config;
        }

        self.watch(binding, c.generation);
        let result = self.resume(c, binding, with_turns, params, workspace).await;
        if result.is_err() {
            self.unwatch(binding, c.generation);
        }

        result
    }

    async fn resume(
        &self,
        c: &Arc<Connection>,
        b: &Binding,
        with_turns: bool,
        params: Value,
        workspace: Option<&str>,
    ) -> Result<OpenedConversation> {
        let task = &b.task_id;
        let body = {
            let _directory = if let Some(original) = workspace
                && self.tools()?.bindings.bots.role(task) == ConversationRole::Bot
            {
                self.bindings()?
                    .resume_directory(Path::new(original), Path::new(&b.cwd))?
            } else {
                None
            };

            c.call("session/resume", params).await?
        };

        let s = &body["session"];
        b.verify(s)?;
        check_limits(s)?;

        // A second client may have changed the native profile. Preserve
        // Caffold review only while the matching native mode is still active.
        let native_mode = field(&s["permissionState"], "profileId")?;
        let permission = b
            .settings
            .permission_mode
            .as_deref()
            .filter(|mode| profile(mode) == native_mode)
            .unwrap_or(native_mode);

        let mut view = c.resume_history(task, &body).await?;
        let pending = c
            .call("approval/listPending", json!({"sessionId": b.native_id}))
            .await?;
        for p in pending["approvals"]
            .as_array()
            .ok_or_else(|| failed("Missing Muse pending approvals."))?
        {
            view.request(self, p)?
        }

        for input in pending["userInputs"]
            .as_array()
            .ok_or_else(|| failed("Missing Muse pending questions."))?
        {
            self.clarify(c.generation, input)
        }

        let mut conversation = b.conversation(s)?;
        conversation.background_work = super::background::session_work(c.background_work(s).await?);
        view.watch_background(
            self,
            c,
            &b.native_id,
            conversation.background_work.is_active(),
        );

        let mut sessions = self.sessions();
        let sub = sessions
            .get_mut(&b.native_id)
            .filter(|s| s.generation == c.generation)
            .ok_or_else(|| failed("Muse disconnected while opening."))?;
        self.emit(MuseEvent::Session(Box::new(SessionEvent {
            thread_id: task.clone(),
            kind: view.context_event(),
        })));

        if let Watch::Opening(buffer) = &sub.state {
            for (method, p) in buffer {
                view.event(self, method, p)?
            }
        }

        self.emit(MuseEvent::Pending(
            task.clone(),
            view.pending.values().map(|p| p.request.clone()).collect(),
        ));

        // MSP already returned a snapshot. Even a prompt-first resume needs
        // its page or the first live turn becomes the entire visible history.
        let turns_page = view.page(None, 4)?;
        if with_turns {
            conversation.turns = turns_page.turns.iter().rev().cloned().collect()
        }
        sub.state = Watch::Live(Box::new(view));

        let settings = TurnOptions {
            model: session_options(&b.settings, s).model,
            effort: b.settings.effort.clone(),
            permission_mode: Some(permission.into()),
            ..TurnOptions::default()
        };

        Ok(OpenedConversation {
            conversation,
            turns_page: Some(turns_page),
            cwd: b.cwd.clone(),
            settings,
        })
    }

    pub(crate) async fn rename(&self, task: &str, name: &str) -> Result<()> {
        let b = self.binding(task)?;
        let connection = self.connection().await?;
        if !connection.can_rename {
            return Ok(());
        }

        connection
            .call(
                "session/rename",
                json!({"sessionId": b.native_id, "commandId": command_id(), "name": name}),
            )
            .await?;

        Ok(())
    }

    pub(crate) async fn close_conversation(&self, task: &str) -> Result<()> {
        let b = self.binding(task)?;
        let c = self.connection().await?;
        let result = c.read(&b, false).await;
        match result {
            Err(AgentError::ConversationGone(_)) => {}
            Ok(s) if s["session"]["status"] == "notLoaded" => {}
            Ok(s)
                if s["session"]["status"] == "idle"
                    && !c.background_work(&s["session"]).await? =>
            {
                self.leave(&c, &b).await?
            }

            Ok(_) => {
                return Err(AgentError::Held(
                    "The Muse session is still running.".into(),
                ));
            }

            Err(error) => return Err(error),
        }

        self.sessions().remove(&b.native_id);
        self.tools()?.bindings.release(&b.mcp_binding);
        self.emit(MuseEvent::Pending(task.into(), vec![]));

        Ok(())
    }

    async fn leave(&self, c: &Connection, b: &Binding) -> Result<()> {
        let cmd = command_id();
        let (tx, rx) = oneshot::channel();
        if !self.sessions().contains_key(&b.native_id) {
            self.watch(b, c.generation)
        }
        {
            let mut sessions = self.sessions();

            let sub = sessions
                .get_mut(&b.native_id)
                .filter(|s| s.generation == c.generation && s.leave.is_none())
                .ok_or_else(|| AgentError::Held("Muse cannot release this session now.".into()))?;
            sub.leave = Some((cmd.clone(), tx));
        }

        let error = match c.leave(&b.native_id, &cmd).await {
            Ok(()) => match timeout(Duration::from_secs(30), rx).await {
                Ok(Ok(true)) => {
                    self.unwatch(b, c.generation);
                    return Ok(());
                }

                Ok(Ok(false)) => {
                    return Err(AgentError::Held("Muse did not release its session.".into()));
                }
                Ok(Err(_)) => AgentError::Unreachable("Muse session ownership is unknown.".into()),
                Err(_) => AgentError::TimedOut("Muse did not confirm the session release.".into()),
            },
            Err(
                error @ (AgentError::TimedOut(_)
                | AgentError::Unreachable(_)
                | AgentError::ConversationGone(_)),
            ) => error,
            Err(error) => {
                // A rejected leave (e.g. another client is attached) keeps
                // this subscription usable for the prompt and a later retry.
                if let Some(sub) = self.sessions().get_mut(&b.native_id)
                    && sub.leave.as_ref().is_some_and(|(id, _)| *id == cmd)
                {
                    sub.leave = None;
                }

                return Err(error);
            }
        };

        if let Some(sub) = self.unwatch(b, c.generation) {
            self.emit(MuseEvent::Lost(sub.task));
        }

        Err(error)
    }

    pub(crate) async fn move_directory(&self, task: &str, cwd: &str) -> Result<Conversation> {
        self.relocate(task, cwd, None).await?;
        Ok(self.open_conversation(task, false).await?.conversation)
    }

    async fn relocate(&self, task: &str, cwd: &str, permission: Option<&str>) -> Result<()> {
        let mut b = self.binding(task)?;
        let root = working_root(cwd)?;
        let c = self.connection().await?;
        c.require_trust()?;
        self.close_conversation(task).await?;

        self.restore_binding(task)?;
        let mut params = json!({
            "sessionId": b.native_id,
            "commandId": command_id(),
            "workspaceRoots": self.bindings()?.workspace_roots(root.into()),
            "config": self.tools()?.config(&b.task_id, &b.mcp_binding, false),
        });
        if let Some(profile) = permission {
            params["permissionProfile"] = json!(profile);
        }

        let moved = c.call("session/resume", params).await?;
        b.verify(&moved["session"])?;
        if let Some(profile) = permission
            && moved["session"]["permissionState"]["profileId"] != profile
        {
            return Err(failed(
                "Muse did not confirm the fork's permission profile.",
            ));
        }

        // 1.4.28 reports the original metadata root. Releasing and reloading
        // evaluates the stored trust choice for the new runtime roots.
        self.leave(&c, &b).await?;
        b.cwd = cwd.into();
        self.bindings()?.write(&b)
    }

    pub(crate) async fn create_fork(
        &self,
        source: &ForkSource,
        cwd: &str,
        title: &str,
        options: &TurnOptions,
    ) -> Result<ForkedConversation> {
        let ForkRevision::Muse(Revision {
            owner,
            native_id,
            directory,
            ..
        }) = &source.revision
        else {
            return Err(failed("Invalid Muse fork source."));
        };

        let root = working_root(cwd)?;
        let external = owner.is_none();
        let c = self.connection().await?;
        c.require_trust()?;

        let current = self
            .read_fork_source(
                ForkSourceId::Native {
                    id: &source.conversation.id,
                    owner: owner.as_deref(),
                },
                false,
            )
            .await?;

        if current.conversation.background_work.is_active()
            || !current.same_revision(source)
            || current.conversation.status != source.conversation.status
        {
            return Err(AgentError::Held(
                "The Muse source changed before forking.".into(),
            ));
        }

        let task = command_id();
        let tools = self.tools()?;
        let key = tools.bindings.bind(&task);
        let cmd = command_id();
        let result: Result<ForkedConversation> = async {
            // Replace external configuration without giving Caffold credentials
            // to a runtime still rooted in the source's workspace.
            let config = if external {
                json!({})
            } else {
                tools.config(&task, &key, false)
            };

            let request = json!({
                "sessionId": native_id,
                "commandId": cmd,
                "config": config
            });

            let body = c.call("session/fork", request).await?;
            let session = &body["session"];
            let native = field(session, "sessionId")?;
            let origin = &session["forkedFrom"];
            if native == native_id
                || origin["sessionId"] != *native_id
                || origin["commandId"] != cmd
            {
                return Err(failed("Muse did not confirm a new child of this session."));
            }

            let (log, child_directory) = c.session_log(session)?;
            if child_directory == *directory {
                return Err(failed(
                    "Muse did not provide an independent fork directory.",
                ));
            }

            let settings = session_options(options, session);
            let b = Binding {
                erasing: false,
                directory: child_directory,
                version: 1,
                task_id: task.clone(),
                native_id: native.into(),
                cwd: cwd.into(),
                mcp_binding: key.clone(),
                settings: settings.clone(),
                first_attempted: true,
                log,
                endpoint: tools.url.clone(),
                tools_digest: tools.catalog(&task).digest.clone(),
            };

            self.bindings()?.write(&b)?;
            // A stored workspaceRoot need not be the effective root and a
            // foreign session can have additional roots. Pin just the target.
            if external {
                self.relocate(&task, cwd, Some(ASK)).await?;
            } else if root != working_root(&source.conversation.cwd)? {
                self.relocate(&task, cwd, None).await?;
            }

            let mut opened = self.open_conversation(&task, true).await?;
            self.rename(&task, title).await?;
            opened.conversation.title = Some(title.into());
            Ok(ForkedConversation {
                conversation: opened.conversation,
                turns_page: opened.turns_page.unwrap_or_default(),
                settings,
            })
        }
        .await;

        if result.is_err() {
            tools.bindings.release(&key);
            if self.binding(&task).is_ok_and(|b| b.mcp_binding == key)
                && let Err(error) = self.erase(&task).await
            {
                eprintln!("failed to delete unclaimed Muse fork {task}: {error}");
            }
        }

        result
    }
}

impl Connection {
    pub(super) fn require_trust(&self) -> Result<()> {
        if self.trusted {
            Ok(())
        } else {
            Err(AgentError::Held(
                "Muse requires a sandboxed daemon with --allow-workspace-trust.".into(),
            ))
        }
    }
}

fn working_root(cwd: &str) -> Result<String> {
    let path = Path::new(cwd);
    if !path.is_absolute() || !path.is_dir() {
        return Err(failed("Muse needs an existing working directory."));
    }

    path.canonicalize()
        .map_err(failed)?
        .into_os_string()
        .into_string()
        .map_err(|_| failed("Invalid Muse working directory."))
}

pub(super) fn check_limits(session: &Value) -> Result<()> {
    let limits = &session["currentLimits"];
    if limits["workspaceTrusted"] == false {
        return Err(AgentError::Held(
            "This Muse session lacks workspace trust. Caffold needs a trusted workspace to connect its tools.".into(),
        ));
    }

    if limits["workspaceTrusted"] != true || limits["sandboxEnabled"] != true {
        return Err(AgentError::Held(
            "Muse did not confirm workspace trust and sandboxing for this Task.".into(),
        ));
    }

    Ok(())
}
