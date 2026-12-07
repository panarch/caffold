//! The commands a Grok session offers, as Caffold's menu shows them.
//!
//! The connection's `initialize` answer lists the commands every session
//! offers, and a session can later list its own with
//! `available_commands_update`. One is left out of the menu because it changes
//! what Caffold keeps for the Task; a prompt that names it still goes to the
//! agent as written.

use crate::agent::AgentCommand;

use super::protocol::AvailableCommand;

/// Commands that change a setting the Composer shows: `always-approve`
/// switches the permission mode.
const KEPT_BY_CAFFOLD: &[&str] = &["always-approve"];

/// The menu's commands from a list the leader sent.
pub(super) fn offered(listed: &[AvailableCommand]) -> Vec<AgentCommand> {
    listed
        .iter()
        .filter(|command| !KEPT_BY_CAFFOLD.contains(&command.name.as_str()))
        .map(|command| AgentCommand {
            name: command.name.clone(),
            description: command.description.clone(),
            argument_hint: command
                .input
                .as_ref()
                .and_then(|input| input.hint.clone())
                .filter(|hint| !hint.is_empty()),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::protocol::InitializeResult;
    use super::*;

    #[test]
    fn the_connections_list_is_read_in_its_order_without_what_caffold_keeps() {
        let hello: InitializeResult = serde_json::from_value(
            serde_json::from_str::<serde_json::Value>(include_str!(
                "fixtures/initialize-result.json"
            ))
            .unwrap(),
        )
        .unwrap();

        let offered = offered(&hello.meta.available_commands);

        assert_eq!(
            offered
                .iter()
                .map(|command| command.name.as_str())
                .collect::<Vec<_>>(),
            [
                "compact",
                "context",
                "session-info",
                "deep-research",
                "workflow",
                "goal"
            ]
        );
        assert_eq!(
            offered[0],
            AgentCommand {
                name: "compact".into(),
                description: "Compress conversation history to save context window".into(),
                argument_hint: Some("optional context about what to preserve".into()),
            }
        );
        assert_eq!(offered[1].argument_hint, None, "`input` is null");
    }

    #[test]
    fn an_empty_hint_is_no_hint() {
        let listed: Vec<AvailableCommand> = serde_json::from_value(json!([
            { "name": "context", "description": "Show usage", "input": { "hint": "" } },
            { "name": "goal", "description": "Set a goal" },
        ]))
        .unwrap();

        assert!(
            offered(&listed)
                .iter()
                .all(|command| command.argument_hint.is_none())
        );
    }
}
