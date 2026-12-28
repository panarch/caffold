//! Apply native RPC control, then acknowledge the exact contiguous runner prefix.
use super::*;

impl Session {
    pub(super) async fn read(self: Arc<Self>, mut events: RecoveryEvents) {
        while let Some(event) = events.next().await {
            let result = match event {
                RecoveryEvent::Diagnostic(_) => continue,
                RecoveryEvent::ProtocolFailure(message) => Err(GooseError::Protocol(message)),
                RecoveryEvent::Output {
                    incarnation,
                    seq,
                    body,
                } => self.output(&incarnation, seq, body).await,
            };
            if let Err(error) = result {
                {
                    let state = self.state.lock().await;
                    if state.retired || matches!(state.phase, Phase::Closing | Phase::Absent) {
                        return;
                    }
                }
                self.lost(error).await;
                return;
            }
        }

        {
            let state = self.state.lock().await;
            if state.retired || matches!(state.phase, Phase::Closing | Phase::Absent) {
                return;
            }
        }
        self.lost(GooseError::Unreachable(
            "runner observation connection ended; open the Task to reconnect".into(),
        ))
        .await;
    }

    async fn output(
        &self,
        incarnation: &str,
        seq: u64,
        body: RecoveryOutput,
    ) -> Result<(), GooseError> {
        let is_fence = matches!(body, RecoveryOutput::Fence);
        {
            let state = self.state.lock().await;
            if state.retired || matches!(state.phase, Phase::Closing | Phase::Absent) {
                return Ok(());
            }
            if state.incarnation != incarnation
                || if is_fence {
                    seq != state.fence || seq != state.through
                } else {
                    state.through.checked_add(1) != Some(seq)
                }
            {
                return Err(GooseError::Protocol(
                    "non-contiguous or foreign runner replay".into(),
                ));
            }
        }

        match body {
            RecoveryOutput::Frame(line) => self.apply_frame(&line).await?,
            RecoveryOutput::Fence => {}
            RecoveryOutput::Exit(code) => {
                return Err(GooseError::NativeEnded(format!(
                    "native ACP process exited ({code:?})"
                )));
            }
            RecoveryOutput::TransportError(message) => {
                return Err(GooseError::NativeEnded(message));
            }
        }

        {
            let mut state = self.state.lock().await;
            state.through = seq;
        }
        let _outbound = self.outbound.lock().await;
        let (frames, through, encoded) = {
            let state = self.state.lock().await;
            if state.retired {
                return Ok(());
            }
            (
                state.frames.clone(),
                state.through,
                state.checkpoint.encode()?,
            )
        };
        if is_fence {
            frames
                .finish_replay(through, encoded)
                .await
                .map_err(transport_error)?;
        } else {
            frames
                .checkpoint(through, encoded)
                .await
                .map_err(transport_error)?;
        }
        if is_fence {
            self.state.lock().await.replay_complete = true;
            self.changed.notify_waiters();
        }

        drop(_outbound);
        self.flush_responses().await?;
        self.cancel_if_due().await?;
        self.cancel_approvals().await?;
        Ok(())
    }

    async fn apply_frame(&self, line: &str) -> Result<(), GooseError> {
        let frame: Value =
            serde_json::from_str(line).map_err(|e| GooseError::Protocol(e.to_string()))?;
        if frame.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            return Err(GooseError::Protocol("invalid native RPC envelope".into()));
        }

        if let Some(method) = frame.get("method").and_then(Value::as_str) {
            if frame.get("id").is_some() {
                return self.incoming(method, frame.clone()).await;
            }

            // Context and commands belong to the session, including load and replay.
            // Only fresh prompts own an in-memory conversation display.
            if matches!(method, "session/update" | "_goose/unstable/session/update") {
                let params = frame
                    .get("params")
                    .ok_or_else(|| GooseError::Protocol("session update has no params".into()))?;
                let native = protocol::required_string(params, "sessionId")?;
                let mut state = self.state.lock().await;
                if state
                    .checkpoint
                    .binding
                    .as_ref()
                    .is_some_and(|binding| binding.native_id != native)
                {
                    return Err(GooseError::Protocol(
                        "update belongs to another native session".into(),
                    ));
                }

                let update = &params["update"];
                if method == "_goose/unstable/session/update" {
                    // Only standard ACP updates own the context gauge and token counts.
                    if let Some(live) = state.live.as_mut()
                        && let Some(event) = live.compaction(update)
                    {
                        self.publish(live.start_events());
                        self.publish(vec![event]);
                    }
                    return Ok(());
                }
                if let Some(options) = update.get("configOptions") {
                    state.checkpoint.options = serde_json::from_value(options.clone())
                        .map_err(|e| GooseError::Protocol(e.to_string()))?;
                }
                // Setup and replay fill the checkpoint first. prepare publishes
                // that menu once, then a ready child reports changes immediately.
                if state.checkpoint.loaded
                    && !state.retired
                    && let Some(report) = state.checkpoint.commands.update(update)
                    && state.phase == Phase::Ready
                {
                    self.publish(vec![report]);
                }
                if let Some(context) = Context::from_update(update) {
                    state.checkpoint.context = Some(context);
                    self.publish_context(&state);
                }
                if let Some(live) = state.live.as_mut() {
                    self.publish(live.start_events());
                    self.publish(live.update(update)?);
                }
                if update["sessionUpdate"] == "session_info_update"
                    && let Some(run) = update.pointer("/_meta/goose/activeRunId")
                {
                    let loading = !state.checkpoint.loaded;
                    if state
                        .checkpoint
                        .input
                        .observe(run.as_str().map(str::to_owned), loading)
                    {
                        self.expire_approvals(&mut state);
                        let native = self.read_record(&state).await.ok();
                        if let Some(live) = state.live.as_mut() {
                            self.publish(live.finish_continued(
                                &Ok(json!({"stopReason":"end_turn"})),
                                native.as_ref(),
                            ));
                        }
                    }
                    self.publish_input(&mut state);
                }
                if update["sessionUpdate"].as_str() == Some("tool_call_update")
                    && matches!(update["status"].as_str(), Some("completed" | "failed"))
                {
                    let tool = protocol::required_string(update, "toolCallId")?;
                    let expired = state
                        .checkpoint
                        .approvals
                        .iter()
                        .filter(|(_, frame)| {
                            frame
                                .pointer("/params/toolCall/toolCallId")
                                .and_then(Value::as_str)
                                == Some(tool)
                        })
                        .map(|(key, _)| key.clone())
                        .collect::<Vec<_>>();
                    for key in expired {
                        state.checkpoint.approvals.remove(&key);
                        let _ = self
                            .environment
                            .events
                            .send(GooseRuntimeEvent::ApprovalEnded {
                                conversation_id: self.task_id.clone(),
                                approval_id: permission::approval_id(&state.incarnation, &key),
                                outcome: ApprovalOutcome::Expired,
                            });
                    }
                    self.publish_input(&mut state);
                }
            }
            return Ok(());
        }

        let id = frame
            .get("id")
            .and_then(Value::as_u64)
            .ok_or_else(|| GooseError::Protocol("native response has no request ID".into()))?;
        let mut state = self.state.lock().await;
        if state.retired {
            return Ok(());
        }
        let purpose = state.checkpoint.pending.get(&id).cloned().ok_or_else(|| {
            GooseError::Protocol("native response refers to an unknown request".into())
        })?;
        let result = if let Some(error) = frame.get("error") {
            let message = match purpose {
                Purpose::Rename => "Goose rejected the session name.",
                _ => "Goose rejected the request. Check your provider and selected model in Goose.",
            };
            Err(GooseError::Rpc {
                code: error
                    .get("code")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| GooseError::Protocol("invalid RPC error code".into()))?,
                message: message.into(),
            })
        } else {
            Ok(frame.get("result").cloned().ok_or_else(|| {
                GooseError::Protocol("native response has neither result nor error".into())
            })?)
        };

        if let Ok(value) = &result {
            match &purpose {
                Purpose::Initialize => {
                    protocol::check_initialize(value)?;
                    state.checkpoint.initialized = true;
                }
                Purpose::Create { source, cwd } => {
                    let native: protocol::SessionState = serde_json::from_value(value.clone())
                        .map_err(|e| GooseError::Protocol(e.to_string()))?;
                    if source.as_ref() == Some(&native.session_id) {
                        return Err(GooseError::Protocol(
                            "Goose returned the fork source as its child".into(),
                        ));
                    }
                    let binding = Binding {
                        version: 1,
                        task_id: self.task_id.clone(),
                        native_id: native.session_id,
                        identity: if source.is_some() {
                            Identity::McpFragment
                        } else {
                            Identity::SessionTag
                        },
                        cwd: cwd.clone(),
                        mcp_binding: state.checkpoint.mcp_binding.clone(),
                    };
                    self.finish_open(&mut state.checkpoint, binding, value, source.is_some())
                        .await?;
                    state.checkpoint.options = native.config_options;
                }
                Purpose::Load { cwd } => {
                    let native: protocol::ConfigResult = serde_json::from_value(value.clone())
                        .map_err(|e| GooseError::Protocol(e.to_string()))?;
                    let mut binding = state
                        .checkpoint
                        .binding
                        .clone()
                        .ok_or_else(|| GooseError::Binding("missing session binding".into()))?;
                    binding.cwd = cwd.clone();
                    self.finish_open(&mut state.checkpoint, binding, value, false)
                        .await?;
                    state.checkpoint.options = native.config_options;
                }
                Purpose::Configure { .. } => {
                    let config: protocol::ConfigResult = serde_json::from_value(value.clone())
                        .map_err(|e| GooseError::Protocol(e.to_string()))?;
                    state.checkpoint.options = config.config_options;
                }
                Purpose::Rename | Purpose::Steer | Purpose::Prompt { .. } => {}
            }
        }

        let result = match result {
            Ok(value)
                if matches!(purpose, Purpose::Prompt { .. })
                    && !matches!(value["stopReason"].as_str(), Some("end_turn" | "cancelled")) =>
            {
                let reason = match value["stopReason"].as_str() {
                    Some("max_tokens") => "Goose reached the token limit",
                    Some("max_turn_requests") => "Goose reached the turn request limit",
                    Some("refusal") => "Goose declined this request",
                    _ => "Goose stopped before completing the turn",
                };
                Err(GooseError::Protocol(reason.into()))
            }
            other => other,
        };

        state.checkpoint.pending.remove(&id);
        if let Some(reply) = state.replies.remove(&id) {
            reply.send_replace(Some(result.clone()));
        }

        let ended = matches!(purpose, Purpose::Prompt { .. }) && state.checkpoint.input.finish(id);
        if ended {
            self.expire_approvals(&mut state);
            let continued = state.live.as_ref().is_some_and(Live::continues);
            let native = if continued {
                self.read_record(&state)
                    .await
                    .inspect_err(|error| {
                        eprintln!("Goose record unreadable at a continued turn's end: {error}")
                    })
                    .ok()
            } else {
                None
            };
            if let Some(live) = state.live.as_mut() {
                self.publish(live.start_events());
                self.publish(if continued {
                    live.finish_continued(&result, native.as_ref())
                } else {
                    live.finish(&result)
                });
            }

            self.publish_input(&mut state);
            if state.live.is_none() {
                let _ = self
                    .environment
                    .events
                    .send(GooseRuntimeEvent::RecordChanged {
                        conversation_id: self.task_id.clone(),
                    });
            }
        }
        self.changed.notify_waiters();
        Ok(())
    }

    async fn finish_open(
        &self,
        checkpoint: &mut Checkpoint,
        binding: Binding,
        value: &Value,
        fork: bool,
    ) -> Result<(), GooseError> {
        let bindings = self.environment.bindings.clone();
        let records = self.environment.records.clone();
        let saved = binding.clone();
        // Verify ownership before recording a reusable ID. Once it belongs
        // to us, even a bad cwd or MCP result can be cleaned up.
        let stored_cwd = tokio::task::spawn_blocking(move || {
            let cwd = Records::check_owner(&records.open()?, &saved)?;
            bindings.write(&saved)?;
            Ok::<_, GooseError>(cwd)
        })
        .await
        .map_err(|e| GooseError::Binding(e.to_string()))??;

        // Goose 1.64 omits workingDir only on session/fork.
        let matches_cwd = match value.pointer("/_meta/workingDir") {
            Some(reported) => reported.as_str() == Some(binding.cwd.as_str()),
            None => fork,
        };
        let attached = value
            .pointer("/_meta/extensionResults")
            .and_then(Value::as_array)
            .is_some_and(|results| {
                results
                    .iter()
                    .any(|r| r["name"] == "caffold" && r["success"] == true)
            });
        if stored_cwd != binding.cwd
            || !matches_cwd
            || (!self.environment.mcp_endpoint.is_empty() && !attached)
        {
            return Err(GooseError::Protocol(
                "Goose did not open the Task directory with Caffold tools".into(),
            ));
        }
        checkpoint.binding = Some(binding);
        checkpoint.loaded = true;
        checkpoint.caffold_tools_digest = self.environment.caffold_tools_digest.clone();
        Ok(())
    }
}
