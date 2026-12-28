//! Catalog of Caffold's Task, Notes and browser tools for HTTP MCP clients.

use serde::Deserialize;
use serde_json::{Value, json};

use crate::agent::notes_tools::notes_tool_specs;
use crate::agent::task_management_tools;
use crate::agent::{browser_tools, history, preview_tools};

pub(crate) const RENAME_CURRENT_TASK_TOOL_NAME: &str = "rename_current_task";
pub(crate) const ISOLATE_CURRENT_TASK_TOOL_NAME: &str = "isolate_current_task";
pub(crate) const READ_CURRENT_TASK_NAME_TOOL_NAME: &str = "read_current_task_name";
pub(crate) const READ_CURRENT_TASK_AGENT_SETTINGS_TOOL_NAME: &str =
    "read_current_task_agent_settings";

pub(in crate::agent) struct McpToolSpec {
    pub(in crate::agent) name: &'static str,
    pub(in crate::agent) description: &'static str,
    pub(in crate::agent) input_schema: Value,
}

/// The catalog an MCP `tools/list` answers with.
pub(crate) fn caffold_mcp_tools() -> Vec<Value> {
    let task_tools = caffold_mcp_tool_specs()
        .into_iter()
        .map(|tool| listed_tool(tool.name, tool.description, tool.input_schema));
    let notes_tools = notes_tool_specs()
        .into_iter()
        .map(|tool| listed_tool(tool.name, tool.description, tool.input_schema));
    task_tools
        .chain(std::iter::once(history::tool_definition()))
        .chain(notes_tools)
        .chain(preview_tools::definitions())
        .chain(task_management_tools::tool_definitions())
        .chain(browser_tools::definitions())
        .collect()
}

fn listed_tool(name: &str, description: &str, input_schema: Value) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": input_schema,
    })
}

fn caffold_mcp_tool_specs() -> [McpToolSpec; 4] {
    [
        rename_current_task_tool(),
        isolate_current_task_tool(),
        read_current_task_name_tool(),
        read_current_task_agent_settings_tool(),
    ]
}

fn isolate_current_task_tool() -> McpToolSpec {
    McpToolSpec {
        name: ISOLATE_CURRENT_TASK_TOOL_NAME,
        description: "Prepare the current Caffold task in a Caffold-managed Git worktree only when the user explicitly asks to isolate the current task or prepare a worktree. By default, leave staged, unstaged, and untracked source checkout changes in place. An optional baseRef creates a new branch from that ref without handing off the current branch and cannot be combined with includeChanges. Set includeChanges to true only when the user explicitly asks to move current or uncommitted changes too. Call this as the final file-affecting action of the current turn. After it succeeds, do not call command or file tools; end the turn. Caffold will submit continueWith in the managed worktree after this turn completes. Omit it for setup-only requests.",
        input_schema: json!({
            "type": "object",
            "additionalProperties": false,
            "properties": {
                "branchName": {
                    "type": "string",
                    "description": "Optional local branch name. Without baseRef, a current non-default branch is always handed off unchanged. With baseRef, this names the new branch created from that ref.",
                    "minLength": 1
                },
                "baseRef": {
                    "type": "string",
                    "description": "Optional existing branch, tag, or commit ref to use as the new branch starting point. When provided, the current checkout remains unchanged and includeChanges must be false.",
                    "minLength": 1
                },
                "includeChanges": {
                    "type": "boolean",
                    "description": "Whether to move staged, unstaged, and untracked changes into the worktree. Defaults to false and must be true only when the user explicitly requests that transfer."
                },
                "continueWith": {
                    "type": ["string", "null"],
                    "description": "The next prompt, only for work the user explicitly requested after isolation. Keep their scope and constraints. Give file attachments their original paths when needed. Omit this for setup only."
                }
            }
        }),
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct IsolateCurrentTaskArguments {
    pub(crate) branch_name: Option<String>,
    pub(crate) base_ref: Option<String>,
    #[serde(default)]
    pub(crate) include_changes: bool,
    pub(crate) continue_with: Option<String>,
}

impl IsolateCurrentTaskArguments {
    pub(crate) fn parse(arguments: Value) -> Result<Self, String> {
        let continue_with = Self::parse_continuation(&arguments)?;
        let Self {
            branch_name,
            base_ref,
            include_changes,
            ..
        } = serde_json::from_value(arguments).map_err(|_| {
            "Arguments must use optional non-empty `branchName` and `baseRef` values plus a boolean `includeChanges`."
                .to_string()
        })?;

        let branch_name = branch_name
            .map(|branch| {
                let branch = branch.trim().to_string();
                if branch.is_empty() {
                    Err("`branchName` must be a non-empty string when provided.".to_string())
                } else {
                    Ok(branch)
                }
            })
            .transpose()?;
        let base_ref = base_ref
            .map(|base_ref| {
                let base_ref = base_ref.trim().to_string();
                if base_ref.is_empty() {
                    Err("`baseRef` must be a non-empty string when provided.".to_string())
                } else {
                    Ok(base_ref)
                }
            })
            .transpose()?;

        if base_ref.is_some() && include_changes {
            return Err("`baseRef` cannot be combined with `includeChanges: true`.".to_string());
        }
        Ok(Self {
            branch_name,
            base_ref,
            include_changes,
            continue_with,
        })
    }

    pub(crate) fn parse_continuation(arguments: &Value) -> Result<Option<String>, String> {
        match arguments.get("continueWith") {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(prompt)) => {
                let prompt = prompt.trim();
                Ok((!prompt.is_empty()).then(|| prompt.to_owned()))
            }
            Some(_) => Err("`continueWith` must be text when provided.".to_owned()),
        }
    }
}

fn rename_current_task_tool() -> McpToolSpec {
    McpToolSpec {
        name: RENAME_CURRENT_TASK_TOOL_NAME,
        description: "Set the user-facing name of the current Caffold task. Never use this tool to rename a different task.",
        input_schema: json!({
            "type": "object",
            "additionalProperties": false,
            "properties": {
                "name": {
                    "type": "string",
                    "description": "The new user-facing name for the current Caffold task.",
                    "minLength": 1
                }
            },
            "required": ["name"]
        }),
    }
}

fn read_current_task_name_tool() -> McpToolSpec {
    McpToolSpec {
        name: READ_CURRENT_TASK_NAME_TOOL_NAME,
        description: "Read the user-facing name of the current Caffold task, as Caffold shows it. The result is the name alone, as plain text.",
        input_schema: json!({
            "type": "object",
            "additionalProperties": false,
            "properties": {}
        }),
    }
}

/// Claude lists this one from here too, so its description has one home.
fn read_current_task_agent_settings_tool() -> McpToolSpec {
    McpToolSpec {
        name: READ_CURRENT_TASK_AGENT_SETTINGS_TOOL_NAME,
        description: "Read which agent runs the current Caffold task and the settings Caffold started the task's latest turn with: the model, the reasoning effort, the speed, and the permission mode. Each value is the choice exactly as Caffold recorded it, under the agent's own name for it except Caffold's own `caffold:decides` permission mode and `default` speed, so a model can be an alias such as `opus` rather than an exact version and a faster speed reads as the agent names it, such as Codex's `priority` or `ultrafast`. A null value means Caffold has no record of that setting, so the agent's own default applied. Caffold does not ask the agent, and a setting changed after the turn started is not reflected. The result is JSON.",
        input_schema: json!({
            "type": "object",
            "additionalProperties": false,
            "properties": {}
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_non_text_worktree_follow_up_is_rejected() {
        let error =
            IsolateCurrentTaskArguments::parse(json!({"continueWith": ["Plan"]})).unwrap_err();
        assert_eq!(error, "`continueWith` must be text when provided.");
    }

    #[test]
    fn an_omitted_worktree_follow_up_keeps_preparation_only() {
        let arguments =
            IsolateCurrentTaskArguments::parse(json!({"includeChanges": true})).unwrap();
        assert!(arguments.include_changes);
        assert_eq!(arguments.continue_with, None);
    }

    #[test]
    fn a_null_worktree_follow_up_keeps_preparation_only() {
        let arguments = IsolateCurrentTaskArguments::parse(json!({"continueWith": null})).unwrap();
        assert_eq!(arguments.continue_with, None);
    }

    #[test]
    fn a_blank_worktree_follow_up_keeps_preparation_only() {
        let arguments =
            IsolateCurrentTaskArguments::parse(json!({"continueWith": " \n\t "})).unwrap();
        assert_eq!(arguments.continue_with, None);
    }

    #[test]
    fn a_worktree_follow_up_keeps_the_text_and_branch_selection() {
        let arguments = IsolateCurrentTaskArguments::parse(json!({
            "branchName": " plan ",
            "baseRef": " main ",
            "continueWith": "  플랜만 작성해 줘.\n구현은 기다려.\n"
        }))
        .unwrap();
        assert_eq!(arguments.branch_name.as_deref(), Some("plan"));
        assert_eq!(arguments.base_ref.as_deref(), Some("main"));
        assert!(!arguments.include_changes);
        assert_eq!(
            arguments.continue_with.as_deref(),
            Some("플랜만 작성해 줘.\n구현은 기다려.")
        );
    }
}
