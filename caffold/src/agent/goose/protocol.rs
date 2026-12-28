//! Goose's ACP messages, session options and typed permission identifiers.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{GooseError, installation::check_version};
use crate::agent::CommandExecution;
pub(super) const PROVIDER: &str = "provider";
pub(super) const MODEL: &str = "model";
pub(super) const THINKING: &str = "thinking_effort";
pub(super) const MODE: &str = "mode";
pub(super) fn initialize() -> Value {
    json!({
        "protocolVersion": 1,
        "clientInfo": {"name": "caffold", "title": "Caffold", "version": env!("CARGO_PKG_VERSION")},
        "clientCapabilities": {
            "mcp": {"http": true},
            "_meta": {"goose": {"customNotifications": true}}
        }
    })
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

pub(super) fn required_string<'a>(value: &'a Value, field: &str) -> Result<&'a str, GooseError> {
    value
        .get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| GooseError::Protocol(format!("missing {field}")))
}

pub(super) fn config<'a>(
    options: &'a [ConfigOption],
    id: &str,
) -> Result<&'a ConfigOption, GooseError> {
    options
        .iter()
        .find(|option| option.id == id)
        .ok_or_else(|| GooseError::Protocol(format!("missing native config option {id}")))
}

pub(super) fn check_initialize(value: &Value) -> Result<(), GooseError> {
    if value["protocolVersion"] != 1
        || value["agentInfo"]["name"] != "goose"
        || value["agentCapabilities"]["loadSession"] != true
        || value["agentCapabilities"]["mcpCapabilities"]["http"] != true
    {
        return Err(GooseError::Protocol(
            "Goose ACP with HTTP MCP and session loading is required".into(),
        ));
    }
    check_version(required_string(&value["agentInfo"], "version")?)
}

pub(super) fn command(input: &Value) -> CommandExecution {
    CommandExecution {
        command: input["command"].as_str().map(str::to_owned),
        cwd: input["cwd"].as_str().map(str::to_owned),
        output: None,
        output_truncated: false,
        exit_code: None,
        duration_ms: None,
        background_task: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initialization_requires_the_native_protocol_and_both_capabilities() {
        let supported = json!({
            "protocolVersion": 1,
            "agentInfo": {"name": "goose", "version": "1.64.0"},
            "agentCapabilities": {"loadSession": true, "mcpCapabilities": {"http": true}}
        });
        assert!(check_initialize(&supported).is_ok());
        for field in [
            "/protocolVersion",
            "/agentInfo/name",
            "/agentInfo/version",
            "/agentCapabilities/loadSession",
            "/agentCapabilities/mcpCapabilities/http",
        ] {
            let mut missing = supported.clone();
            *missing.pointer_mut(field).unwrap() = Value::Null;
            assert!(check_initialize(&missing).is_err(), "{field}");
        }
        assert_ne!(RpcId::Number(1).key(), RpcId::String("1".into()).key());
    }
}
