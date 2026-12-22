//! Answer app-server requests on the connection that received them. Only approvals
//! need a decision from the Tasks runtime.

use std::collections::{HashMap, hash_map::Entry};

use serde_json::{Value, json};
use tokio::sync::MutexGuard;

use super::contract::{ApprovalKind, approval_request, approval_response};
use super::{CodexServerRequest, CodexThreadClient, CodexThreadError};
use crate::agent::{ApprovalDecision, ApprovalRequest};

/// The driver registers the native request only after Tasks accepts its generation.
pub(crate) struct CodexApproval {
    thread_id: String,
    id: String,
    reply: PendingReply,
}

pub(super) struct PendingReply {
    id: Value,
    kind: ApprovalKind,
    params: Value,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum CodexApprovalError {
    #[error("Codex no longer holds this approval")]
    NotFound,
    #[error("Codex did not offer this decision")]
    InvalidDecision,
    #[error(transparent)]
    Transport(#[from] CodexThreadError),
}

impl CodexThreadClient {
    pub(crate) async fn handle_server_request(
        &self,
        request: CodexServerRequest,
    ) -> Result<Option<CodexApproval>, CodexThreadError> {
        let (id, thread_id, params, kind) = match request {
            CodexServerRequest::UserInput { id, params } => {
                self.redirect_user_input(id, &params).await?;
                return Ok(None);
            }
            CodexServerRequest::CommandExecutionApproval {
                id,
                thread_id,
                params,
            } => (id, thread_id, params, ApprovalKind::Command),
            CodexServerRequest::FileChangeApproval {
                id,
                thread_id,
                params,
            } => (id, thread_id, params, ApprovalKind::FileChange),
            CodexServerRequest::PermissionsApproval {
                id,
                thread_id,
                params,
            } => (id, thread_id, params, ApprovalKind::Permission),
            CodexServerRequest::McpToolApproval {
                id,
                thread_id,
                params,
            } => (id, thread_id, params, ApprovalKind::McpToolCall),
            CodexServerRequest::UnsupportedMcpElicitation { id, reason } => {
                eprintln!("Unsupported Codex MCP elicitation: {reason}");
                self.reject_server_request(id, -32602, &reason).await?;
                return Ok(None);
            }
            CodexServerRequest::Unknown { id, .. } => {
                self.reject_server_request(id, -32601, "Method not found")
                    .await?;
                return Ok(None);
            }
        };

        let approval_id = if kind == ApprovalKind::McpToolCall {
            // JSON formatting distinguishes numeric and string MCP request IDs.
            format!("mcp:{id}")
        } else {
            params
                .get("approvalId")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .or_else(|| id.as_str())
                .map_or_else(|| id.to_string(), str::to_owned)
        };
        Ok(Some(CodexApproval {
            thread_id,
            id: approval_id,
            reply: PendingReply { id, kind, params },
        }))
    }

    pub(crate) async fn resolve_approval(
        &self,
        approval_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), CodexApprovalError> {
        let (id, response) = {
            let mut approvals = self.approvals().await;
            let Entry::Occupied(entry) = approvals.entry(approval_id.to_owned()) else {
                return Err(CodexApprovalError::NotFound);
            };
            let reply = entry.get();
            let response = approval_response(reply.kind, &reply.params, decision)
                .ok_or(CodexApprovalError::InvalidDecision)?;
            (entry.remove().id, response)
        };
        self.respond_to_server_request(id, response).await?;
        Ok(())
    }

    /// A resolution notification carries the wire ID, while Tasks knows the approval ID.
    pub(super) async fn approval_answered_elsewhere(&self, request_id: &Value) -> Option<String> {
        let mut approvals = self.approvals().await;
        let approval_id = approvals
            .iter()
            .find_map(|(id, reply)| (reply.id == *request_id).then(|| id.clone()))?;
        approvals.remove(&approval_id);
        Some(approval_id)
    }

    pub(crate) async fn forget_approval(&self, approval_id: &str) {
        self.approvals().await.remove(approval_id);
    }

    pub(super) async fn has_pending_approval(&self, thread_id: &str) -> bool {
        self.approvals()
            .await
            .values()
            .any(|reply| reply.params["threadId"] == thread_id)
    }

    async fn approvals(&self) -> MutexGuard<'_, HashMap<String, PendingReply>> {
        #[cfg(test)]
        if let Some(mock) = &self.mock {
            return mock.approvals.lock().await;
        }
        self.inner().approvals.lock().await
    }

    pub(super) async fn respond_to_server_request(
        &self,
        request_id: Value,
        result: Value,
    ) -> Result<(), CodexThreadError> {
        #[cfg(test)]
        if let Some(mock) = &self.mock {
            let reply = mock.server_reply.lock().await.take();
            if let Some(reply) = reply {
                let _ = reply.started.send(());
                let _ = reply.gate.await;
                reply.result?;
            }
            mock.server_responses
                .lock()
                .await
                .push((request_id, result));
            return Ok(());
        }
        self.write_message(server_response_message(request_id, result))
            .await
    }

    pub(super) async fn reject_server_request(
        &self,
        request_id: Value,
        code: i64,
        reason: &str,
    ) -> Result<(), CodexThreadError> {
        let request_id = if request_id.is_string() || request_id.is_i64() || request_id.is_u64() {
            request_id
        } else {
            Value::Null
        };
        let message = json!({
            "jsonrpc": "2.0", "id": request_id,
            "error": { "code": code, "message": reason },
        });
        #[cfg(test)]
        if let Some(mock) = &self.mock {
            mock.server_errors.lock().await.push(message);
            return Ok(());
        }
        self.write_message(message).await
    }
}

impl CodexApproval {
    pub(crate) fn id(&self) -> &str {
        &self.id
    }

    /// Once Tasks admits the request, retain everything needed to answer on this
    /// connection and give Tasks its own view of the approval.
    pub(crate) async fn register(
        self,
        client: &CodexThreadClient,
    ) -> (String, ApprovalRequest, Option<u64>) {
        let started_at_ms = self
            .reply
            .params
            .get("startedAtMs")
            .and_then(Value::as_u64)
            .filter(|ms| *ms > 0);
        let request = approval_request(self.id.clone(), self.reply.kind, &self.reply.params);
        client.approvals().await.insert(self.id, self.reply);
        (self.thread_id, request, started_at_ms)
    }
}

fn server_response_message(request_id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": request_id,
        "result": result
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::codex::decode_server_request;

    #[tokio::test]
    async fn a_legacy_rename_receives_method_not_found_on_the_original_numeric_id() {
        let client = CodexThreadClient::mock(Vec::new());
        let request = decode_server_request(
            json!(42),
            "item/tool/call",
            json!({
                "threadId":"thread_1","turnId":"turn_1","callId":"item_1",
                "tool":"rename_current_thread","arguments":{"name":"Do not rename"}
            }),
        )
        .unwrap();

        assert!(
            client
                .handle_server_request(request)
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            client.mock_server_errors().await,
            [json!({"jsonrpc":"2.0","id":42,"error":{"code":-32601,"message":"Method not found"}})]
        );
        assert!(client.mock_requests().await.is_empty());
        assert!(client.mock_server_responses().await.is_empty());
    }

    #[tokio::test]
    async fn a_legacy_isolation_call_ends_as_an_unsupported_request() {
        let client = CodexThreadClient::mock(Vec::new());
        let request = decode_server_request(
            json!(53),
            "item/tool/call",
            json!({
                "threadId":"thread_1","turnId":"turn_1","callId":"item_2",
                "tool":"isolate_current_task","arguments":{}
            }),
        )
        .unwrap();

        assert!(
            client
                .handle_server_request(request)
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            client.mock_server_errors().await,
            [json!({"jsonrpc":"2.0","id":53,"error":{"code":-32601,"message":"Method not found"}})]
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn an_unknown_method_receives_method_not_found_on_the_original_string_id() {
        let client = CodexThreadClient::mock(Vec::new());
        let request = decode_server_request(json!("42"), "future/example", Value::Null).unwrap();

        assert!(
            client
                .handle_server_request(request)
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            client.mock_server_errors().await,
            [
                json!({"jsonrpc":"2.0","id":"42","error":{"code":-32601,"message":"Method not found"}})
            ]
        );
    }

    #[tokio::test]
    async fn an_unrepresentable_decision_keeps_the_original_request_answerable() {
        let client = CodexThreadClient::mock(Vec::new());
        let request = decode_server_request(
            json!("file-1"),
            "item/fileChange/requestApproval",
            json!({"threadId":"thread_1","approvalId":"approval-1"}),
        )
        .unwrap();
        let approval = client
            .handle_server_request(request)
            .await
            .unwrap()
            .unwrap();
        approval.register(&client).await;

        assert!(matches!(
            client
                .resolve_approval("approval-1", ApprovalDecision::Cancel)
                .await,
            Err(CodexApprovalError::InvalidDecision)
        ));
        assert!(client.mock_server_responses().await.is_empty());

        client
            .resolve_approval("approval-1", ApprovalDecision::Deny)
            .await
            .unwrap();
        assert_eq!(
            client.mock_server_responses().await,
            [(json!("file-1"), json!({"decision":"decline"}))]
        );
    }

    #[test]
    fn builds_server_request_response_message() {
        assert_eq!(
            server_response_message(json!(11), json!({ "decision": "accept" })),
            json!({
                "jsonrpc": "2.0",
                "id": 11,
                "result": {
                    "decision": "accept"
                }
            })
        );
    }
}
