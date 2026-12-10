//! Antigravity's ACP messages, session instructions and MCP tool metadata.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::AntigravityError;
use crate::agent::http_mcp::{ISOLATE_CURRENT_TASK_TOOL_NAME, RENAME_CURRENT_TASK_TOOL_NAME};
use crate::agent::{CAFFOLD_CLARIFICATION_FEEDBACK, CAFFOLD_SESSION_INSTRUCTIONS, ToolCall};

pub(super) const MODEL: &str = "model";
pub(super) const THINKING: &str = "thought_level";
pub(super) const MODE: &str = "mode";
pub(super) const CALL_MCP_TOOL: &str = "call_mcp_tool";

const FIRST_TURN: &str = "On the first ordinary user request, use the Caffold MCP server's rename_current_task tool to give this Task a concise name for that work. Do this once, then continue the user's request.";

pub(super) fn initialize() -> Value {
    json!({"protocolVersion":1,"clientInfo":{"name":"caffold","title":"Caffold","version":env!("CARGO_PKG_VERSION")},"clientCapabilities":{}})
}

pub(super) fn session_meta(first: bool) -> Value {
    let mut instructions =
        format!("{CAFFOLD_SESSION_INSTRUCTIONS}\n\n{CAFFOLD_CLARIFICATION_FEEDBACK}");
    if first {
        instructions.push_str("\n\n");
        instructions.push_str(FIRST_TURN);
    }
    json!({"antigravity":{"disabledTools":["ask_question"],"systemPrompt":{"append":instructions}}})
}

pub(crate) fn configure_mcp_tool_loading(tools: &mut [Value]) {
    for tool in tools {
        if matches!(
            tool["name"].as_str(),
            Some(RENAME_CURRENT_TASK_TOOL_NAME | ISOLATE_CURRENT_TASK_TOOL_NAME)
        ) {
            tool["_meta"]["antigravity/alwaysLoad"] = json!(true);
        }
    }
}

/// Both ACP and generic native steps carry the target inside the wrapper's input.
pub(super) fn unwrap_mcp_tool_call(mut call: ToolCall) -> ToolCall {
    if call.name == CALL_MCP_TOOL
        && let Some(input) = call.input.as_mut()
        && let Some(server) = input["ServerName"].as_str().filter(|name| !name.is_empty())
        && let Some(tool) = input["ToolName"].as_str().filter(|name| !name.is_empty())
    {
        call.server = Some(server.into());
        call.name = tool.into();
        call.input = input.get_mut("Arguments").map(Value::take);
    }
    call
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConfigOption {
    pub(super) id: String,
    pub(super) current_value: String,
    pub(super) options: Vec<ConfigChoice>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct ConfigChoice {
    pub(super) value: String,
    pub(super) name: String,
    #[serde(default)]
    pub(super) description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SessionState {
    pub(super) session_id: String,
    pub(super) config_options: Vec<ConfigOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConfigResult {
    pub(super) config_options: Vec<ConfigOption>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(untagged)]
pub(super) enum RpcId {
    Number(i64),
    String(String),
}

impl RpcId {
    pub(super) fn key(&self) -> String {
        match self {
            Self::Number(value) => format!("n:{value}"),
            Self::String(value) => format!(
                "s:{}",
                value
                    .as_bytes()
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect::<String>()
            ),
        }
    }
}

pub(super) fn required_string<'a>(
    value: &'a Value,
    field: &str,
) -> Result<&'a str, AntigravityError> {
    value
        .get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| AntigravityError::Protocol(format!("missing {field}")))
}

pub(super) fn config<'a>(
    options: &'a [ConfigOption],
    id: &str,
) -> Result<&'a ConfigOption, AntigravityError> {
    options
        .iter()
        .find(|option| option.id == id)
        .ok_or_else(|| AntigravityError::Protocol(format!("missing native config option {id}")))
}

#[cfg(test)]
mod tests {
    use super::session_meta;

    #[test]
    fn session_metadata_leaves_mcp_loading_to_the_tool_catalog() {
        for first in [true, false] {
            let meta = session_meta(first);
            let options = &meta["antigravity"];
            assert!(options.get("eagerMcpServers").is_none());
            assert!(options.get("forceAllToolsEager").is_none());
        }
    }
}
