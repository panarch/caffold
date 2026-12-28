//! Original ACP request identities and the exact choices advertised on them.
use super::*;
use crate::agent::{ApprovalArgument, ApprovalDetail, ApprovalToolDetail};

pub(super) fn approval_id(incarnation: &str, key: &str) -> String {
    format!("goose:{incarnation}:{key}")
}

impl Session {
    pub(super) async fn incoming(&self, method: &str, frame: Value) -> Result<(), GooseError> {
        let id: RpcId = serde_json::from_value(frame["id"].clone())
            .map_err(|e| GooseError::Protocol(e.to_string()))?;
        if method != "session/request_permission" {
            return self
                .reply_error(
                    &id,
                    -32601,
                    "Caffold does not implement this ACP client method",
                )
                .await;
        }

        let params = frame
            .get("params")
            .ok_or_else(|| GooseError::Protocol("permission request has no params".into()))?;
        let native = protocol::required_string(params, "sessionId")?;
        {
            let state = self.state.lock().await;
            if state
                .checkpoint
                .binding
                .as_ref()
                .is_none_or(|binding| binding.native_id != native)
            {
                return Err(GooseError::Protocol(
                    "permission request belongs to another native session".into(),
                ));
            }
        }

        protocol::required_string(&params["toolCall"], "toolCallId")?;
        let mut state = self.state.lock().await;
        let key = id.key();
        if let Some(existing) = state.checkpoint.approvals.get(&key) {
            if *existing != frame {
                return Err(GooseError::Protocol(
                    "incoming RPC ID reused for a different permission".into(),
                ));
            }
            return Ok(());
        }

        let mut request = normalize(&state.incarnation, &key, &frame)?;
        if let Some(live) = state.live.as_mut() {
            self.show_in_live(live, &frame, &mut request)?;
        }
        state.checkpoint.approvals.insert(key, frame);
        if state.phase == Phase::Ready {
            let _ = self.environment.events.send(GooseRuntimeEvent::Approval {
                conversation_id: self.task_id.clone(),
                request: Box::new(request),
            });
            self.publish_input(&mut state);
        }
        Ok(())
    }

    async fn reply_error(&self, id: &RpcId, code: i64, message: &str) -> Result<(), GooseError> {
        self.state.lock().await.checkpoint.responses.insert(
            id.key(),
            json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}),
        );
        Ok(())
    }

    pub(super) async fn flush_responses(&self) -> Result<(), GooseError> {
        let _outbound = self.outbound.lock().await;
        loop {
            let (key, frames, through, checkpoint, frame) = {
                let state = self.state.lock().await;
                if !state.replay_complete {
                    return Ok(());
                }
                let Some((key, frame)) = state.checkpoint.responses.first_key_value() else {
                    return Ok(());
                };
                let mut accepted = state.checkpoint.clone();
                accepted.responses.remove(key);
                (
                    key.clone(),
                    state.frames.clone(),
                    state.through,
                    accepted.encode()?,
                    RawValue::from_string(frame.to_string()).expect("JSON value"),
                )
            };
            frames
                .send(through, checkpoint, frame)
                .await
                .map_err(transport_error)?;
            self.state.lock().await.checkpoint.responses.remove(&key);
        }
    }

    /// Questions still waiting on the child, published again for a connection
    /// that attached to it. A live view shows and names each asked tool call,
    /// as it does for a question asked while the view is open.
    pub(super) fn publish_approvals(&self, state: &mut State) -> Result<(), GooseError> {
        let waiting = state.checkpoint.approvals.clone();
        for (key, frame) in &waiting {
            let mut request = normalize(&state.incarnation, key, frame)?;
            if let Some(live) = state.live.as_mut() {
                self.show_in_live(live, frame, &mut request)?;
            }
            let _ = self.environment.events.send(GooseRuntimeEvent::Approval {
                conversation_id: self.task_id.clone(),
                request: Box::new(request),
            });
        }
        Ok(())
    }

    /// The asked tool call becomes an item of the live view's active turn, and
    /// the question names that turn and item.
    fn show_in_live(
        &self,
        live: &mut Live,
        frame: &Value,
        request: &mut ApprovalRequest,
    ) -> Result<(), GooseError> {
        let tool = &frame["params"]["toolCall"];
        self.publish(live.start_events());
        let mut update = tool.clone();
        update["sessionUpdate"] = json!("tool_call");
        self.publish(live.update(&update)?);
        if let Some((turn, item)) = live.active_ids(protocol::required_string(tool, "toolCallId")?)
        {
            request.turn_id = Some(turn);
            request.item_id = Some(item);
        }
        Ok(())
    }

    pub(super) async fn cancel_approvals(&self) -> Result<(), GooseError> {
        let ids = {
            let state = self.state.lock().await;
            if state.phase != Phase::Ready
                || !matches!(state.checkpoint.input, state::Input::Stopping { .. })
            {
                return Ok(());
            }
            state
                .checkpoint
                .approvals
                .keys()
                .map(|k| approval_id(&state.incarnation, k))
                .collect::<Vec<_>>()
        };
        for id in ids {
            if let Err(err) = self.resolve(&id, ApprovalDecision::Cancel).await {
                let state = self.state.lock().await;
                if state
                    .checkpoint
                    .approvals
                    .keys()
                    .any(|k| approval_id(&state.incarnation, k) == id)
                {
                    return Err(err);
                }
            }
        }
        Ok(())
    }

    pub(in crate::agent::goose) async fn resolve(
        &self,
        approval: &str,
        decision: ApprovalDecision,
    ) -> Result<(), GooseError> {
        let _outbound = self.outbound.lock().await;
        let (key, frames, through, encoded, frame) = {
            let state = self.state.lock().await;
            if state.phase != Phase::Ready {
                return Err(GooseError::Unreachable("connection is not ready".into()));
            }

            let (key, request) = state
                .checkpoint
                .approvals
                .iter()
                .find(|(key, _)| approval_id(&state.incarnation, key) == approval)
                .ok_or_else(|| {
                    GooseError::Protocol("permission request is no longer pending".into())
                })?;
            let normalized = normalize(&state.incarnation, key, request)?;
            if !normalized.decisions.contains(&decision) {
                return Err(GooseError::Protocol(
                    "permission decision was not offered".into(),
                ));
            }

            let outcome = if decision == ApprovalDecision::Cancel {
                json!({"outcome":"cancelled"})
            } else {
                let kind = match decision {
                    ApprovalDecision::Allow => "allow_once",
                    ApprovalDecision::Deny | ApprovalDecision::DenyAndStop => "reject_once",
                    ApprovalDecision::AllowAlways
                    | ApprovalDecision::AllowForSession
                    | ApprovalDecision::Cancel => {
                        return Err(GooseError::Protocol("unsupported permission scope".into()));
                    }
                };
                let option = request["params"]["options"]
                    .as_array()
                    .and_then(|choices| {
                        choices
                            .iter()
                            .find(|choice| choice["kind"].as_str() == Some(kind))
                    })
                    .ok_or_else(|| {
                        GooseError::Protocol("native permission choice is missing".into())
                    })?;
                json!({"outcome":"selected","optionId":protocol::required_string(option,"optionId")?})
            };

            let mut accepted = state.checkpoint.clone();
            accepted.approvals.remove(key);
            let frame = RawValue::from_string(
                json!({"jsonrpc":"2.0","id":request["id"],"result":{"outcome":outcome}})
                    .to_string(),
            )
            .expect("JSON value");
            (
                key.clone(),
                state.frames.clone(),
                state.through,
                accepted.encode()?,
                frame,
            )
        };

        match frames.send(through, encoded, frame).await {
            Ok(()) => {
                let mut state = self.state.lock().await;
                state.checkpoint.approvals.remove(&key);
                self.publish_input(&mut state);
                let _ = self
                    .environment
                    .events
                    .send(GooseRuntimeEvent::ApprovalEnded {
                        conversation_id: self.task_id.clone(),
                        approval_id: approval.into(),
                        outcome: ApprovalOutcome::Decided(decision),
                    });
            }
            Err(error) => {
                let error = transport_error(error);
                if matches!(error, GooseError::DispatchUnknown(_)) {
                    self.lost(error.clone()).await;
                }
                return Err(error);
            }
        }

        drop(_outbound);
        if decision == ApprovalDecision::DenyAndStop {
            self.stop_input().await?;
        }
        Ok(())
    }
}

fn normalize(incarnation: &str, key: &str, frame: &Value) -> Result<ApprovalRequest, GooseError> {
    let params = &frame["params"];
    let tool = &params["toolCall"];
    let title = protocol::required_string(tool, "title")?.to_string();
    let choices = params
        .get("options")
        .and_then(Value::as_array)
        .ok_or_else(|| GooseError::Protocol("permission request has no choices".into()))?;

    let mut decisions = Vec::new();
    for choice in choices {
        protocol::required_string(choice, "optionId")?;
        let decision = match protocol::required_string(choice, "kind")? {
            "allow_once" => Some(ApprovalDecision::Allow),
            "reject_once" => Some(ApprovalDecision::Deny),
            _ => None,
        };
        if let Some(decision) = decision
            && !decisions.contains(&decision)
        {
            decisions.push(decision);
        }
    }
    if decisions.is_empty() {
        return Err(GooseError::Protocol(
            "permission request has no supported native choices".into(),
        ));
    }
    if decisions.contains(&ApprovalDecision::Deny) {
        decisions.push(ApprovalDecision::DenyAndStop);
    }
    decisions.push(ApprovalDecision::Cancel);

    let arguments = tool
        .get("rawInput")
        .and_then(Value::as_object)
        .map(|arguments| {
            arguments
                .iter()
                .map(|(name, value)| ApprovalArgument {
                    name: name.clone(),
                    label: name.clone(),
                    value: value.clone(),
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(ApprovalRequest {
        requires_human: false,
        id: approval_id(incarnation, key),
        turn_id: None,
        item_id: None,
        title,
        reason: None,
        detail: ApprovalDetail {
            tool: Some(ApprovalToolDetail {
                server_name: "Goose".into(),
                app_name: None,
                description: None,
                arguments,
            }),
            ..Default::default()
        },
        decisions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn permission_identity_and_choices_never_cross_a_process_or_create_permanent_rules() {
        let frame = json!({"params":{"toolCall":{"title":"Write","rawInput":{"path":"a"}},"options":[
            {"optionId":"persistent","kind":"allow_always"},{"optionId":"yes","kind":"allow_once"},{"optionId":"no","kind":"reject_once"}
        ]}});
        let a = normalize("child", "rpc", &frame).unwrap();
        assert_eq!(
            a.decisions,
            vec![
                ApprovalDecision::Allow,
                ApprovalDecision::Deny,
                ApprovalDecision::DenyAndStop,
                ApprovalDecision::Cancel
            ]
        );
        assert_ne!(a.id, approval_id("other", "rpc"));
        assert_ne!(RpcId::Number(1).key(), RpcId::String("1".into()).key());
        assert!(normalize("child","rpc",&json!({"params":{"toolCall":{"title":"Write"},"options":[{"kind":"allow_always","optionId":"yes"}]}})).is_err());
    }
}
