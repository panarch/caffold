//! The tools Caffold serves the agent.
//!
//! An in-process MCP server, declared on every hello. The chatter —
//! handshake, discovery, notifications — is answered here, where it has one
//! true answer; a tool call is published for the application to do and to
//! answer back through [`ClaudeClient::answer_tool_ask`].

use crate::agent::role::{ConversationRole, bot_tools};
use std::sync::Arc;

use serde_json::{Value, json};

use super::{
    ClaudeClient, ClaudeError, ClaudeRuntimeEvent, ControlRequestFrame, Session, protocol,
};
use crate::agent::browser_tools::{self, BrowserCall};
use crate::agent::call_tools;
use crate::agent::history::{
    BotHistoryArguments, HistoryArguments, READ_BOT_HISTORY_TOOL_NAME, READ_TASK_HISTORY_TOOL_NAME,
};
use crate::agent::http_mcp::{
    IsolateCurrentTaskArguments, READ_CURRENT_TASK_AGENT_SETTINGS_TOOL_NAME,
};
use crate::agent::notes_tools::{NotesToolCall, notes_tool_call};
use crate::agent::task_management_tools::{TaskManagementCall, task_management_call};

/// One call of a Caffold-served tool, carrying everything answering it needs.
#[derive(Debug, Clone)]
pub(crate) struct ToolAsk {
    /// The control frame the answer closes.
    request_id: String,
    /// The MCP request inside it, echoed back in the answer.
    mcp_id: Value,
    pub(crate) asked: AskedTool,
}

/// The closed set of things an agent may ask Caffold to do.
///
/// A set rather than a name: like [`Driver`], a tool one release serves and
/// another does not should fail as a missing arm where the doing is, not pass
/// as a string.
#[derive(Debug, Clone)]
pub(crate) enum AskedTool {
    RenameTask { name: String },
    IsolateTask(IsolateCurrentTaskArguments),
    ReadTaskName,
    VoiceCall(String, Value),
    ReadTaskAgentSettings,
    ReadTaskHistory(HistoryArguments),
    ReadBotHistory(BotHistoryArguments),
    Notes(NotesToolCall),
    Browser(BrowserCall),
    ManageTask(Box<TaskManagementCall>),
}

impl ClaudeClient {
    /// Answer a tool the agent called, after the application did the thing —
    /// or could not.
    pub(crate) async fn answer_tool_ask(
        &self,
        conversation_id: &str,
        ask: &ToolAsk,
        outcome: &Result<String, String>,
    ) -> Result<(), ClaudeError> {
        let session = self.require_session(conversation_id).await?;
        session
            .send(protocol::mcp_tool_outcome(
                &ask.request_id,
                &ask.mcp_id,
                outcome,
            ))
            .await
    }

    /// Retitle the agent's own session, so the name Caffold keeps is also the
    /// name the agent's own surfaces show.
    pub(crate) async fn rename_conversation(
        &self,
        conversation_id: &str,
        title: &str,
    ) -> Result<(), ClaudeError> {
        let session = self.require_session(conversation_id).await?;
        session
            .control(protocol::rename_session_request(title))
            .await
            .map(|_| ())
    }

    /// One message for the MCP server Caffold hosts in this process.
    ///
    /// The chatter — handshake, discovery, notifications — is answered here,
    /// because it has one true answer and no meaning to anyone else. A tool
    /// call is the agent asking Caffold to do something, so it is published
    /// for the application to do and to answer through
    /// [`ClaudeClient::answer_tool_ask`].
    pub(super) async fn handle_mcp_message(
        &self,
        session: &Arc<Session>,
        frame: ControlRequestFrame,
    ) {
        let request_id = frame.request_id;
        if frame.request.server_name.as_deref() != Some(protocol::MCP_SERVER_NAME) {
            // A server Caffold never declared. There is nothing sensible to
            // say for it, only something to unblock.
            let _ = session
                .send(protocol::control_response(&request_id, json!({})))
                .await;
            return;
        }

        let message = frame.request.message;
        let method = message.get("method").and_then(Value::as_str);
        let mcp_id = message.get("id").cloned().unwrap_or(Value::Null);
        let (Some(method), false) = (method, mcp_id.is_null()) else {
            // A notification — or a reply, which a server is not sent — asks
            // for nothing back beyond the acknowledgement.
            let _ = session
                .send(protocol::mcp_notification_ack(&request_id))
                .await;
            return;
        };

        let role = self.bots.role(&session.id);
        let answered = match method {
            "initialize" => protocol::mcp_result(
                &request_id,
                &mcp_id,
                protocol::mcp_initialize_result(&message),
            ),
            "tools/list" => {
                let mut listing = protocol::mcp_tool_listing();
                if role == ConversationRole::Bot {
                    listing["tools"] = json!(bot_tools(
                        listing["tools"].as_array().expect("Claude tool catalog")
                    ));
                }
                protocol::mcp_result(&request_id, &mcp_id, listing)
            }
            "tools/call" => match tool_ask_for(role, &message, &request_id, &mcp_id) {
                Ok(ask) => {
                    self.publish(ClaudeRuntimeEvent::ToolAsked {
                        conversation_id: session.id.clone(),
                        ask,
                    });
                    return;
                }
                Err(trouble) => protocol::mcp_tool_outcome(&request_id, &mcp_id, &Err(trouble)),
            },
            method => protocol::mcp_method_refused(&request_id, &mcp_id, method),
        };
        let _ = session.send(answered).await;
    }
}

/// What a `tools/call` asks for, in Caffold's words.
///
/// The shape is checked here — a call to a tool Caffold serves, with the
/// arguments its schema promises — and what the ask means is judged where it
/// is done, by the application.
#[cfg(test)]
fn tool_ask(message: &Value, request_id: &str, mcp_id: &Value) -> Result<ToolAsk, String> {
    tool_ask_for(ConversationRole::Task, message, request_id, mcp_id)
}

fn tool_ask_for(
    role: ConversationRole,
    message: &Value,
    request_id: &str,
    mcp_id: &Value,
) -> Result<ToolAsk, String> {
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let tool = params
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let tool = role.resolve(tool)?;

    if let Some(call) = browser_tools::parse(tool, params.get("arguments").unwrap_or(&json!({}))) {
        return Ok(ToolAsk {
            request_id: request_id.to_owned(),
            mcp_id: mcp_id.clone(),
            asked: AskedTool::Browser(call?),
        });
    }
    if let Some(call) = notes_tool_call(tool, params.get("arguments").unwrap_or(&Value::Null)) {
        return Ok(ToolAsk {
            request_id: request_id.to_string(),
            mcp_id: mcp_id.clone(),
            asked: AskedTool::Notes(call?),
        });
    }
    if let Some(call) = task_management_call(tool, params.get("arguments").unwrap_or(&Value::Null))
    {
        return Ok(ToolAsk {
            request_id: request_id.to_owned(),
            mcp_id: mcp_id.clone(),
            asked: AskedTool::ManageTask(Box::new(call?)),
        });
    }

    let asked = match tool {
        name if call_tools::contains(name) => AskedTool::VoiceCall(
            name.into(),
            params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({})),
        ),
        READ_BOT_HISTORY_TOOL_NAME => AskedTool::ReadBotHistory(BotHistoryArguments::parse(
            params.get("arguments").cloned().unwrap_or(Value::Null),
        )?),
        READ_TASK_HISTORY_TOOL_NAME => AskedTool::ReadTaskHistory(HistoryArguments::parse(
            params.get("arguments").cloned().unwrap_or(Value::Null),
        )?),
        protocol::RENAME_CURRENT_TASK_TOOL_NAME => {
            let Some(name) = params
                .get("arguments")
                .and_then(|arguments| arguments.get("name"))
                .and_then(Value::as_str)
            else {
                return Err("The new task name must be a non-empty string.".to_string());
            };
            AskedTool::RenameTask {
                name: name.to_string(),
            }
        }
        protocol::ISOLATE_CURRENT_TASK_TOOL_NAME => {
            let arguments = params.get("arguments").unwrap_or(&Value::Null);
            let malformed = || {
                "Arguments must use optional non-empty `branchName` and `baseRef` values plus \
                 a boolean `includeChanges`."
                    .to_string()
            };
            let optional_text = |field: &str| match arguments.get(field) {
                None | Some(Value::Null) => Ok(None),
                Some(Value::String(text)) => Ok(Some(text.clone())),
                Some(_) => Err(malformed()),
            };
            let include_changes = match arguments.get("includeChanges") {
                None | Some(Value::Null) => false,
                Some(Value::Bool(include_changes)) => *include_changes,
                Some(_) => return Err(malformed()),
            };
            AskedTool::IsolateTask(IsolateCurrentTaskArguments {
                branch_name: optional_text("branchName")?,
                base_ref: optional_text("baseRef")?,
                include_changes,
                continue_with: IsolateCurrentTaskArguments::parse_continuation(arguments)?,
            })
        }
        protocol::READ_CURRENT_TASK_NAME_TOOL_NAME => match params.get("arguments") {
            None | Some(Value::Null) => AskedTool::ReadTaskName,
            Some(Value::Object(given)) if given.is_empty() => AskedTool::ReadTaskName,
            Some(_) => return Err(format!("`{tool}` takes no arguments.")),
        },
        READ_CURRENT_TASK_AGENT_SETTINGS_TOOL_NAME => match params.get("arguments") {
            None | Some(Value::Null) => AskedTool::ReadTaskAgentSettings,
            Some(Value::Object(given)) if given.is_empty() => AskedTool::ReadTaskAgentSettings,
            Some(_) => return Err(format!("`{tool}` takes no arguments.")),
        },
        tool => return Err(format!("Caffold does not serve the tool `{tool}`.")),
    };
    Ok(ToolAsk {
        request_id: request_id.to_string(),
        mcp_id: mcp_id.clone(),
        asked,
    })
}

#[cfg(test)]
mod tests {
    use crate::agent::notes_tools::NoteContent;
    use crate::agent::task_management_tools::board::BoardCall;
    use crate::agent::task_management_tools::{MembershipAction, PromptTarget};

    use serde_json::json;

    use super::super::test_support::*;
    use super::*;

    fn mcp_frame(id: u64, method: &str, params: Value) -> Value {
        json!({
            "type": "control_request",
            "request_id": format!("agent-{id}"),
            "request": {
                "subtype": "mcp_message",
                "server_name": "caffold",
                "message": { "jsonrpc": "2.0", "id": id, "method": method, "params": params },
            },
        })
    }

    fn mcp_response_in(frame: &Value) -> &Value {
        &frame["response"]["response"]["mcp_response"]
    }

    #[tokio::test]
    async fn the_mcp_chatter_is_answered_where_it_arrives() {
        // Handshake and discovery have one true answer each; nothing should
        // wait on the application to give it.
        let (_client, runner, _events) = watching().await;

        runner
            .say(
                SESSION,
                mcp_frame(1, "initialize", json!({ "protocolVersion": "2031-01-01" })),
            )
            .await;
        let shaken = wrote(&runner, |frame| mcp_response_in(frame)["id"] == 1).await;
        let result = &mcp_response_in(&shaken)["result"];
        assert_eq!(result["protocolVersion"], "2031-01-01");
        assert_eq!(result["serverInfo"]["name"], "caffold");

        runner
            .say(SESSION, mcp_frame(2, "tools/list", json!({})))
            .await;
        let listed = wrote(&runner, |frame| mcp_response_in(frame)["id"] == 2).await;
        assert_eq!(
            mcp_response_in(&listed)["result"]["tools"][0]["name"],
            "rename_current_task"
        );
        let tools = mcp_response_in(&listed)["result"]["tools"]
            .as_array()
            .unwrap();
        assert!(!tools.iter().any(|t| t["name"] == "archive_task"));
        assert!(!tools.iter().any(|t| t["name"] == "restore_task"));
        assert!(!tools.iter().any(|t| t["name"] == "subscribe_task"));
        assert!(tools.iter().any(|t| t["name"] == "create_task"));
        for name in [
            "create_bot",
            "create_schedule",
            "list_schedules",
            "read_schedule",
            "cancel_schedule",
            "replace_schedule",
            "list_schedule_runs",
        ] {
            assert!(!tools.iter().any(|t| t["name"] == name));
        }
        assert!(!tools.iter().any(|t| t["name"] == "unsubscribe_task"));
        let list = tools.iter().find(|t| t["name"] == "list_tasks").unwrap();
        assert!(
            list["inputSchema"]["properties"]
                .get("subscribedOnly")
                .is_none()
        );
    }

    #[tokio::test]
    async fn a_bot_lists_its_own_tools_and_cannot_call_task_only_names() {
        let (client, runner, _events) = watching().await;
        client.bots.register(SESSION);
        runner
            .say(SESSION, mcp_frame(1, "tools/list", json!({})))
            .await;
        let reply = wrote(&runner, |frame| mcp_response_in(frame)["id"] == 1).await;
        let tools = mcp_response_in(&reply)["result"]["tools"]
            .as_array()
            .unwrap();
        let rename = tools
            .iter()
            .find(|t| t["name"] == "rename_current_bot")
            .unwrap();
        assert_eq!(rename["_meta"]["anthropic/alwaysLoad"], true);
        assert!(!tools.iter().any(|t| t["name"] == "isolate_current_task"));
        assert!(tools.iter().any(|t| t["name"] == "archive_task"));
        assert!(tools.iter().any(|t| t["name"] == "restore_task"));
        assert!(tools.iter().any(|t| t["name"] == "subscribe_task"));
        for name in [
            "create_task",
            "create_bot",
            "create_schedule",
            "list_schedules",
            "read_schedule",
            "cancel_schedule",
            "replace_schedule",
            "list_schedule_runs",
        ] {
            assert!(tools.iter().any(|t| t["name"] == name));
        }
        assert!(tools.iter().any(|t| t["name"] == "unsubscribe_task"));
        let list = tools.iter().find(|t| t["name"] == "list_tasks").unwrap();
        assert!(
            list["inputSchema"]["properties"]
                .get("subscribedOnly")
                .is_some()
        );

        let message = json!({"params": {"name": "read_current_bot_name"}});
        let ask = tool_ask_for(ConversationRole::Bot, &message, "agent-2", &json!(2)).unwrap();
        assert!(matches!(ask.asked, AskedTool::ReadTaskName));

        let message = json!({"params": {"name": "isolate_current_task", "arguments": {}}});
        assert!(tool_ask_for(ConversationRole::Bot, &message, "agent-3", &json!(3)).is_err());

        let message =
            json!({"params": {"name": "rename_current_task", "arguments":{"name":"ignored"}}});
        assert!(tool_ask_for(ConversationRole::Bot, &message, "agent-4", &json!(4)).is_err());
    }

    #[test]
    fn voice_calls_require_the_bot_role_even_for_direct_calls() {
        for tool in call_tools::definitions() {
            let args = json!({"callId":"call"});
            let request = json!({"params":{"name":tool["name"],"arguments":args}});
            assert!(tool_ask_for(ConversationRole::Task, &request, "task", &json!(1)).is_err());
            let ask = tool_ask_for(ConversationRole::Bot, &request, "bot", &json!(1)).unwrap();
            let AskedTool::VoiceCall(name, received) = ask.asked else {
                panic!("expected a voice tool");
            };
            assert_eq!(name, tool["name"]);
            assert_eq!(received, args);
        }
    }

    #[test]
    fn list_bots_routes_both_claude_roles_to_the_same_lookup() {
        let request = json!({"params":{"name":"list_bots","arguments":{"query":"PM"}}});
        for role in [ConversationRole::Task, ConversationRole::Bot] {
            let ask = tool_ask_for(role, &request, "lookup", &json!(1)).unwrap();
            let AskedTool::ManageTask(call) = ask.asked else {
                panic!("expected a bot lookup");
            };
            assert_eq!(
                *call,
                TaskManagementCall::ListBots {
                    query: Some("PM".into())
                }
            );
        }
    }

    #[test]
    fn only_a_bot_can_request_bot_creation_through_claude() {
        let request = json!({"params":{"name":"create_bot","arguments":{}}});
        let denied = tool_ask_for(ConversationRole::Task, &request, "t", &json!(1));
        assert_eq!(denied.unwrap_err(), "Only bots can call create_bot.");

        let ask = tool_ask_for(ConversationRole::Bot, &request, "b", &json!(2)).unwrap();
        let AskedTool::ManageTask(call) = ask.asked else {
            panic!("expected bot creation");
        };
        assert_eq!(
            *call,
            TaskManagementCall::CreateBot {
                workspace_id: None,
                title_source: String::new(),
                provider: None,
                selection: Default::default(),
            }
        );
    }

    #[test]
    fn only_a_bot_can_schedule_through_claude() {
        for (name, arguments) in [
            (
                "create_schedule",
                json!({"name":"n","prompt":"p","dtstart":"20990101T000000Z"}),
            ),
            (
                "replace_schedule",
                json!({"scheduleId":"s","name":"n","prompt":"q"}),
            ),
            ("list_schedules", json!({})),
            ("read_schedule", json!({"scheduleId":"s"})),
            ("cancel_schedule", json!({"scheduleId":"s"})),
            ("list_schedule_runs", json!({"cursor":"page"})),
        ] {
            let ask = json!({"params":{"name":name,"arguments":arguments}});
            assert!(tool_ask_for(ConversationRole::Task, &ask, "t", &json!(1)).is_err());
            let call = tool_ask_for(ConversationRole::Bot, &ask, "b", &json!(1)).unwrap();
            assert!(
                matches!(call.asked,AskedTool::ManageTask(ref command) if matches!(**command,TaskManagementCall::Schedule(_)))
            );
        }
    }

    #[test]
    fn only_a_bot_can_request_membership_changes_through_claude() {
        let archive = json!({"params":{"name":"archive_task","arguments":{"taskId":"T"}}});
        let denied = tool_ask_for(ConversationRole::Task, &archive, "a", &json!(1));
        assert!(denied.is_err());
        let ask = tool_ask_for(ConversationRole::Bot, &archive, "b", &json!(2)).unwrap();
        let AskedTool::ManageTask(call) = ask.asked else {
            panic!("expected an archive request");
        };
        assert_eq!(
            *call,
            TaskManagementCall::ChangeMembership {
                action: MembershipAction::Archive,
                task_id: "T".into(),
            }
        );

        let restore = json!({"params":{"name":"restore_task","arguments":{"taskId":"T"}}});
        let denied = tool_ask_for(ConversationRole::Task, &restore, "c", &json!(3));
        assert!(denied.is_err());
        let ask = tool_ask_for(ConversationRole::Bot, &restore, "d", &json!(4)).unwrap();
        let AskedTool::ManageTask(call) = ask.asked else {
            panic!("expected a restore request");
        };
        assert_eq!(
            *call,
            TaskManagementCall::ChangeMembership {
                action: MembershipAction::Restore,
                task_id: "T".into(),
            }
        );
    }

    #[test]
    fn a_task_can_ask_for_a_named_board_read_but_not_for_other_board_tools() {
        let read = json!({"params":{"name":"get_issues","arguments":{"workspaceId":"B","issueIds":["I"]}}});
        let ask = tool_ask_for(ConversationRole::Task, &read, "a", &json!(1)).unwrap();
        let AskedTool::ManageTask(call) = ask.asked else {
            panic!("expected a board read");
        };
        assert_eq!(
            *call,
            TaskManagementCall::Board(BoardCall::Issues {
                workspace_id: Some("B".into()),
                issue_ids: vec!["I".into()],
            })
        );

        for (name, arguments) in [
            ("list_closed_issues", json!({})),
            ("close_issues", json!({"issueIds":["I"]})),
        ] {
            let ask = json!({"params":{"name":name,"arguments":arguments}});
            let denied = tool_ask_for(ConversationRole::Task, &ask, "b", &json!(2));
            assert_eq!(denied.unwrap_err(), format!("Only bots can call {name}."));
        }
    }

    #[tokio::test]
    async fn a_tool_call_is_published_for_the_application_and_answered_through_the_client() {
        let (client, runner, mut events) = watching().await;

        runner
            .say(
                SESSION,
                mcp_frame(
                    3,
                    "tools/call",
                    json!({
                        "name": "rename_current_task",
                        "arguments": { "name": "A better name" },
                    }),
                ),
            )
            .await;
        let ask = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if let Ok(ClaudeRuntimeEvent::ToolAsked {
                    conversation_id,
                    ask,
                }) = events.recv().await
                {
                    assert_eq!(conversation_id, SESSION);
                    return ask;
                }
            }
        })
        .await
        .expect("the ask reaches the application");
        let AskedTool::RenameTask { name } = &ask.asked else {
            panic!("a rename call asks for a rename: {:?}", ask.asked);
        };
        assert_eq!(name, "A better name");

        client
            .answer_tool_ask(SESSION, &ask, &Ok("Renamed.".to_string()))
            .await
            .expect("the answer goes back");
        let answered = wrote(&runner, |frame| mcp_response_in(frame)["id"] == 3).await;
        let result = &mcp_response_in(&answered)["result"];
        assert_eq!(result["content"][0]["text"], "Renamed.");
        assert!(result.get("isError").is_none());
    }

    #[tokio::test]
    async fn task_management_reaches_the_application_from_the_claude_session() {
        let (_client, runner, mut events) = watching().await;
        runner
            .say(
                SESSION,
                mcp_frame(
                    22,
                    "tools/call",
                    json!({"name":"send_task_prompt","arguments":{"taskId":"target", "prompt":"Check it.", "permissionMode":"caffold:decides", "muteCompletionPush":true}}),
                ),
            )
            .await;
        let ask = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if let Ok(ClaudeRuntimeEvent::ToolAsked {
                    conversation_id,
                    ask,
                }) = events.recv().await
                {
                    break (conversation_id, ask);
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(ask.0, SESSION);
        let AskedTool::ManageTask(call) = ask.1.asked else {
            panic!("expected a management call")
        };
        let TaskManagementCall::SendTaskPrompt(prompt) = *call else {
            panic!("expected a prompt")
        };
        assert_eq!(prompt.target, PromptTarget::Task("target".into()));
        assert_eq!(
            prompt.selection.permission_mode.as_deref(),
            Some("caffold:decides")
        );
        assert!(prompt.mute_completion_push);

        runner
            .say(
                SESSION,
                mcp_frame(
                    23,
                    "tools/call",
                    json!({"name":"send_task_prompt","arguments":{
                        "taskId":"target", "prompt":"reply", "expectedTurnId":"t"
                    }}),
                ),
            )
            .await;
        let refused = wrote(&runner, |frame| mcp_response_in(frame)["id"] == 23).await;
        let result = &mcp_response_in(&refused)["result"];
        assert_eq!(result["isError"], true);
        assert_eq!(
            result["content"][0]["text"],
            "send_task_prompt does not accept expectedTurnId."
        );
    }

    #[test]
    fn browser_setup_accepts_a_call_without_an_arguments_member() {
        let message = json!({
            "method": "tools/call",
            "params": { "name": "get_browser_setup" }
        });

        let ask = tool_ask(&message, "agent-1", &json!(1)).unwrap();
        assert!(matches!(ask.asked, AskedTool::Browser(BrowserCall::Setup)));
    }

    #[tokio::test]
    async fn a_notes_tool_call_is_published_with_its_checked_arguments() {
        let (_client, runner, mut events) = watching().await;

        runner
            .say(
                SESSION,
                mcp_frame(
                    6,
                    "tools/call",
                    json!({
                        "name": "create_note",
                        "arguments": { "name": " Decisions ", "content": "# Decisions\n" },
                    }),
                ),
            )
            .await;
        let ask = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if let Ok(ClaudeRuntimeEvent::ToolAsked { ask, .. }) = events.recv().await {
                    return ask;
                }
            }
        })
        .await
        .expect("the Notes call reaches the application");
        assert!(matches!(
            ask.asked,
            AskedTool::Notes(NotesToolCall::CreateNote { ref name, ref content, directory_id: None })
                if name == "Decisions" && content == &NoteContent::Text("# Decisions\n".to_string())
        ));
    }

    #[tokio::test]
    async fn a_notes_tool_call_with_malformed_arguments_is_refused_with_nobody_asked() {
        let (_client, runner, _events) = watching().await;

        runner
            .say(
                SESSION,
                mcp_frame(
                    7,
                    "tools/call",
                    json!({ "name": "rename_note", "arguments": { "noteId": "note", "name": " " } }),
                ),
            )
            .await;
        let refused = wrote(&runner, |frame| mcp_response_in(frame)["id"] == 7).await;
        let result = &mcp_response_in(&refused)["result"];
        assert_eq!(result["isError"], true);
        assert_eq!(
            result["content"][0]["text"],
            "`name` must be a non-empty string."
        );
    }

    #[tokio::test]
    async fn a_tool_caffold_does_not_serve_is_refused_with_nobody_asked() {
        let (_client, runner, _events) = watching().await;

        runner
            .say(
                SESSION,
                mcp_frame(4, "tools/call", json!({ "name": "drop_all_tables" })),
            )
            .await;
        let refused = wrote(&runner, |frame| mcp_response_in(frame)["id"] == 4).await;
        let result = &mcp_response_in(&refused)["result"];
        assert_eq!(result["isError"], true);
        assert_eq!(
            result["content"][0]["text"],
            "Caffold does not serve the tool `drop_all_tables`."
        );
    }

    #[tokio::test]
    async fn an_mcp_notification_is_acknowledged_and_asks_nothing_of_anyone() {
        let (_client, runner, _events) = watching().await;

        runner
            .say(
                SESSION,
                json!({
                    "type": "control_request",
                    "request_id": "agent-10",
                    "request": {
                        "subtype": "mcp_message",
                        "server_name": "caffold",
                        "message": { "jsonrpc": "2.0", "method": "notifications/initialized" },
                    },
                }),
            )
            .await;
        let acknowledged = wrote(&runner, |frame| {
            frame["type"] == "control_response" && frame["response"]["request_id"] == "agent-10"
        })
        .await;
        assert_eq!(mcp_response_in(&acknowledged)["result"], json!({}));
    }

    #[tokio::test]
    async fn a_message_for_a_server_caffold_never_declared_is_unblocked_and_no_more() {
        let (_client, runner, _events) = watching().await;

        runner
            .say(
                SESSION,
                json!({
                    "type": "control_request",
                    "request_id": "agent-11",
                    "request": {
                        "subtype": "mcp_message",
                        "server_name": "somebody-else",
                        "message": { "jsonrpc": "2.0", "id": 11, "method": "tools/list" },
                    },
                }),
            )
            .await;
        let unblocked = wrote(&runner, |frame| {
            frame["type"] == "control_response" && frame["response"]["request_id"] == "agent-11"
        })
        .await;
        assert!(
            unblocked["response"]["response"]
                .get("mcp_response")
                .is_none(),
            "an undeclared server gets an unblocking nothing, not an answer"
        );
    }

    #[tokio::test]
    async fn renaming_the_agents_session_asks_the_agent_in_its_own_subtype() {
        let (client, runner, _events) = watching().await;

        client
            .rename_conversation(SESSION, "A better name")
            .await
            .expect("the agent accepts the title");

        let asked = runner
            .heard(SESSION)
            .await
            .into_iter()
            .find(|frame| frame["request"]["subtype"] == "rename_session")
            .expect("the title change is asked of the agent");
        assert_eq!(asked["request"]["title"], "A better name");
    }

    #[tokio::test]
    async fn an_isolate_call_is_published_with_what_was_asked_for() {
        let (_client, runner, mut events) = watching().await;

        runner
            .say(
                SESSION,
                mcp_frame(
                    6,
                    "tools/call",
                    json!({
                        "name": "isolate_current_task",
                        "arguments": {
                            "branchName": "fix/limit-offset",
                            "baseRef": "origin/main",
                        },
                    }),
                ),
            )
            .await;

        let ask = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if let Ok(ClaudeRuntimeEvent::ToolAsked { ask, .. }) = events.recv().await {
                    return ask;
                }
            }
        })
        .await
        .expect("the ask reaches the application");
        let AskedTool::IsolateTask(IsolateCurrentTaskArguments {
            branch_name,
            base_ref,
            include_changes,
            ..
        }) = &ask.asked
        else {
            panic!("an isolate call asks for isolation: {:?}", ask.asked);
        };
        assert_eq!(branch_name.as_deref(), Some("fix/limit-offset"));
        assert_eq!(base_ref.as_deref(), Some("origin/main"));
        assert!(!include_changes, "unasked, changes stay where they are");
    }

    #[tokio::test]
    async fn an_isolate_call_with_arguments_of_the_wrong_shape_is_refused() {
        let (_client, runner, _events) = watching().await;

        runner
            .say(
                SESSION,
                mcp_frame(
                    7,
                    "tools/call",
                    json!({
                        "name": "isolate_current_task",
                        "arguments": { "includeChanges": "yes" },
                    }),
                ),
            )
            .await;

        let refused = wrote(&runner, |frame| {
            frame["response"]["response"]["mcp_response"]["id"] == 7
        })
        .await;
        let result = &refused["response"]["response"]["mcp_response"]["result"];
        assert_eq!(result["isError"], true);
        assert_eq!(
            result["content"][0]["text"],
            "Arguments must use optional non-empty `branchName` and `baseRef` values plus \
             a boolean `includeChanges`."
        );
    }

    #[tokio::test]
    async fn a_read_name_call_is_published_for_the_application_to_answer() {
        let (_client, runner, mut events) = watching().await;

        runner
            .say(
                SESSION,
                mcp_frame(8, "tools/call", json!({ "name": "read_current_task_name" })),
            )
            .await;

        let ask = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if let Ok(ClaudeRuntimeEvent::ToolAsked { ask, .. }) = events.recv().await {
                    return ask;
                }
            }
        })
        .await
        .expect("the ask reaches the application");
        assert!(
            matches!(ask.asked, AskedTool::ReadTaskName),
            "{:?}",
            ask.asked
        );
    }

    #[tokio::test]
    async fn a_read_name_call_carrying_arguments_is_refused_with_nobody_asked() {
        let (_client, runner, _events) = watching().await;

        runner
            .say(
                SESSION,
                mcp_frame(
                    9,
                    "tools/call",
                    json!({
                        "name": "read_current_task_name",
                        "arguments": { "taskId": "another" },
                    }),
                ),
            )
            .await;

        let refused = wrote(&runner, |frame| mcp_response_in(frame)["id"] == 9).await;
        let result = &mcp_response_in(&refused)["result"];
        assert_eq!(result["isError"], true);
        assert_eq!(
            result["content"][0]["text"],
            "`read_current_task_name` takes no arguments."
        );
    }

    #[tokio::test]
    async fn a_read_agent_settings_call_is_published_for_the_application_to_answer() {
        let (_client, runner, mut events) = watching().await;

        for params in [
            json!({ "name": "read_current_task_agent_settings" }),
            json!({ "name": "read_current_task_agent_settings", "arguments": {} }),
        ] {
            runner
                .say(SESSION, mcp_frame(10, "tools/call", params.clone()))
                .await;

            let ask = tokio::time::timeout(REPORT_TIMEOUT, async {
                loop {
                    if let Ok(ClaudeRuntimeEvent::ToolAsked { ask, .. }) = events.recv().await {
                        return ask;
                    }
                }
            })
            .await
            .expect("the ask reaches the application");
            assert!(
                matches!(ask.asked, AskedTool::ReadTaskAgentSettings),
                "{params}: {:?}",
                ask.asked
            );
        }
    }

    #[tokio::test]
    async fn a_read_agent_settings_call_carrying_arguments_is_refused_with_nobody_asked() {
        let (_client, runner, _events) = watching().await;

        runner
            .say(
                SESSION,
                mcp_frame(
                    11,
                    "tools/call",
                    json!({
                        "name": "read_current_task_agent_settings",
                        "arguments": { "taskId": "another" },
                    }),
                ),
            )
            .await;

        let refused = wrote(&runner, |frame| mcp_response_in(frame)["id"] == 11).await;
        let result = &mcp_response_in(&refused)["result"];
        assert_eq!(result["isError"], true);
        assert_eq!(
            result["content"][0]["text"],
            "`read_current_task_agent_settings` takes no arguments."
        );
    }
}
