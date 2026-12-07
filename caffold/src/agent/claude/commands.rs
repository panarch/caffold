//! The commands a Claude session offers, as Caffold's menu shows them.
//!
//! The agent lists them in its answer to the hello Caffold sends whenever it
//! opens or takes up a session. A few are left out of the menu: those that
//! change what Caffold keeps for the Task itself, and those that only make
//! sense in Claude's own terminal. A prompt that names one of them still goes
//! to the agent as written.

use serde::Deserialize;
use serde_json::Value;

use crate::agent::AgentCommand;

/// Commands that change a setting the Composer shows or the conversation the
/// Task is bound to, so running them from the menu would leave the two
/// disagreeing.
const KEPT_BY_CAFFOLD: &[&str] = &[
    "model",
    "effort",
    "fast",
    "config",
    "auto-mode-setup",
    "clear",
    "rename",
];

/// Commands the agent itself marks as for its terminal only
/// (`terminal_slash_commands` in `system/init`), and those it runs only in
/// sessions a server launched.
const NOT_FOR_THIS_SESSION: &[&str] = &[
    "doctor",
    "color",
    "focus",
    "reload-plugins",
    "__remote-workflow",
    "workflow-launch-exec",
];

/// The menu's commands from a hello answer, or `None` when the answer lists
/// none.
pub(super) fn offered(hello: &Value) -> Option<Vec<AgentCommand>> {
    let listed = hello.get("commands")?;
    let commands = serde_json::from_value::<Vec<ListedCommand>>(listed.clone()).ok()?;
    Some(
        commands
            .into_iter()
            .filter(|command| {
                !KEPT_BY_CAFFOLD.contains(&command.name.as_str())
                    && !NOT_FOR_THIS_SESSION.contains(&command.name.as_str())
            })
            .map(|command| AgentCommand {
                name: command.name,
                description: command.description,
                argument_hint: Some(command.argument_hint).filter(|hint| !hint.is_empty()),
            })
            .collect(),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListedCommand {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    argument_hint: String,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn the_menu_keeps_the_agents_order_and_words() {
        let hello = json!({ "commands": [
            { "name": "compact", "description": "Free up context", "argumentHint": "<optional instructions>", "builtin": true },
            { "name": "context", "description": "Show current context usage", "argumentHint": "", "builtin": true },
            { "name": "dataviz", "description": "Chart guidance", "builtin": false },
        ] });

        assert_eq!(
            offered(&hello),
            Some(vec![
                AgentCommand {
                    name: "compact".into(),
                    description: "Free up context".into(),
                    argument_hint: Some("<optional instructions>".into()),
                },
                AgentCommand {
                    name: "context".into(),
                    description: "Show current context usage".into(),
                    argument_hint: None,
                },
                AgentCommand {
                    name: "dataviz".into(),
                    description: "Chart guidance".into(),
                    argument_hint: None,
                },
            ])
        );
    }

    #[test]
    fn commands_caffold_keeps_or_this_session_cannot_run_are_left_out() {
        let names = KEPT_BY_CAFFOLD
            .iter()
            .chain(NOT_FOR_THIS_SESSION)
            .chain(&["context"])
            .map(|name| json!({ "name": name, "description": "", "argumentHint": "" }))
            .collect::<Vec<_>>();

        let offered = offered(&json!({ "commands": names })).unwrap();

        assert_eq!(
            offered
                .iter()
                .map(|command| command.name.as_str())
                .collect::<Vec<_>>(),
            ["context"]
        );
    }

    #[test]
    fn an_answer_without_a_readable_list_offers_nothing() {
        assert_eq!(offered(&json!({ "session_state": "idle" })), None);
        assert_eq!(offered(&json!({ "commands": "compact" })), None);
        assert_eq!(
            offered(&json!({ "commands": [{ "description": "no name" }] })),
            None
        );
    }
}
