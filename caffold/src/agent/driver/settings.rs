//! A picker action changes exactly one setting in an already open conversation.

use super::{
    AgentError, Driver, ModelOption, NORMAL_SPEED, PermissionModes, REVIEWED_PERMISSION_MODE,
    TurnOptions,
};
use serde::{Deserialize, Deserializer, Serialize, de::Error};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SettingsChange {
    Model(ModelId),
    Effort(ReasoningEffort),
    Speed(Speed),
    PermissionMode(PermissionMode),
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub(crate) struct ModelId(#[serde(deserialize_with = "choice")] String);

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub(crate) struct ReasoningEffort(#[serde(deserialize_with = "choice")] String);

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub(crate) struct Speed(#[serde(deserialize_with = "choice")] String);

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub(crate) struct PermissionMode(#[serde(deserialize_with = "choice")] String);

/// The dependent defaults belong only to a change of model. An absent
/// model effort here clears the old one. Every other arm leaves it alone
/// except an explicit effort selection.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) enum Setting {
    Model {
        model: String,
        effort: Option<String>,
        speed: String,
    },
    Effort(String),
    Speed(String),
    Permission(String),
}

impl Driver {
    pub(crate) async fn update_settings(
        &self,
        task: &str,
        cwd: &str,
        current: &TurnOptions,
        change: SettingsChange,
    ) -> Result<Setting, AgentError> {
        let mut setting = self.prepare_setting(task, cwd, current, change).await?;

        match self {
            Self::Codex(client) => client.update_settings(task, &setting).await?,
            Self::Claude(claude) => claude.client.update_settings(task, &setting).await?,
            Self::Copilot(client) => client.update_settings(task, &setting).await?,
            Self::Grok(client) => client.update_settings(task, &setting).await?,
            Self::Antigravity(client) => client.update_settings(task, &mut setting).await?,
            Self::Muse(client) => client.update_settings(task, &setting).await?,
            Self::Goose(client) => client.update_settings(task, &mut setting).await?,
        }

        Ok(setting)
    }

    async fn prepare_setting(
        &self,
        task: &str,
        cwd: &str,
        current: &TurnOptions,
        change: SettingsChange,
    ) -> Result<Setting, AgentError> {
        if let SettingsChange::PermissionMode(PermissionMode(mode)) = change {
            let modes = self
                .permission_modes(cwd, current.model.as_deref(), Some(task))
                .await?;
            if modes.fixed_when_conversation_starts || !allows(&modes, &mode) {
                return Err(AgentError::Held(
                    "This permission mode is unavailable.".into(),
                ));
            }

            return Ok(Setting::Permission(mode));
        }

        let models = match self {
            Self::Goose(client) => client.models_for(Some(task)).await?,
            _ => self.models().await?,
        };
        let setting = change.for_model(current, models)?;

        if let (Setting::Model { model, .. }, Some(mode)) = (&setting, &current.permission_mode) {
            let modes = self.permission_modes(cwd, Some(model), Some(task)).await?;
            if !allows(&modes, mode) {
                return Err(AgentError::Held(
                    "The model does not support the current permission mode.".into(),
                ));
            }
        }

        Ok(setting)
    }
}

// The Task runtime checks the availability of Caffold's reviewer. The agent owns the rest.
fn allows(modes: &PermissionModes, mode: &str) -> bool {
    mode == REVIEWED_PERMISSION_MODE
        || modes
            .options
            .iter()
            .any(|option| option.allowed && option.mode == mode)
}

impl SettingsChange {
    pub(crate) fn needs_reviewer(&self) -> bool {
        matches!(self, Self::PermissionMode(PermissionMode(mode)) if mode == REVIEWED_PERMISSION_MODE)
    }

    fn for_model(
        self,
        current: &TurnOptions,
        models: Vec<ModelOption>,
    ) -> Result<Setting, AgentError> {
        let id = match &self {
            Self::Model(ModelId(id)) => Some(id),
            _ => current.model.as_ref(),
        };

        let chosen = models
            .into_iter()
            .find(|m| match id {
                Some(id) => m.model == *id,
                None => m.is_default,
            })
            .ok_or_else(|| AgentError::Held("Choose an available model.".into()))?;

        match self {
            Self::Model(_) => {
                let same = Some(&chosen.model) == current.model.as_ref();
                Ok(Setting::Model {
                    model: chosen.model,
                    effort: if same {
                        current.effort.clone()
                    } else {
                        chosen.reasoning.default_effort
                    },
                    speed: if same {
                        current.speed.clone()
                    } else {
                        NORMAL_SPEED.into()
                    },
                })
            }
            Self::Effort(ReasoningEffort(effort)) if chosen.reasoning.efforts.contains(&effort) => {
                Ok(Setting::Effort(effort))
            }
            Self::Speed(Speed(speed))
                if !chosen.speeds.is_empty()
                    && (speed == NORMAL_SPEED || chosen.speeds.iter().any(|s| s.id == speed)) =>
            {
                Ok(Setting::Speed(speed))
            }
            _ => Err(AgentError::Held(
                "This setting is unavailable for the model.".into(),
            )),
        }
    }
}

impl Setting {
    pub(crate) fn apply_to(&self, options: &mut TurnOptions) {
        match self {
            Self::Model {
                model,
                effort,
                speed,
            } => {
                options.model = Some(model.clone());
                options.effort.clone_from(effort);
                options.speed.clone_from(speed);
            }
            Self::Effort(value) => options.effort = Some(value.clone()),
            Self::Speed(value) => options.speed.clone_from(value),
            Self::Permission(value) => options.permission_mode = Some(value.clone()),
        }
    }

    pub(in crate::agent) fn verify(&self, actual: &TurnOptions) -> Result<(), AgentError> {
        let mut expected = actual.clone();
        self.apply_to(&mut expected);
        if &expected != actual {
            return Err(AgentError::Failed(
                "The agent did not apply the selected setting.".into(),
            ));
        }
        Ok(())
    }
}

fn choice<'de, D: Deserializer<'de>>(input: D) -> Result<String, D::Error> {
    let value = String::deserialize(input)?;
    if value.trim().is_empty() {
        return Err(D::Error::custom("A setting requires a value."));
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::driver::ModelReasoning;
    use crate::agent::driver::SpeedOption;
    use serde_json::{from_value, json};

    #[test]
    fn one_choice_is_required() {
        for invalid in [
            json!({}),
            json!({"model":null}),
            json!({"model":" "}),
            json!({"effort":""}),
            json!({"model":"m","speed":"fast"}),
            json!({"provider":"other"}),
        ] {
            assert!(from_value::<SettingsChange>(invalid).is_err());
        }
    }

    #[test]
    fn only_changing_models_replaces_the_dependent_choices() {
        let mut current = TurnOptions {
            model: Some("old".into()),
            effort: Some("high".into()),
            speed: "fast".into(),
            permission_mode: Some("auto".into()),
        };
        Setting::Permission("ask".into()).apply_to(&mut current);
        assert_eq!(current.model.as_deref(), Some("old"));
        assert_eq!(current.effort.as_deref(), Some("high"));
        assert_eq!(current.speed, "fast");

        let offered = ModelOption {
            model: "new".into(),
            display_name: "New".into(),
            description: None,
            is_default: false,
            reasoning: ModelReasoning::unsupported(),
            speeds: vec![],
            supports_auto_mode: false,
        };
        let change = SettingsChange::Model(ModelId("new".into()))
            .for_model(&current, vec![offered])
            .unwrap();
        assert!(change.verify(&current).is_err());
        change.apply_to(&mut current);
        assert_eq!(current.model.as_deref(), Some("new"));
        assert_eq!(current.effort, None);
        assert_eq!(current.speed, NORMAL_SPEED);
        assert_eq!(current.permission_mode.as_deref(), Some("ask"));
    }

    #[test]
    fn reselecting_a_model_keeps_its_effort_and_speed() {
        let current = TurnOptions {
            model: Some("chosen".into()),
            effort: Some("high".into()),
            speed: "fast".into(),
            permission_mode: Some("ask".into()),
        };

        let choice = SettingsChange::Model(ModelId("chosen".into()))
            .for_model(&current, vec![offered_model()])
            .unwrap();

        choice.verify(&current).unwrap();
    }

    #[test]
    fn effort_and_speed_are_independent_choices_on_the_default_model() {
        let mut current = TurnOptions {
            permission_mode: Some("ask".into()),
            ..TurnOptions::default()
        };

        for (field, value) in [("effort", "high"), ("speed", "fast")] {
            let change: SettingsChange = from_value(json!({(field): value})).unwrap();
            let setting = change.for_model(&current, vec![offered_model()]).unwrap();
            setting.apply_to(&mut current);
            setting.verify(&current).unwrap();
        }

        assert_eq!(current.model, None);
        assert_eq!(current.effort.as_deref(), Some("high"));
        assert_eq!(current.speed, "fast");
        assert_eq!(current.permission_mode.as_deref(), Some("ask"));
    }

    #[test]
    fn unlisted_effort_and_speed_are_rejected_before_dispatch() {
        for value in [json!({"effort":"max"}), json!({"speed":"turbo"})] {
            let change: SettingsChange = from_value(value).unwrap();
            let result = change.for_model(&TurnOptions::default(), vec![offered_model()]);

            assert!(matches!(result, Err(AgentError::Held(_))));
        }
    }

    fn offered_model() -> ModelOption {
        ModelOption {
            model: "chosen".into(),
            display_name: "Chosen".into(),
            description: None,
            is_default: true,
            reasoning: ModelReasoning::known(vec!["low".into(), "high".into()], Some("low".into())),
            speeds: vec![SpeedOption {
                id: "fast".into(),
                name: "Fast".into(),
                description: None,
            }],
            supports_auto_mode: false,
        }
    }
}
