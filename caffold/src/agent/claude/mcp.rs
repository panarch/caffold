//! Register the same HTTP tools the other agents use through Claude's
//! private stream-json channel. Status includes credentials for every MCP
//! server. Neither status payloads nor control errors belong in diagnostics.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use serde_json::{Value, json};

use super::{ANSWER_TIMEOUT, ClaudeClient, ClaudeError, Session, ThreadStatus, status_of};
use crate::agent::http_mcp::{
    CAFFOLD_MCP_BINDING_HEADER, CAFFOLD_MCP_SERVER_NAME, ISOLATE_CURRENT_TASK_TOOL_NAME,
    RENAME_CURRENT_TASK_TOOL_NAME, TaskMcpBindings, caffold_mcp_tools, valid_binding,
};
use crate::agent::role::{ConversationRole, bot_tools};

pub(super) struct McpServer {
    bindings: TaskMcpBindings,
    endpoint: String,
}

/// A bound header can initialize a session. Release it on cancellation, a
/// failed handshake, replacement or session exit. Signed sessions remain
/// usable across backend replacement under the installation key.
pub(super) struct Binding {
    bindings: TaskMcpBindings,
    header: String,
}

impl Drop for Binding {
    fn drop(&mut self) {
        self.bindings.release(&self.header);
    }
}

pub(crate) fn configure_mcp_tools(tools: &mut [Value]) {
    // Tool search otherwise defers the schemas the first turn needs.
    for tool in tools {
        // Claude Code 2.1.259 drops an entire tool with a top-level oneOf.
        // These Notes tools describe the choice in prose and their shared
        // argument parser still enforces exactly one content source.
        if matches!(
            tool["name"].as_str(),
            Some("create_note" | "update_note_content")
        ) && let Some(schema) = tool["inputSchema"].as_object_mut()
        {
            schema.remove("oneOf");
        }
        if matches!(
            tool["name"].as_str(),
            Some(RENAME_CURRENT_TASK_TOOL_NAME | ISOLATE_CURRENT_TASK_TOOL_NAME)
        ) {
            tool["_meta"]["anthropic/alwaysLoad"] = json!(true);
        }
    }
}

pub(super) fn tool_names(role: ConversationRole) -> Vec<String> {
    let tools = caffold_mcp_tools();
    let tools = match role {
        ConversationRole::Task => tools,
        ConversationRole::Bot => bot_tools(&tools),
    };
    tools
        .into_iter()
        .map(|tool| tool["name"].as_str().expect("Caffold tool name").to_owned())
        .collect()
}

fn unavailable() -> ClaudeError {
    ClaudeError::Agent("Claude could not connect to Caffold tools. The prompt was not sent.".into())
}

impl ClaudeClient {
    pub(crate) fn with_mcp(mut self, bindings: TaskMcpBindings, endpoint: String) -> Self {
        self.bots = bindings.bots.clone();
        self.mcp = Some(Arc::new(McpServer { bindings, endpoint }));
        self
    }

    pub(super) async fn ensure_mcp(&self, session: &Arc<Session>) -> Result<(), ClaudeError> {
        let Some(server) = &self.mcp else {
            // Standalone driver tests have no application router.
            #[cfg(test)]
            if self.inner.runner.is_mock() {
                return Ok(());
            }
            return Err(unavailable());
        };
        tokio::time::timeout(ANSWER_TIMEOUT, server.prepare(session))
            .await
            .map_err(|_| unavailable())?
    }
}

impl McpServer {
    async fn prepare(&self, session: &Session) -> Result<(), ClaudeError> {
        // Hold only this session's registration lock across control requests.
        // The reader needs the session state lock to deliver their answers.
        let mut current = session.mcp.lock().await;
        let status = session.mcp_status().await?;
        let names = tool_names(self.bindings.bots.role(&session.id));
        if let Some(binding) = current.as_ref()
            && self.connected(&status, binding, &names)
        {
            return Ok(());
        }

        // A reattached child has no local binding. Never import a header
        // from status. Rotate it once at the next safe prompt boundary.
        session.can_replace_mcp().await?;
        let next = Binding {
            bindings: self.bindings.clone(),
            header: self.bindings.bind(&session.id),
        };
        let response = session
            .control(json!({
                "subtype": "mcp_set_servers",
                "servers": { (CAFFOLD_MCP_SERVER_NAME): {
                    "type": "http",
                    "url": self.endpoint,
                    "headers": { (CAFFOLD_MCP_BINDING_HEADER): &next.header },
                    "timeout": 60_000
                } }
            }))
            .await
            .map_err(|_| unavailable())?;
        // A successful control response can still contain a connection error.
        if !response.payload["errors"]
            .as_object()
            .is_some_and(|errors| errors.is_empty())
            || !self.connected(&session.mcp_status().await?, &next, &names)
        {
            return Err(unavailable());
        }
        session.can_replace_mcp().await?;
        *current = Some(next);
        Ok(())
    }

    fn connected(&self, server: &Value, binding: &Binding, names: &[String]) -> bool {
        server["status"] == "connected"
            && server["config"]["url"] == self.endpoint
            && server["config"]["headers"][CAFFOLD_MCP_BINDING_HEADER] == binding.header
            && server["tools"].as_array().is_some_and(|tools| {
                tools.len() == names.len()
                    && names
                        .iter()
                        .all(|name| tools.iter().any(|tool| tool["name"] == *name))
            })
    }
}

impl Session {
    async fn can_replace_mcp(&self) -> Result<(), ClaudeError> {
        let state = self.state.lock().await;
        if self.closing.load(Ordering::Relaxed)
            || state.ended
            || state.background_work
            || state.quiet_turn.is_some()
            || state.active_turn.is_some()
            || state.unowned_turn.is_some()
            || !matches!(status_of(&state), ThreadStatus::Idle)
        {
            return Err(ClaudeError::Agent(
                "Claude must be idle to refresh Caffold tools. The prompt was not sent.".into(),
            ));
        }
        Ok(())
    }

    async fn mcp_status(&self) -> Result<Value, ClaudeError> {
        let answer = self
            .control(json!({"subtype":"mcp_status"}))
            .await
            .map_err(|_| unavailable())?;
        let servers = answer.payload["mcpServers"]
            .as_array()
            .ok_or_else(unavailable)?;
        caffold_server(servers).map(|server| server.cloned().unwrap_or_default())
    }
}

/// Setting servers replaces the entire dynamic set. Leave project, user
/// and plugin definitions alone. Refuse a name collision before the first
/// prompt can grant access to the wrong tools.
fn caffold_server(servers: &[Value]) -> Result<Option<&Value>, ClaudeError> {
    let mut found = None;
    for server in servers {
        let dynamic = server["scope"] == "dynamic" || server["source"] == "dynamic";
        if server["name"] == CAFFOLD_MCP_SERVER_NAME {
            if found.is_some()
                || !dynamic
                || server["config"]["type"] != "http"
                || !server["config"]["headers"][CAFFOLD_MCP_BINDING_HEADER]
                    .as_str()
                    .is_some_and(valid_binding)
            {
                return Err(ClaudeError::Agent("The Claude MCP server name 'caffold' is already in use. The prompt was not sent.".into()));
            }
            found = Some(server);
        } else if dynamic || server["transport"] == "sdk" || server["config"]["type"] == "sdk" {
            return Err(ClaudeError::Agent(
                "Cannot replace another dynamic Claude MCP server. The prompt was not sent.".into(),
            ));
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::claude::{ClaudeTurnOptions, MockRunnerHandle, SessionActivity};
    use crate::agent::http_mcp::McpSessionSigner;

    const ENDPOINT: &str = "http://127.0.0.1:5177/api/claude/mcp";

    fn with_http(client: ClaudeClient) -> ClaudeClient {
        client.with_mcp(
            TaskMcpBindings::new(McpSessionSigner::memory()),
            ENDPOINT.into(),
        )
    }

    async fn registrations(runner: &MockRunnerHandle, id: &str) -> Vec<Value> {
        runner
            .heard(id)
            .await
            .into_iter()
            .filter(|f| f["request"]["subtype"] == "mcp_set_servers")
            .collect()
    }

    fn header(frame: &Value) -> &str {
        frame["request"]["servers"]["caffold"]["headers"][CAFFOLD_MCP_BINDING_HEADER]
            .as_str()
            .unwrap()
    }

    #[tokio::test]
    async fn the_first_prompt_waits_for_exact_role_tools_and_keeps_credentials_private() {
        let (client, runner) = ClaudeClient::mock();
        let client = with_http(client);
        let options = ClaudeTurnOptions::default();
        for role in [ConversationRole::Task, ConversationRole::Bot] {
            let id = client
                .start_conversation_for(role, "/project", None, &options)
                .await
                .unwrap()
                .id;
            runner
                .set_mcp_status(&id, vec![json!({"name":"personal", "scope":"user"})])
                .await;
            client
                .start_turn(&id, "begin", &[], &options)
                .await
                .unwrap();
            let frames = runner.heard(&id).await;
            let controls = frames
                .iter()
                .filter_map(|f| f["request"]["subtype"].as_str())
                .collect::<Vec<_>>();
            assert_eq!(
                controls,
                ["initialize", "mcp_status", "mcp_set_servers", "mcp_status"]
            );
            assert_eq!(frames.last().unwrap()["type"], "user");
            let config = &frames[2]["request"]["servers"]["caffold"];
            assert_eq!(config["timeout"], 60_000);
            let binding = header(&frames[2]);
            assert!(client.mcp.as_ref().unwrap().bindings.is_bound(binding));
            let spawn = runner.spawned(&id).await.unwrap();
            assert!(
                !spawn
                    .argv
                    .iter()
                    .any(|arg| arg.contains(binding) || arg.contains("mcp-config"))
            );
            assert!(!spawn.env.values().any(|arg| arg.contains(binding)));
            let allowed = spawn
                .argv
                .windows(2)
                .filter(|p| p[0] == "--allowedTools")
                .map(|p| p[1].strip_prefix("mcp__caffold__").unwrap())
                .collect::<Vec<_>>();
            assert_eq!(allowed, tool_names(role));
            assert_eq!(
                allowed.contains(&"rename_current_bot"),
                role == ConversationRole::Bot
            );
            assert_eq!(
                allowed.contains(&"isolate_current_task"),
                role == ConversationRole::Task
            );
            assert!(!allowed.contains(&"*"));
            runner.exit(&id, Some(0)).await;
            tokio::time::timeout(std::time::Duration::from_secs(2), async {
                while client.mcp.as_ref().unwrap().bindings.is_bound(binding) {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn a_surviving_child_refreshes_once_at_idle_without_replaying_input() {
        let (first, runner) = ClaudeClient::mock();
        let first = with_http(first);
        let options = ClaudeTurnOptions::default();
        let id = first
            .start_conversation("/project", None, &options)
            .await
            .unwrap()
            .id;
        first
            .ensure_mcp(&first.require_session(&id).await.unwrap())
            .await
            .unwrap();
        let old = registrations(&runner, &id).await;
        let next = with_http(first.mock_successor());
        next.open_conversation(&id, "/project", None, &options)
            .await
            .unwrap();
        let session = next.require_session(&id).await.unwrap();
        session.state.lock().await.activity = Some(SessionActivity::Running);
        assert!(next.ensure_mcp(&session).await.is_err());
        assert!(registrations(&runner, &id).await.is_empty());
        session.state.lock().await.activity = Some(SessionActivity::Idle);
        let (a, b) = tokio::join!(next.ensure_mcp(&session), next.ensure_mcp(&session));
        a.unwrap();
        b.unwrap();
        let new = registrations(&runner, &id).await;
        assert_eq!(new.len(), 1);
        assert!(header(&old[0]) != header(&new[0]));
        assert!(runner.prompts(&id).await.is_empty());
    }

    #[tokio::test]
    async fn a_conflict_or_an_inner_connection_error_stops_submission_and_releases_the_binding() {
        let (client, runner) = ClaudeClient::mock();
        let client = with_http(client);
        let options = ClaudeTurnOptions::default();
        let id = client
            .start_conversation("/project", None, &options)
            .await
            .unwrap()
            .id;
        for server in [
            json!({"name":"caffold","scope":"project","config":{"token":"test-secret"}}),
            json!({"name":"caffold","scope":"user"}),
            json!({"name":"another","scope":"dynamic"}),
            json!({"name":"other","config":{"type":"sdk"}}),
        ] {
            runner.set_mcp_status(&id, vec![server]).await;
            let error = client
                .start_turn(&id, "blocked", &[], &options)
                .await
                .unwrap_err();
            assert!(!error.to_string().contains("test-secret"));
        }
        assert!(registrations(&runner, &id).await.is_empty());
        runner.set_mcp_status(&id, Vec::new()).await;
        runner.fail_next_mcp_connection(&id, "test-secret").await;
        let error = client
            .start_turn(&id, "blocked", &[], &options)
            .await
            .unwrap_err();
        assert!(!error.to_string().contains("test-secret"));
        assert!(runner.prompts(&id).await.is_empty());
        let first = registrations(&runner, &id).await;
        assert!(
            !client
                .mcp
                .as_ref()
                .unwrap()
                .bindings
                .is_bound(header(&first[0]))
        );
        client
            .start_turn(&id, "a new request", &[], &options)
            .await
            .unwrap();
        assert_eq!(runner.prompts(&id).await.len(), 1);
        assert_eq!(registrations(&runner, &id).await.len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn preparation_has_one_deadline_even_when_the_control_channel_stalls() {
        let (client, runner) = ClaudeClient::mock();
        let client = with_http(client);
        let options = ClaudeTurnOptions::default();
        let id = client
            .start_conversation("/project", None, &options)
            .await
            .unwrap()
            .id;
        let session = client.require_session(&id).await.unwrap();
        let guard = session.frames.lock().await;
        let start = tokio::time::Instant::now();
        assert!(
            client
                .start_turn(&id, "blocked", &[], &options)
                .await
                .is_err()
        );
        assert_eq!(start.elapsed(), ANSWER_TIMEOUT);
        assert!(runner.prompts(&id).await.is_empty());
        drop(guard);
        client
            .start_turn(&id, "new request", &[], &options)
            .await
            .unwrap();
        assert!(session.pending.lock().await.is_empty());
        assert_eq!(runner.prompts(&id).await.len(), 1);
    }
}
