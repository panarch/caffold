//! Apply native RPC control, then acknowledge the exact contiguous runner prefix.
use super::*;
use crate::agent::antigravity::{installation, record};

impl Session {
    pub(super) async fn read(self: Arc<Self>, mut events: RecoveryEvents) {
        while let Some(event) = events.next().await {
            let result = match event {
                RecoveryEvent::Diagnostic(_) => continue,
                RecoveryEvent::ProtocolFailure(message) => Err(AntigravityError::Protocol(message)),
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
        self.lost(AntigravityError::Unreachable(
            "runner observation connection ended; open the Task to reconnect".into(),
        ))
        .await;
    }

    async fn output(
        &self,
        incarnation: &str,
        seq: u64,
        body: RecoveryOutput,
    ) -> Result<(), AntigravityError> {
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
                return Err(AntigravityError::Protocol(
                    "non-contiguous or foreign runner replay".into(),
                ));
            }
        }

        match body {
            RecoveryOutput::Frame(line) => self.apply_frame(&line).await?,
            RecoveryOutput::Fence => {}
            RecoveryOutput::Exit(code) => {
                return Err(AntigravityError::NativeEnded(format!(
                    "native ACP process exited ({code:?})"
                )));
            }
            RecoveryOutput::TransportError(message) => {
                return Err(AntigravityError::NativeEnded(message));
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
        Ok(())
    }

    async fn apply_frame(&self, line: &str) -> Result<(), AntigravityError> {
        let frame: Value =
            serde_json::from_str(line).map_err(|e| AntigravityError::Protocol(e.to_string()))?;
        if frame.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            return Err(AntigravityError::Protocol(
                "invalid native RPC envelope".into(),
            ));
        }

        if let Some(method) = frame.get("method").and_then(Value::as_str) {
            if frame.get("id").is_some() {
                return self.incoming(method, frame.clone()).await;
            }

            // Context is a session observation, including load and replay.
            // Only fresh prompts own an in-memory conversation display.
            if method == "session/update" {
                let params = frame.get("params").ok_or_else(|| {
                    AntigravityError::Protocol("session update has no params".into())
                })?;
                let native = protocol::required_string(params, "sessionId")?;
                let mut state = self.state.lock().await;
                if state
                    .checkpoint
                    .binding
                    .as_ref()
                    .is_some_and(|binding| binding.native_id != native)
                {
                    return Err(AntigravityError::Protocol(
                        "update belongs to another native session".into(),
                    ));
                }

                if let Some(options) = params.pointer("/update/configOptions") {
                    state.checkpoint.options = serde_json::from_value(options.clone())
                        .map_err(|e| AntigravityError::Protocol(e.to_string()))?;
                }
                let update = &params["update"];
                if let Some(context) = Context::from_update(update) {
                    state.checkpoint.context = Some(context);
                    self.publish_context(&state);
                }
                if let Some(live) = state.live.as_mut() {
                    self.publish(live.start_events());
                    self.publish(live.update(update)?);
                }
                if matches!(
                    update["sessionUpdate"].as_str(),
                    Some("agent_thought_chunk" | "tool_call" | "tool_call_update")
                ) {
                    state.checkpoint.input.native_started();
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
                        let _ =
                            self.environment
                                .events
                                .send(AntigravityRuntimeEvent::ApprovalEnded {
                                    conversation_id: self.task_id.clone(),
                                    approval_id: permission::approval_id(&state.incarnation, &key),
                                    outcome: ApprovalOutcome::Expired,
                                });
                    }
                    self.publish_input(&mut state);
                }

                if state.live.is_none() {
                    let _ = self
                        .environment
                        .events
                        .send(AntigravityRuntimeEvent::RecordChanged {
                            conversation_id: self.task_id.clone(),
                        });
                }
            }
            return Ok(());
        }

        let id = frame.get("id").and_then(Value::as_u64).ok_or_else(|| {
            AntigravityError::Protocol("native response has no request ID".into())
        })?;
        let result = if let Some(error) = frame.get("error") {
            Err(AntigravityError::Rpc {
                code: error
                    .get("code")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| AntigravityError::Protocol("invalid RPC error code".into()))?,
                message: protocol::required_string(error, "message")?.into(),
            })
        } else {
            Ok(frame.get("result").cloned().ok_or_else(|| {
                AntigravityError::Protocol("native response has neither result nor error".into())
            })?)
        };

        let mut state = self.state.lock().await;
        if state.retired {
            return Ok(());
        }
        let purpose = state.checkpoint.pending.get(&id).cloned().ok_or_else(|| {
            AntigravityError::Protocol("native response refers to an unknown request".into())
        })?;

        if let Ok(value) = &result {
            match &purpose {
                Purpose::Initialize => {
                    if value.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
                        return Err(AntigravityError::Protocol(
                            "unsupported native ACP protocol".into(),
                        ));
                    }
                    installation::check_version(protocol::required_string(
                        &value["agentInfo"],
                        "version",
                    )?)?;
                    state.checkpoint.initialized = true;
                }
                Purpose::New { cwd, .. }
                | Purpose::Load { cwd, .. }
                | Purpose::Fork { cwd, .. } => {
                    let (native_id, options) = match &purpose {
                        Purpose::New { .. } | Purpose::Fork { .. } => {
                            let native: protocol::SessionState =
                                serde_json::from_value(value.clone())
                                    .map_err(|e| AntigravityError::Protocol(e.to_string()))?;
                            (native.session_id, native.config_options)
                        }
                        Purpose::Load { native_id, .. } => {
                            let native: protocol::ConfigResult =
                                serde_json::from_value(value.clone())
                                    .map_err(|e| AntigravityError::Protocol(e.to_string()))?;
                            (native_id.clone(), native.config_options)
                        }
                        _ => unreachable!("matched session purpose"),
                    };

                    record::validate_session(&native_id)?;
                    if let Purpose::Fork {
                        source, existing, ..
                    } = &purpose
                    {
                        if native_id == *source || existing.binary_search(&native_id).is_ok() {
                            return Err(AntigravityError::Protocol(
                                "fork returned an existing native session".into(),
                            ));
                        }
                        let records = self.environment.records.clone();
                        let child = native_id.clone();
                        tokio::task::spawn_blocking(move || records.verify_fork_child(&child))
                            .await
                            .map_err(|error| AntigravityError::Record(error.to_string()))??;
                    }

                    let binding = Binding {
                        version: 1,
                        task_id: self.task_id.clone(),
                        native_id,
                        cwd: cwd.clone(),
                        mcp_binding: state.checkpoint.mcp_binding.clone(),
                    };
                    let bindings = self.environment.bindings.clone();
                    let saved = binding.clone();
                    // Persist only the exact native binding before acknowledging
                    // the result. A crash before this finishes replays it.
                    tokio::task::spawn_blocking(move || bindings.write(&saved))
                        .await
                        .map_err(|e| AntigravityError::Binding(e.to_string()))??;

                    state.checkpoint.binding = Some(binding);
                    state.checkpoint.options = options;
                    state.checkpoint.loaded = true;
                    state.checkpoint.caffold_tools_digest =
                        self.environment.caffold_tools_digest.clone();
                    let account = Verified::from_result(true, value);
                    self.environment
                        .authentication
                        .observe(account.clone())
                        .await;
                    state.checkpoint.account = Some(account);
                }
                Purpose::Configure { .. } => {
                    let config: protocol::ConfigResult = serde_json::from_value(value.clone())
                        .map_err(|e| AntigravityError::Protocol(e.to_string()))?;
                    state.checkpoint.options = config.config_options;
                }
                Purpose::Prompt => {}
            }
        }

        let result = match result {
            Err(AntigravityError::Rpc { code: -32000, .. }) => {
                self.environment.authentication.require_sign_in().await;
                Err(AntigravityError::SignInRequired)
            }
            result => result,
        };

        state.checkpoint.pending.remove(&id);
        if let Some(reply) = state.replies.remove(&id) {
            reply.send_replace(Some(result.clone()));
        }

        let ended = purpose == Purpose::Prompt && state.checkpoint.input.finish(id);
        if purpose == Purpose::Prompt
            && let Some(live) = state.live.as_mut()
        {
            self.publish(live.prompt_reply(id, &result, ended));
        }
        if ended {
            // A continued turn ends with the native record read now: the
            // frozen turn takes any end it records, and its usage total
            // replaces the running one.
            let continued = state.live.as_ref().is_some_and(Live::continues);
            let native = if continued {
                self.read_record(&state)
                    .await
                    .inspect_err(|error| {
                        eprintln!(
                            "Antigravity record unreadable at a continued turn's end: {error}"
                        )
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
                    .send(AntigravityRuntimeEvent::RecordChanged {
                        conversation_id: self.task_id.clone(),
                    });
            }
        }
        self.changed.notify_waiters();
        Ok(())
    }
}
