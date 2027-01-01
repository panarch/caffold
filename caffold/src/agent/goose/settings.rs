//! An opaque model key crosses the common composer boundary. Only this driver
//! interprets it and writes the dependent native options, in order.
use super::{
    GooseClient, GooseError, PermissionModes, Session, TurnOptions,
    protocol::{self, ConfigOption, MODE, MODEL, PROVIDER, THINKING},
};
use crate::agent::driver::{
    AgentError, NORMAL_SPEED, PermissionModeOption, REVIEWED_PERMISSION_MODE, Setting,
    TurnRejected, bounded,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub(super) struct Selection {
    pub(super) provider: String,
    pub(super) model: String,
}

pub(super) fn native(provider: &str, acp: bool) -> bool {
    !acp && !matches!(
        provider,
        "cursor-agent" | "codex" | "claude-code" | "gemini-cli"
    )
}

impl Selection {
    pub(super) fn new(provider: String, model: String) -> Result<Self, GooseError> {
        if [&provider, &model]
            .iter()
            .any(|s| s.trim().is_empty() || s.chars().any(char::is_control))
            || provider.len() + model.len() > 2048
        {
            return Err(unavailable());
        }
        Ok(Self { provider, model })
    }

    pub(super) fn key(&self) -> String {
        serde_json::to_string(&(&self.provider, &self.model)).expect("pair of strings")
    }

    pub(super) fn parse(key: &str) -> Result<Self, GooseError> {
        let (provider, model) = serde_json::from_str(key).map_err(|_| unavailable())?;
        let pair = Self::new(provider, model)?;
        if pair.key() != key {
            return Err(unavailable());
        }
        Ok(pair)
    }

    pub(super) fn current(options: &[ConfigOption]) -> Result<Self, GooseError> {
        Self::new(
            protocol::config(options, PROVIDER)?.current_value.clone(),
            protocol::config(options, MODEL)?.current_value.clone(),
        )
    }

    pub(super) fn environment(&self) -> BTreeMap<String, String> {
        BTreeMap::from([
            ("GOOSE_PROVIDER".into(), self.provider.clone()),
            ("GOOSE_MODEL".into(), self.model.clone()),
        ])
    }
}

pub(super) fn unavailable() -> GooseError {
    GooseError::Protocol(
        "This Goose model is unavailable. Refresh Goose settings and select a configured model."
            .into(),
    )
}

const DEFAULT_MODE: &str = "goose-default";

// Goose 1.64 builds the same menu for every provider from GooseMode::VARIANTS.
// Before session/new, config/read gives us only the selected value.
const NATIVE_MODES: [(&str, &str, &str); 3] = [
    ("auto", "Allow all", "Automatically approve tool calls"),
    ("approve", "Ask each time", "Ask before every tool call"),
    (
        "smart_approve",
        "Smart approval",
        "Ask only for sensitive tool calls",
    ),
];

/// A missing pair means inherit (Goose default on creation, session choice
/// on follow-up). A provider alone is never a request.
pub(in crate::agent) struct GooseTurnOptions {
    pub(super) selection: Option<Selection>,
    effort: Option<String>,
    permissions: Permissions,
}

enum Permissions {
    Inherit,
    Native(String),
    Reviewed,
}

impl Permissions {
    fn selected(&self) -> Option<&str> {
        match self {
            Self::Inherit => None,
            Self::Native(mode) => Some(mode),
            Self::Reviewed => Some(REVIEWED_PERMISSION_MODE),
        }
    }
}

impl GooseTurnOptions {
    pub(in crate::agent) fn applied(&self) -> TurnOptions {
        TurnOptions {
            model: self.selection.as_ref().map(Selection::key),
            effort: self.effort.clone(),
            speed: NORMAL_SPEED.to_string(),
            permission_mode: self.permissions.selected().map(str::to_owned),
        }
    }
}

impl GooseClient {
    pub(in crate::agent) async fn accept_options(
        &self,
        options: &TurnOptions,
    ) -> Result<GooseTurnOptions, TurnRejected> {
        let selection = options
            .model
            .as_deref()
            .map(Selection::parse)
            .transpose()
            .map_err(|_| TurnRejected::Model)?;
        if let Some(choice) = &selection {
            self.require_choice(choice)
                .await
                .map_err(|e| TurnRejected::Unavailable(e.into()))?;
        }
        let effort = bounded(options.effort.as_deref(), 64).ok_or(TurnRejected::Effort)?;
        let permissions = match options.permission_mode.as_deref() {
            None | Some(DEFAULT_MODE) => Permissions::Inherit,
            Some(REVIEWED_PERMISSION_MODE) => Permissions::Reviewed,
            Some(mode) => Permissions::Native(mode.into()),
        };
        Ok(GooseTurnOptions {
            selection,
            effort,
            permissions,
        })
    }

    pub(super) async fn selection_for_start(
        &self,
        options: &GooseTurnOptions,
    ) -> Result<Selection, GooseError> {
        match &options.selection {
            Some(selection) => Ok(selection.clone()),
            None => self.catalog().await?.default.ok_or_else(unavailable),
        }
    }

    pub(in crate::agent) async fn update_settings(
        &self,
        task: &str,
        change: &mut Setting,
    ) -> Result<(), AgentError> {
        let session = self.current(task).await?;

        // A model-only change takes its level from this session. A preview
        // another picker happened to cache must not set it on the live Task.
        if let Setting::Model { model, effort, .. } = change
            && Selection::current(&session.options().await)?.key() != *model
        {
            *effort = None;
        }

        let mut selected = TurnOptions::default();
        change.apply_to(&mut selected);
        let options = self.accept_options(&selected).await.map_err(|e| match e {
            TurnRejected::Unavailable(error) => error,
            _ => AgentError::Held("This Goose setting is unavailable.".into()),
        })?;

        let reservation = session.reserve().await?;
        let applied = self.apply_options(&session, &options).await;
        session.release_reservation(reservation).await;

        let actual = applied?;
        if let Setting::Model { effort, .. } = change
            && effort.is_none()
        {
            effort.clone_from(&actual.effort);
        }

        change.verify(&actual)
    }

    pub(super) async fn apply_options(
        &self,
        session: &Session,
        options: &GooseTurnOptions,
    ) -> Result<TurnOptions, GooseError> {
        let choice = match &options.selection {
            Some(selection) => selection.clone(),
            None => Selection::current(&session.options().await)?,
        };
        self.require_choice(&choice).await?;
        session.configure(PROVIDER, &choice.provider).await?;
        session.configure(MODEL, &choice.model).await?;
        if let Some(effort) = &options.effort {
            session.configure(THINKING, effort).await?;
        }
        match &options.permissions {
            Permissions::Inherit => {}
            Permissions::Reviewed => {
                session.configure(MODE, "approve").await?;
                session.set_reviewed(true).await;
            }
            Permissions::Native(mode) => {
                session.configure(MODE, mode).await?;
                session.set_reviewed(false).await;
            }
        }
        // A copied model can store a fixed effort (off). Compare the native
        // value even when there is no choice for the picker to display.
        let native = session.options().await;
        let actual = settings(&native, session.reviewed().await)?;
        if actual.model.as_deref() != Some(&choice.key())
            || options.effort.as_ref().is_some_and(|e| {
                !protocol::config(&native, THINKING).is_ok_and(|option| option.current_value == *e)
            })
            || options
                .permissions
                .selected()
                .is_some_and(|m| actual.permission_mode.as_deref() != Some(m))
        {
            return Err(GooseError::Protocol(
                "Goose changed the requested options. Check your selection.".into(),
            ));
        }
        Ok(actual)
    }

    pub(crate) async fn settings_of(&self, task: &str) -> Result<TurnOptions, GooseError> {
        let session = self.current(task).await?;
        settings(&session.options().await, session.reviewed().await)
    }

    pub(in crate::agent) async fn modes_for(
        &self,
        task: Option<&str>,
    ) -> Result<PermissionModes, GooseError> {
        if let Some(task) = task
            && let Ok(session) = self.current(task).await
        {
            let options = session.options().await;
            let modes = protocol::config(&options, MODE)?;
            return Ok(PermissionModes {
                default_mode: modes.current_value.clone(),
                fixed_when_conversation_starts: false,
                options: modes
                    .options
                    .iter()
                    .map(|o| mode(&o.value, &o.name, o.description.as_deref()))
                    .collect(),
            });
        }
        let current = match task {
            Some(id) => self.read_snapshot(id, None, 1).await?.mode,
            None => self.catalog().await?.mode,
        };
        Ok(initial_modes(current.as_deref()))
    }
}

fn initial_modes(current: Option<&str>) -> PermissionModes {
    let mut options: Vec<_> = NATIVE_MODES
        .into_iter()
        .map(|(value, label, description)| mode(value, label, Some(description)))
        .collect();
    let current = match current {
        Some("chat") => "approve", // Goose's legacy alias.
        Some(value) if !value.is_empty() => value,
        _ => DEFAULT_MODE,
    };
    if current == DEFAULT_MODE {
        options.push(mode(
            current,
            "Goose default",
            Some("Use the permission mode Goose selects when the session starts."),
        ));
    } else if !options.iter().any(|option| option.mode == current) {
        options.push(mode(current, current, None));
    }
    PermissionModes {
        default_mode: current.into(),
        fixed_when_conversation_starts: false,
        options,
    }
}

fn mode(value: &str, mut label: &str, mut description: Option<&str>) -> PermissionModeOption {
    // ACP uses the mode key itself as the name. Keep any distinct name or
    // description supplied by the running CLI, including future choices.
    if let Some((_, name, hint)) = NATIVE_MODES.iter().find(|(key, ..)| *key == value) {
        if label == value {
            label = name;
        }
        description = description.or(Some(hint));
    }
    PermissionModeOption {
        mode: value.into(),
        label: label.into(),
        description: description.unwrap_or_default().into(),
        allowed: true,
        unavailable_reason: None,
        dangerous: value == "auto",
    }
}

pub(super) fn effort(options: &[ConfigOption]) -> Option<&ConfigOption> {
    options
        .iter()
        .find(|o| o.id == THINKING && o.options.iter().any(|v| v.value != "off"))
}

fn settings(options: &[ConfigOption], reviewed: bool) -> Result<TurnOptions, GooseError> {
    let mode = &protocol::config(options, MODE)?.current_value;
    Ok(TurnOptions {
        model: Some(Selection::current(options)?.key()),
        effort: effort(options).map(|o| o.current_value.clone()),
        speed: NORMAL_SPEED.into(),
        permission_mode: Some(if reviewed && mode == "approve" {
            REVIEWED_PERMISSION_MODE.into()
        } else {
            mode.clone()
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provider_identity_survives_delimiters_and_is_not_a_display_label() {
        let one = Selection::new("openrouter".into(), "한글:foo/bar \"test\"".repeat(12)).unwrap();
        let other = Selection::new("local".into(), one.model.clone()).unwrap();
        assert_ne!(one.key(), other.key());
        assert_eq!(Selection::parse(&one.key()).unwrap(), one);
        for invalid in [
            "openrouter:model",
            r#"["a",""]"#,
            r#"["","b"]"#,
            r#"["a","\u0000"]"#,
        ] {
            assert!(Selection::parse(invalid).is_err());
        }
        assert!(Selection::new("x".into(), "m".repeat(2048)).is_err());
    }

    #[test]
    fn harness_ownership_is_independent_of_login_and_display_name() {
        for id in ["chatgpt_codex", "openrouter", "local", "ollama", "custom"] {
            assert!(native(id, false));
            assert!(!native(id, true));
        }
        for id in ["cursor-agent", "codex", "claude-code", "gemini-cli"] {
            assert!(!native(id, false))
        }
        assert!(!native("codex-acp", true));
    }

    #[test]
    fn the_initial_menu_keeps_the_default_separate_from_the_available_modes() {
        let modes = initial_modes(Some("auto"));
        assert_eq!(modes.default_mode, "auto");
        assert_eq!(
            modes
                .options
                .iter()
                .map(|o| (o.mode.as_str(), o.label.as_str(), o.dangerous))
                .collect::<Vec<_>>(),
            [
                ("auto", "Allow all", true),
                ("approve", "Ask each time", false),
                ("smart_approve", "Smart approval", false),
            ]
        );
        assert!(
            modes
                .options
                .iter()
                .all(|o| !o.description.is_empty() && o.allowed)
        );
        assert_eq!(initial_modes(Some("chat")).default_mode, "approve");
        for (setting, default) in [(None, DEFAULT_MODE), (Some("future"), "future")] {
            let modes = initial_modes(setting);
            assert_eq!(modes.default_mode, default);
            assert_eq!(modes.options.last().unwrap().mode, default);
        }
    }

    #[test]
    fn a_session_can_supply_its_own_mode_names_and_descriptions() {
        let active = mode("approve", "Review tools", Some("Review the next call"));
        assert_eq!(active.label, "Review tools");
        assert_eq!(active.description, "Review the next call");
        let extra = mode("future", "Future mode", None);
        assert_eq!(extra.mode, "future");
        assert_eq!(extra.label, "Future mode");
        assert!(extra.description.is_empty());
    }

    #[test]
    fn only_native_effort_choices_with_a_real_adjustment_are_visible() {
        let mut config: ConfigOption = serde_json::from_value(serde_json::json!({
            "id":"thinking_effort",
            "currentValue":"off",
            "options":[{"value":"off","name":"Off"}]
        }))
        .unwrap();
        assert!(effort(std::slice::from_ref(&config)).is_none());
        config.options.push(protocol::ConfigChoice {
            value: "high".into(),
            name: "High".into(),
            description: None,
        });
        assert_eq!(effort(&[config]).unwrap().current_value, "off");
    }
}
