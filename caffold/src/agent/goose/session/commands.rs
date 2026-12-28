//! The complete command menu advertised by one Goose child for its working directory.
use crate::agent::{AgentCommand, SessionEventKind};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(super) struct Commands(Vec<Command>);

impl Commands {
    /// A malformed optional report leaves the previous menu intact.
    pub(super) fn update(&mut self, update: &Value) -> Option<SessionEventKind> {
        if update["sessionUpdate"] != "available_commands_update" {
            return None;
        }
        let mut listed: Vec<Command> =
            serde_json::from_value(update["availableCommands"].clone()).ok()?;
        // Clearing history would replace the conversation under the Task.
        listed.retain(|command| command.name != "clear");
        if self.0 == listed {
            return None;
        }
        self.0 = listed;
        Some(self.report())
    }

    pub(super) fn offered(&self) -> Vec<AgentCommand> {
        self.0
            .iter()
            .map(|command| AgentCommand {
                name: command.name.clone(),
                description: command.description.clone(),
                argument_hint: command
                    .input
                    .as_ref()
                    .map(|input| input.hint.clone())
                    .filter(|hint| !hint.is_empty()),
            })
            .collect()
    }

    pub(super) fn report(&self) -> SessionEventKind {
        SessionEventKind::CommandsReported {
            commands: self.offered(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Command {
    name: String,
    description: String,
    input: Option<Argument>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Argument {
    hint: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reports_replace_the_menu_in_goose_order_and_keep_only_the_input_hint() {
        let mut menu = Commands::default();
        let update = json!({"sessionUpdate":"available_commands_update","availableCommands":[
            {"name":"review","description":"Review changes","input":{"hint":"file"},"_meta":{"path":"private"}},
            {"name":"clear","description":"Clear the conversation history"},
            {"name":"status","description":"Check status","input":null},
            {"name":"compact","description":"Compact","input":{"hint":""}}
        ]});
        let Some(SessionEventKind::CommandsReported { commands }) = menu.update(&update) else {
            panic!("expected a complete command report");
        };
        assert_eq!(
            commands
                .iter()
                .map(|command| command.name.as_str())
                .collect::<Vec<_>>(),
            ["review", "status", "compact"]
        );
        assert_eq!(commands[0].description, "Review changes");
        assert_eq!(commands[0].argument_hint.as_deref(), Some("file"));
        assert_eq!(commands[1].argument_hint, None);
        assert_eq!(commands[2].argument_hint, None);
        assert!(menu.update(&update).is_none());
        let saved = serde_json::to_string(&menu).unwrap();
        assert!(!saved.contains("private"));
        let mut restored: Commands = serde_json::from_str(&saved).unwrap();
        assert_eq!(restored.offered(), commands);
        assert!(matches!(
            restored.update(&json!({"sessionUpdate":"available_commands_update","availableCommands":[]})),
            Some(SessionEventKind::CommandsReported { commands }) if commands.is_empty()
        ));
    }

    #[test]
    fn unrelated_or_incomplete_reports_do_not_clear_the_menu() {
        let mut menu = Commands::default();
        menu.update(
            &json!({"sessionUpdate":"available_commands_update","availableCommands":[
                {"name":"status","description":"Status"}
            ]}),
        )
        .unwrap();
        for update in [
            json!({"sessionUpdate":"other","availableCommands":[]}),
            json!({"sessionUpdate":"available_commands_update"}),
            json!({"sessionUpdate":"available_commands_update","availableCommands":[{"name":"partial"}]}),
        ] {
            assert!(menu.update(&update).is_none());
            assert_eq!(menu.offered()[0].name, "status");
        }
    }
}
