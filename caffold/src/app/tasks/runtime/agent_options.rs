use super::{TaskAgent, TaskRuntime};
use crate::agent::{
    AgentError, NORMAL_SPEED, PermissionModes, TurnOptions,
    codex::codex_installation,
    driver::{AgentInstallation, ModelOption, ModelReasoning, reviewed_permission_option},
    task_management_tools::TaskTurnSelection,
};
use crate::app::{decision_model::ReviewerOffer, error::ApiError};
use crate::task_store::{ComposerSettings, ManagedTask, RunBy, TaskProvider};
use serde::Serialize;

/// One model, and which agent offers it.
///
/// Choosing a model is how a person chooses an agent, so the answer says which
/// agent each one belongs to and the choice is carried back on creation rather
/// than guessed at from the model's name.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct AgentModel {
    pub(in crate::app::tasks) provider: &'static str,
    #[serde(flatten)]
    pub(in crate::app::tasks) model: ModelOption,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct AgentModelsPayload {
    pub(in crate::app::tasks) models: Vec<AgentModel>,
    /// Why the agent could not be asked, when it could not.
    pub(in crate::app::tasks) unavailable: Option<String>,
    /// Whether the agent's executable is installed. An agent that answered
    /// is; one that could not be asked is checked the way the installations
    /// route checks it.
    pub(in crate::app::tasks) installed: bool,
}

/// One agent and whether it is installed, as the menu-bar app lists it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct AgentInstallationEntry {
    pub(in crate::app::tasks) provider: &'static str,
    /// The name a person reads, so that the menu-bar app keeps no list of
    /// agents of its own.
    pub(in crate::app::tasks) name: &'static str,
    #[serde(flatten)]
    pub(in crate::app::tasks) installation: AgentInstallation,
}

#[derive(Debug, Clone, Serialize)]
pub(in crate::app::tasks) struct AgentInstallationsPayload {
    pub(in crate::app::tasks) agents: Vec<AgentInstallationEntry>,
}

impl TaskRuntime {
    /// Fork a managed session within its original profile, even after the
    /// default profile changes. Unowned sessions use the current profile.
    pub(in crate::app::tasks) async fn fork_agent(
        &self,
        provider: TaskProvider,
        owner: Option<&ManagedTask>,
        cwd: &str,
    ) -> Result<TaskAgent, ApiError> {
        if let (TaskProvider::Claude, Some(RunBy::Claude { config_dir, .. })) =
            (provider, owner.map(|task| &task.run_by))
        {
            return Ok(TaskAgent::Claude {
                driver: self.claude().driver(cwd, config_dir.clone()),
            });
        }

        self.new_task_agent(provider, cwd).await
    }

    pub(in crate::app::tasks) async fn new_task_agent_by_name(
        &self,
        provider: Option<&str>,
        cwd: &str,
    ) -> Result<TaskAgent, ApiError> {
        let name = provider
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("codex");
        let provider = TaskProvider::from_name(name).ok_or_else(|| ApiError::BadRequest {
            code: "unsupported_provider",
            message: "Caffold does not drive that agent.".into(),
        })?;
        self.new_task_agent(provider, cwd).await
    }

    pub(in crate::app::tasks) async fn new_task_agent(
        &self,
        provider: TaskProvider,
        cwd: &str,
    ) -> Result<TaskAgent, ApiError> {
        match provider {
            TaskProvider::Codex => Ok(TaskAgent::Codex(self.connection().await?)),
            TaskProvider::Claude => {
                let claude = self.claude();
                let config_dir = claude.config_dir().map_err(AgentError::from)?;
                Ok(TaskAgent::Claude {
                    driver: claude.driver(cwd, config_dir),
                })
            }
            TaskProvider::Grok => Ok(TaskAgent::Grok {
                driver: self.grok().driver(),
            }),
            TaskProvider::Antigravity => Ok(TaskAgent::Antigravity {
                driver: self.antigravity().driver(),
            }),
            TaskProvider::Copilot => Ok(TaskAgent::Copilot {
                driver: self.copilot().driver(),
            }),
            TaskProvider::Muse => Ok(TaskAgent::Muse {
                driver: self.muse().driver(),
            }),
            TaskProvider::Goose => Ok(TaskAgent::Goose {
                driver: self.goose().driver(),
            }),
        }
    }

    pub(in crate::app::tasks) async fn agent_models_for(
        &self,
        provider: TaskProvider,
        task: Option<&str>,
    ) -> AgentModelsPayload {
        let answer = match provider {
            TaskProvider::Codex => match self.connection().await {
                Ok(connection) => connection
                    .driver()
                    .models()
                    .await
                    .map_err(|error| error.to_string()),
                Err(error) => Err(error.to_string()),
            },
            TaskProvider::Claude => self
                .claude()
                .models()
                .await
                .map_err(|error| error.to_string()),
            TaskProvider::Grok => self
                .grok()
                .models()
                .await
                .map_err(|error| error.to_string()),
            TaskProvider::Antigravity => self
                .antigravity()
                .models()
                .await
                .map_err(|error| error.to_string()),
            TaskProvider::Copilot => self
                .copilot()
                .models()
                .await
                .map_err(|error| error.to_string()),
            TaskProvider::Muse => self
                .muse()
                .models()
                .await
                .map_err(|error| error.to_string()),
            TaskProvider::Goose => self
                .goose()
                .models_for(task)
                .await
                .map_err(|error| error.to_string()),
        };

        match answer {
            Ok(offered) => AgentModelsPayload {
                models: offered
                    .into_iter()
                    .map(|model| AgentModel {
                        provider: provider.as_str(),
                        model,
                    })
                    .collect(),
                unavailable: None,
                installed: true,
            },
            Err(message) => AgentModelsPayload {
                models: Vec::new(),
                unavailable: Some(message),
                installed: self.installation(provider).await != AgentInstallation::NotInstalled,
            },
        }
    }

    pub(in crate::app::tasks) async fn agent_reasoning_for(
        &self,
        provider: TaskProvider,
        task: Option<&str>,
        model: &str,
    ) -> Result<ModelReasoning, ApiError> {
        let agent = self.new_task_agent(provider, ".").await?;
        agent
            .driver()
            .model_reasoning(task, model)
            .await?
            .ok_or_else(|| AgentError::Held("Choose an available model.".into()).into())
    }

    pub(in crate::app::tasks) async fn agent_permissions_for(
        &self,
        provider: TaskProvider,
        cwd: &str,
        model: Option<&str>,
        task: Option<&str>,
    ) -> Result<PermissionModes, ApiError> {
        let agent = self.new_task_agent(provider, cwd).await?;
        let mut modes = agent.driver().permission_modes(cwd, model, task).await?;
        offer_reviewed_mode(&mut modes, self.reviewer_offer());
        Ok(modes)
    }

    pub(in crate::app::tasks) async fn agent_installations(&self) -> AgentInstallationsPayload {
        let (codex, claude, grok, antigravity, copilot, muse, goose) = tokio::join!(
            self.installation(TaskProvider::Codex),
            self.installation(TaskProvider::Claude),
            self.installation(TaskProvider::Grok),
            self.installation(TaskProvider::Antigravity),
            self.installation(TaskProvider::Copilot),
            self.installation(TaskProvider::Muse),
            self.installation(TaskProvider::Goose),
        );
        let agents = [
            (TaskProvider::Codex, codex),
            (TaskProvider::Claude, claude),
            (TaskProvider::Grok, grok),
            (TaskProvider::Antigravity, antigravity),
            (TaskProvider::Copilot, copilot),
            (TaskProvider::Muse, muse),
            (TaskProvider::Goose, goose),
        ]
        .into_iter()
        .map(|(provider, installation)| AgentInstallationEntry {
            provider: provider.as_str(),
            name: display_name(provider),
            installation,
        })
        .collect();
        AgentInstallationsPayload { agents }
    }

    /// Whether one agent is installed, from the executable it would start for a
    /// Task.
    async fn installation(&self, provider: TaskProvider) -> AgentInstallation {
        match provider {
            TaskProvider::Codex => codex_installation().await,
            TaskProvider::Claude => self.claude().installation().await,
            TaskProvider::Grok => self.grok().installation().await,
            TaskProvider::Antigravity => self.antigravity().installation().await,
            TaskProvider::Copilot => self.copilot().installation().await,
            TaskProvider::Muse => self.muse().installation().await,
            TaskProvider::Goose => self.goose().installation().await,
        }
    }
}

/// Add the one mode Caffold answers under to the list the agent answered.
///
/// It goes before the first mode that gives up a protection, because the modes
/// that keep one read together and the dangerous ones belong at the end of any
/// list. Where exactly it sits among the safe ones is not something the agent
/// can be asked, since it is not the agent's mode.
fn offer_reviewed_mode(modes: &mut PermissionModes, offer: ReviewerOffer) {
    let at = modes
        .options
        .iter()
        .position(|option| option.dangerous)
        .unwrap_or(modes.options.len());
    modes
        .options
        .insert(at, reviewed_permission_option(offer.name, offer.available));
}

fn display_name(provider: TaskProvider) -> &'static str {
    match provider {
        TaskProvider::Codex => "Codex",
        TaskProvider::Claude => "Claude",
        TaskProvider::Grok => "Grok",
        TaskProvider::Antigravity => "Antigravity",
        TaskProvider::Copilot => "GitHub Copilot",
        TaskProvider::Muse => "Muse Code",
        TaskProvider::Goose => "Goose",
    }
}

impl TaskTurnSelection {
    pub(super) async fn turn_options(
        &self,
        defaults: ComposerSettings,
        agent: &TaskAgent,
    ) -> Result<TurnOptions, ApiError> {
        let changed_model = self
            .model
            .as_deref()
            .filter(|id| Some(*id) != defaults.model.as_deref());
        let effort = match (self.effort.clone(), changed_model) {
            (Some(effort), _) => Some(effort),
            (None, None) => defaults.reasoning_effort,
            // A running provider session can retain the old effort across a model switch.
            (None, Some(id)) => agent
                .driver()
                .model_reasoning(None, id)
                .await?
                .and_then(|answer| answer.default_effort().map(str::to_owned)),
        };
        let default_speed = if changed_model.is_some() {
            NORMAL_SPEED.into()
        } else {
            defaults.speed
        };
        Ok(TurnOptions {
            model: self.model.clone().or(defaults.model),
            effort,
            speed: self.speed.clone().unwrap_or(default_speed),
            permission_mode: self.permission_mode.clone().or(defaults.permission_mode),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::driver::{PermissionModeOption, REVIEWED_PERMISSION_MODE};
    use serde_json::json;

    #[test]
    fn an_installation_arrives_as_a_state_beside_the_agent_it_belongs_to() {
        let entry = |installation| {
            serde_json::to_value(AgentInstallationEntry {
                provider: "grok",
                name: "Grok",
                installation,
            })
            .unwrap()
        };

        assert_eq!(
            entry(AgentInstallation::Ready {
                version: "grok 1.0.100 (a43f92cc35ed) [alpha]".to_string()
            }),
            json!({
                "provider": "grok",
                "name": "Grok",
                "state": "ready",
                "version": "grok 1.0.100 (a43f92cc35ed) [alpha]",
            })
        );
        assert_eq!(
            entry(AgentInstallation::NotInstalled),
            json!({ "provider": "grok", "name": "Grok", "state": "notInstalled" })
        );
        assert_eq!(
            entry(AgentInstallation::Unavailable { version: None }),
            json!({ "provider": "grok", "name": "Grok", "state": "unavailable" })
        );
        assert_eq!(
            entry(AgentInstallation::Unavailable {
                version: Some("1.4.5".to_string())
            }),
            json!({
                "provider": "grok",
                "name": "Grok",
                "state": "unavailable",
                "version": "1.4.5",
            })
        );
    }

    fn mode(name: &str, dangerous: bool) -> PermissionModeOption {
        PermissionModeOption {
            mode: name.to_string(),
            label: name.to_string(),
            description: String::new(),
            allowed: true,
            unavailable_reason: None,
            dangerous,
        }
    }

    fn offered(options: Vec<PermissionModeOption>, available: bool) -> Vec<(String, bool)> {
        let mut modes = PermissionModes {
            default_mode: "default".to_string(),
            options,
            fixed_when_conversation_starts: false,
        };
        offer_reviewed_mode(
            &mut modes,
            ReviewerOffer {
                name: "Jev",
                available,
            },
        );
        modes
            .options
            .into_iter()
            .map(|option| (option.mode, option.allowed))
            .collect()
    }

    #[test]
    fn the_reviewed_mode_sits_with_the_modes_that_keep_a_protection() {
        assert_eq!(
            offered(
                vec![
                    mode("default", false),
                    mode("acceptEdits", false),
                    mode("bypassPermissions", true)
                ],
                true,
            ),
            vec![
                ("default".to_string(), true),
                ("acceptEdits".to_string(), true),
                (REVIEWED_PERMISSION_MODE.to_string(), true),
                ("bypassPermissions".to_string(), true),
            ]
        );
    }

    #[test]
    fn a_list_without_a_dangerous_mode_still_offers_it() {
        assert_eq!(
            offered(vec![mode("ask", false)], true),
            vec![
                ("ask".to_string(), true),
                (REVIEWED_PERMISSION_MODE.to_string(), true),
            ]
        );
    }

    #[test]
    fn nothing_configured_leaves_it_visible_but_withheld_with_a_reason() {
        let mut modes = PermissionModes {
            default_mode: "ask".to_string(),
            options: vec![mode("ask", false)],
            fixed_when_conversation_starts: false,
        };

        offer_reviewed_mode(&mut modes, ReviewerOffer::unconfigured());

        let reviewed = modes
            .options
            .iter()
            .find(|option| option.mode == REVIEWED_PERMISSION_MODE)
            .expect("the mode is offered even with nothing configured");
        assert!(!reviewed.allowed);
        assert!(
            reviewed
                .unavailable_reason
                .as_deref()
                .is_some_and(|reason| reason.contains("Settings \u{2192} Approval Model")),
            "{:?}",
            reviewed.unavailable_reason
        );
        assert!(!reviewed.dangerous);
    }

    #[test]
    fn the_description_names_the_chosen_model() {
        let mut modes = PermissionModes {
            default_mode: "ask".to_string(),
            options: vec![mode("ask", false)],
            fixed_when_conversation_starts: false,
        };

        offer_reviewed_mode(
            &mut modes,
            ReviewerOffer {
                name: "OpenAI",
                available: true,
            },
        );

        let reviewed = modes
            .options
            .iter()
            .find(|option| option.mode == REVIEWED_PERMISSION_MODE)
            .unwrap();
        assert_eq!(reviewed.label, "Caffold decides");
        assert_eq!(
            reviewed.description,
            "Asks about everything. OpenAI allows the routine ones."
        );
        assert!(reviewed.allowed);
        assert_eq!(reviewed.unavailable_reason, None);
    }
}
