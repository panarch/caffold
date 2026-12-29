//! An MSP command has one identity across admission, streaming and history.

use super::{
    AgentError, Binding, Connection, MCP_SERVER_NAME, MuseClient, Result, Subscription, Watch,
    command_id, decode, failed, field,
    lifecycle::check_limits,
    settings::{ASK, explicit_model, profile, session_options},
};
use crate::agent::{
    ConversationItem, PromptImage, TurnOptions, TurnOrigin, TurnState, TurnStatus,
    driver::{
        CancelledPrompt, Setting, StartedTurn, TurnAdmission, image_paths, submitted_user_message,
    },
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{path::Path, sync::Arc, time::Duration};
use tokio::{
    sync::oneshot,
    time::{sleep, timeout},
};

impl MuseClient {
    fn subscribed(&self, b: &Binding, c: &Connection) -> Result<()> {
        if !self.sessions().get(&b.native_id).is_some_and(|s| {
            s.generation == c.generation && matches!(s.state, Watch::Live(_)) && s.leave.is_none()
        }) {
            return Err(AgentError::Unreachable(
                "The Muse session needs reopening.".into(),
            ));
        }

        Ok(())
    }

    pub(crate) async fn refresh_stale_caffold_tools(&self, task: &str) -> Result<()> {
        let mut b = self.binding(task)?;
        if b.tools_digest == self.tools()?.catalog(&b.task_id).digest {
            return Ok(());
        }

        let c = self.connection().await?;
        self.subscribed(&b, &c)?;
        let current = c.read(&b, false).await?;
        let session = &current["session"];
        if session["status"] != "idle" || c.background_work(session).await? {
            return Ok(());
        }

        self.reload_tools(&c, &mut b).await
    }

    async fn reload_tools(&self, c: &Arc<Connection>, b: &mut Binding) -> Result<()> {
        let tools = self.tools()?.catalog(&b.task_id);
        self.reload_tool_session(c, b).await?;
        if !c.tools_connected(b, Some(&tools.names)).await? {
            return Err(tools_unavailable());
        }

        self.subscribed(b, c)?;
        b.tools_digest = tools.digest.clone();
        self.bindings()?.write(b)
    }

    async fn idle_session(&self, c: &Connection, b: &Binding) -> Result<Value> {
        self.subscribed(b, c)?;
        let mut current = c.read(b, false).await?;
        let session = current["session"].take();
        check_limits(&session)?;
        if session["status"] != "idle" {
            return Err(AgentError::TurnRunning("Muse is already running.".into()));
        }

        Ok(session)
    }

    pub(in crate::agent) async fn update_settings(
        &self,
        task: &str,
        change: &Setting,
    ) -> Result<()> {
        let binding = self.binding(task)?;
        let connection = self.connection().await?;
        let session = self.idle_session(&connection, &binding).await?;
        if connection.background_work(&session).await? {
            return Err(AgentError::Held("Muse has background work.".into()));
        }

        let effort = match change {
            Setting::Model { model, effort, .. } => {
                connection.set_model(&binding, &session, model).await?;
                effort.as_ref()
            }
            Setting::Effort(effort) => Some(effort),
            Setting::Permission(mode) => {
                connection
                    .set_profile(&binding, &session, profile(mode))
                    .await?;

                let actual = connection.read(&binding, false).await?;
                if actual["session"]["permissionState"]["profileId"] != profile(mode) {
                    return Err(failed(
                        "Muse did not confirm the selected permission profile.",
                    ));
                }
                None
            }
            Setting::Speed(_) => {
                return Err(AgentError::Held(
                    "Muse does not offer speed settings.".into(),
                ));
            }
        };

        if let Some(effort) = effort {
            self.set_session_effort(&binding, &connection, effort)
                .await?;
        }

        self.subscribed(&binding, &connection)
    }

    async fn set_session_effort(
        &self,
        binding: &Binding,
        connection: &Connection,
        effort: &str,
    ) -> Result<()> {
        let (tx, rx) = oneshot::channel();
        {
            let mut sessions = self.sessions();
            let Some(Subscription {
                state: Watch::Live(view),
                generation,
                leave: None,
                ..
            }) = sessions.get_mut(&binding.native_id)
            else {
                return Err(failed("Muse session closed."));
            };
            if *generation != connection.generation {
                return Err(failed("Muse connection changed."));
            }
            view.effort_change = Some(tx);
        }

        connection
            .submit(
                "session/setReasoningEffort",
                json!({
                    "sessionId": binding.native_id,
                    "commandId": command_id(),
                    "reasoningEffort": effort,
                }),
            )
            .await?;

        let confirmed = timeout(Duration::from_secs(10), rx).await;
        if !matches!(confirmed, Ok(Ok(value)) if value == effort) {
            return Err(failed(
                "Muse did not confirm the selected reasoning effort.",
            ));
        }

        Ok(())
    }

    pub(crate) async fn start_turn(
        &self,
        task: &str,
        cwd: &str,
        prompt: &str,
        images: &[PromptImage],
        options: &TurnOptions,
    ) -> Result<TurnAdmission> {
        let mut b = self.binding(task)?;

        let root = Path::new(cwd).canonicalize().map_err(failed)?;
        if b.endpoint != self.tools()?.url {
            return Err(AgentError::Held("Muse Task tools changed.".into()));
        }

        // The isolation turn must finish in the original checkout. Only
        // the first new turn receives the verified worktree from TaskRuntime.
        if Path::new(&b.cwd).canonicalize().ok().as_ref() != Some(&root) {
            self.move_directory(task, cwd).await?;
            b = self.binding(task)?;
        }

        let c = self.connection().await?;
        let mut session = self.idle_session(&c, &b).await?;
        if !c.tools_connected(&b, None).await? {
            // A stale catalog already had its one refresh attempt before
            // turn admission. Never release a session with background work.
            if b.tools_digest != self.tools()?.catalog(&b.task_id).digest
                || c.background_work(&session).await?
            {
                return Err(tools_unavailable());
            }

            self.reload_tools(&c, &mut b).await?;
            session = self.idle_session(&c, &b).await?;
        }

        let applied = c.set_options(&b, &session, options).await?;
        let command = command_id();
        let mut params = json!({
            "sessionId": b.native_id,
            "commandId": command,
            "input": input(prompt, images).await?,
            "workspaceRoots": self.bindings()?.workspace_roots(root),
        });

        if let Some(effort) = &options.effort {
            params["reasoningEffort"] = json!(effort)
        }

        b.first_attempted = true;
        b.settings = applied.clone();
        self.bindings()?.write(&b)?;
        let ack = self.submit_input(&c, &b, "turn/start", params).await?;

        let id = field(&ack, "turnId")?;
        match field(&ack, "disposition")? {
            "queued" => {
                return Ok(TurnAdmission::Queued {
                    turn_id: id.into(),
                    user_message_id: command,
                    applied,
                });
            }
            "started" => {}
            _ => {
                return Err(failed(
                    "Unexpected Muse input disposition. Check the conversation before retrying.",
                ));
            }
        }

        Ok(TurnAdmission::Started(Box::new(StartedTurn {
            turn: TurnState {
                id: id.into(),
                origin: TurnOrigin::User,
                status: TurnStatus::InProgress,
                started_at_ms: None,
                completed_at_ms: None,
            },
            user_message: submitted_user_message(&command, prompt, &image_paths(images)),
            applied,
        })))
    }

    pub(crate) async fn steer_turn(
        &self,
        task: &str,
        target: &str,
        prompt: &str,
        images: &[PromptImage],
    ) -> Result<ConversationItem> {
        let b = self.binding(task)?;

        let c = self.connection().await?;
        self.subscribed(&b, &c)?;
        let command = command_id();
        let params = json!({
            "commandId": command,
            "sessionId": b.native_id,
            "expectedTurnId": target,
            "input": input(prompt, images).await?,
        });

        let ack = self.submit_input(&c, &b, "turn/steer", params).await?;
        if ack["turnId"] != target {
            return Err(failed("Muse returned a different turn."));
        }

        Ok(submitted_user_message(
            &command,
            prompt,
            &image_paths(images),
        ))
    }

    async fn submit_input(
        &self,
        c: &Connection,
        binding: &Binding,
        method: &'static str,
        params: Value,
    ) -> Result<Value> {
        let command = field(&params, "commandId")?.to_owned();

        match c.submit(method, params).await {
            Err(AgentError::TimedOut(_) | AgentError::Unreachable(_)) => {
                // Loss of the receipt is not a rejection. Only an exact
                // command match authorizes a handoff to native history.
                if let Ok(current) = self.connection().await
                    && let Ok(body) = current.read(binding, true).await
                    && let Some(receipt) = recovered_input(&body, &command)
                {
                    return Ok(receipt);
                }

                Err(AgentError::TimedOut(
                    "Muse did not confirm this input. Check the Task before sending it again."
                        .into(),
                ))
            }
            other => other,
        }
    }

    pub(crate) async fn interrupt(
        &self,
        task: &str,
        turn_id: Option<&str>,
    ) -> Result<Vec<CancelledPrompt>> {
        let target =
            turn_id.ok_or_else(|| AgentError::TurnGone("Muse has no foreground turn.".into()))?;
        self.stop_input(task, target, "turn/interrupt").await?;

        Ok(vec![])
    }

    pub(crate) async fn unqueue(&self, task: &str, target: &str) -> Result<()> {
        super::binding::validate_session(target)?;
        self.stop_input(task, target, "turn/unqueue").await
    }

    async fn stop_input(&self, task: &str, target: &str, method: &'static str) -> Result<()> {
        let b = self.binding(task)?;
        let c = self.connection().await?;
        self.subscribed(&b, &c)?;
        let result = c
            .submit(
                method,
                json!({"sessionId": b.native_id, "commandId": command_id(), "turnId": target}),
            )
            .await?;

        if result["turnId"] != target {
            return Err(failed("Muse did not confirm which turn stopped."));
        }
        Ok(())
    }
}

async fn input(prompt: &str, images: &[PromptImage]) -> Result<Value> {
    let mut parts = Vec::new();
    if !prompt.is_empty() {
        parts.push(json!({"type": "text", "text": prompt}))
    }

    for image in images {
        let bytes = tokio::fs::read(&image.path).await.map_err(failed)?;
        parts.push(json!({
            "type": "image",
            "mediaType": image.media_type,
            "base64Data": STANDARD.encode(bytes),
        }));
    }

    Ok(Value::Array(parts))
}

fn tools_unavailable() -> AgentError {
    AgentError::Held("Muse could not connect to this Task's Caffold tools.".into())
}

impl Connection {
    async fn tools_connected(&self, b: &Binding, expected: Option<&[String]>) -> Result<bool> {
        for _ in 0..40 {
            let inventory = self
                .call(
                    "mcpServer/readInventory",
                    json!({
                        "sessionId": b.native_id, "includeTools": expected.is_some(),
                    }),
                )
                .await?;

            let server = inventory["servers"]
                .as_array()
                .and_then(|servers| servers.iter().find(|s| s["name"] == MCP_SERVER_NAME))
                .ok_or_else(tools_unavailable)?;
            match server["state"].as_str() {
                Some("connected") => {
                    if let Some(names) = expected {
                        let mut actual: Vec<String> = decode(server["tools"].clone())?;
                        actual.sort_unstable();

                        if actual != names {
                            return Err(AgentError::Held(
                                "Muse has a different set of Caffold tools.".into(),
                            ));
                        }
                    }

                    return Ok(true);
                }
                Some("starting") => sleep(Duration::from_millis(100)).await,
                Some("failed" | "disconnected") => return Ok(false),
                _ => break,
            }
        }

        Err(tools_unavailable())
    }

    async fn set_options(
        &self,
        b: &Binding,
        s: &Value,
        options: &TurnOptions,
    ) -> Result<TurnOptions> {
        let mode = profile(options.permission_mode.as_deref().unwrap_or(ASK));
        self.set_profile(b, s, mode).await?;
        if let Some(model) = explicit_model(options)
            && s["modelId"] != model
        {
            self.set_model(b, s, model).await?;
            return Ok(options.clone());
        }
        Ok(session_options(options, s))
    }

    async fn set_profile(&self, b: &Binding, s: &Value, mode: &str) -> Result<()> {
        if s["permissionState"]["profileId"] != mode {
            let result = self
                .submit(
                    "session/setPermissionProfile",
                    json!({
                        "sessionId": b.native_id,
                        "commandId": command_id(),
                        "profileId": mode
                    }),
                )
                .await?;

            if result["permissionState"]["profileId"] != mode {
                return Err(failed(
                    "Muse did not apply the requested permission profile.",
                ));
            }
        }

        Ok(())
    }

    async fn set_model(&self, b: &Binding, s: &Value, model: &str) -> Result<()> {
        if s["modelId"] != model {
            self.submit(
                "session/setModel",
                json!({
                    "sessionId": b.native_id,
                    "commandId": command_id(),
                    "model": {"modelId": model}
                }),
            )
            .await?;

            // The command acknowledgment confirms admission, not the resulting model.
            let actual = self.read(b, false).await?;
            if actual["session"]["modelId"] != model {
                return Err(failed("Muse did not apply the requested model."));
            }
        }
        Ok(())
    }

    async fn submit(&self, method: &'static str, params: Value) -> Result<Value> {
        let command = params["commandId"].clone();
        let ack = self.call(method, params).await?;
        if ack["commandId"] != command || ack["status"] != "accepted" {
            return Err(failed(
                "Muse did not confirm the command. Check the conversation before retrying.",
            ));
        }

        Ok(ack)
    }
}

fn recovered_input(body: &Value, command: &str) -> Option<Value> {
    let history = &body["history"];
    let state = &history["snapshot"]["state"];
    let items = match history["mode"].as_str()? {
        "inline" => &history["items"],
        "snapshot" | "anchoredSnapshot" => &state["items"],
        _ => return None,
    };

    if let Some(item) = items
        .as_array()?
        .iter()
        .find(|v| v["kind"] == "userMessage" && v["commandId"] == command)
    {
        return Some(json!({"turnId": field(item,"turnId").ok()?, "disposition": "started"}));
    }

    let queued = state["queuedTurns"]
        .as_array()?
        .iter()
        .find(|v| v["commandId"] == command)?;
    Some(json!({"turnId": field(queued,"turnId").ok()?, "disposition": "queued"}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn input_sends_the_image_bytes_in_order_without_a_local_path() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), b"image").unwrap();
        let attachment = PromptImage {
            path: file.path().to_str().unwrap().into(),
            media_type: "image/png",
        };

        let parts = input("explain", &[attachment]).await.unwrap();
        assert_eq!(
            parts,
            json!([
                {"type": "text", "text": "explain"},
                {"type": "image", "mediaType": "image/png", "base64Data": "aW1hZ2U="}
            ])
        );
    }

    #[test]
    fn a_missing_receipt_can_only_match_its_own_queued_command() {
        let body = json!({"history": {"mode": "snapshot", "snapshot": {"state": {
            "items": [],
            "queuedTurns": [{"commandId": "later", "turnId": "queued"}]
        }}}});

        let receipt = recovered_input(&body, "later").unwrap();
        assert_eq!(
            receipt,
            json!({"turnId": "queued", "disposition": "queued"})
        );
        assert_eq!(recovered_input(&body, "earlier"), None);
    }
}
