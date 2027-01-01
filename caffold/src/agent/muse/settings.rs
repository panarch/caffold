//! The menu asks only for version. Account and usage reads belong to Settings.

use super::{MuseClient, Result, decode, failed, transport::meta_catalog, unavailable};
use crate::agent::{
    AgentError, NORMAL_SPEED, PermissionModes, TurnOptions, TurnRejected,
    driver::{
        AgentInstallation, ModelOption, ModelReasoning, PermissionModeOption,
        REVIEWED_PERMISSION_MODE, bounded,
    },
};
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{process::Command, time::timeout};

const MINIMUM: &str = "1.4.28";

// Older Tasks stored this local choice instead of the daemon's actual model ID.
const HOST_DEFAULT: &str = "muse:default";

pub(super) fn explicit_model(options: &TurnOptions) -> Option<&str> {
    options.model.as_deref().filter(|id| *id != HOST_DEFAULT)
}

pub(super) fn session_options(options: &TurnOptions, session: &Value) -> TurnOptions {
    TurnOptions {
        model: session["modelId"]
            .as_str()
            .or_else(|| explicit_model(options))
            .map(str::to_owned),
        ..options.clone()
    }
}

pub(super) const ASK: &str = ":ask-me";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MuseStatus {
    installation: AgentInstallation,
    cli_path: Option<std::path::PathBuf>,
    daemon_version: Option<String>,
    workspace_trust: Option<bool>,
    account: Option<Account>,
    usage: Option<Usage>,
    models: Vec<ModelOption>,
    error: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    state: String,
    label: Option<String>,
    credential_required: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    tier: String,
    observed_at_ms: u64,
    window: Option<Window>,
    weekly: Option<Window>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Window {
    used_percent: f64,
    resets_at_ms: Option<u64>,
    window_duration_mins: Option<u64>,
}

impl MuseClient {
    pub(super) fn executable(&self) -> Result<&str> {
        self.bindings().map(|_| self.0.executable.as_str())
    }

    pub(crate) async fn installation(&self) -> AgentInstallation {
        let Ok(exe) = self.executable() else {
            return AgentInstallation::NotInstalled;
        };
        match installed(exe).await {
            Ok(Some(v)) if supported(&v).is_ok() => AgentInstallation::Ready { version: v },
            Ok(None) => AgentInstallation::NotInstalled,
            other => AgentInstallation::Unavailable {
                version: other.ok().flatten(),
            },
        }
    }

    pub(crate) async fn status(&self) -> MuseStatus {
        let cli_path = self.executable().ok().and_then(|exe| {
            std::env::var_os("PATH").and_then(|path| {
                std::env::split_paths(&path)
                    .map(|d| d.join(exe))
                    .find(|p| p.is_file())
            })
        });

        let mut status = MuseStatus {
            cli_path,
            installation: self.installation().await,
            daemon_version: None,
            workspace_trust: None,
            account: None,
            usage: None,
            models: Vec::new(),
            error: None,
        };

        if !matches!(status.installation, AgentInstallation::Ready { .. }) {
            return status;
        }
        let conn = match self.connection().await {
            Ok(c) => c,
            Err(e) => {
                status.error = Some(e.to_string());
                return status;
            }
        };
        status.daemon_version = Some(conn.server_version.clone());
        status.workspace_trust = Some(conn.trusted);

        let (account, usage, models) = tokio::join!(
            conn.call("account/read", json!({})),
            conn.call("usage/read", json!({})),
            self.models()
        );

        match account.and_then(decode) {
            Ok(value) => status.account = Some(value),
            Err(error) => status.error = Some(error.to_string()),
        }

        match usage {
            Ok(v) if !v["usage"].is_null() => {
                status.usage = decode(v["usage"].clone()).ok();
            }

            Err(error) if status.error.is_none() => status.error = Some(error.to_string()),
            _ => {}
        }

        match models {
            Ok(models) => status.models = models,
            Err(e) => status.error = Some(e.to_string()),
        }

        status
    }

    pub(crate) async fn models(&self) -> Result<Vec<ModelOption>> {
        self.model_options(None).await
    }

    async fn model_options(&self, selected: Option<&str>) -> Result<Vec<ModelOption>> {
        let conn = self.connection().await?;
        let catalog = conn.call("model/list", json!({})).await?;
        if catalog["providerId"] != "meta"
            || !matches!(
                catalog["source"].as_str(),
                Some("bundledCatalog" | "providerCatalog")
            )
        {
            return options(&catalog);
        }

        let settings = conn.call("settings/read", json!({})).await?;
        let values = &settings["values"];
        if values["provider"] != "meta" {
            return Ok(Vec::new());
        }

        let default = values["model"].as_str().filter(|id| valid_id(id));
        let mut models = if catalog["source"] == "providerCatalog" {
            options(&catalog)?
        } else {
            // A menu read refreshes discovery. Reuse its complete rows when
            // validating Task creation and the first prompt, including effort.
            let requested = Instant::now();
            let mut recent = conn.recent_meta_models.lock().await;

            if let Some((at, offered)) = &*recent
                && (*at >= requested
                    || (at.elapsed() < Duration::from_secs(60)
                        && selected.is_some_and(|id| offered.iter().any(|m| m.model == id))))
            {
                offered.clone()
            } else {
                let models = meta_models(self.executable()?, default).await;
                *recent = Some((Instant::now(), models.clone()));
                models
            }
        };

        // A catalog recommendation can differ from the user's CLI choice.
        if let Some(id) = default
            && models.iter().any(|m| m.model == id)
        {
            for model in &mut models {
                model.is_default = model.model == id;
            }
        }

        Ok(models)
    }

    pub(crate) async fn permission_modes(&self, _cwd: &str) -> Result<PermissionModes> {
        let reply = self
            .connection()
            .await?
            .call("permissionProfile/list", json!({}))
            .await?;

        let profiles: Vec<Profile> = decode(reply["profiles"].clone())?;
        let options = profiles
            .into_iter()
            .map(|p| {
                let allowed = p.available && p.profile_id != ":unrestricted";
                PermissionModeOption {
                    dangerous: p.profile_id == ":unrestricted",
                    mode: p.profile_id,
                    label: p.label,
                    description: p.description.unwrap_or_default(),
                    allowed,
                    unavailable_reason: (!allowed)
                        .then(|| "Unavailable under the Muse daemon's sandbox policy.".into()),
                }
            })
            .collect();

        Ok(PermissionModes {
            default_mode: ASK.into(),
            options,
            fixed_when_conversation_starts: false,
        })
    }

    pub(crate) async fn accept_options(
        &self,
        selected: &TurnOptions,
    ) -> std::result::Result<TurnOptions, TurnRejected> {
        let model = bounded(explicit_model(selected), 128).ok_or(TurnRejected::Model)?;
        let effort = bounded(selected.effort.as_deref(), 64).ok_or(TurnRejected::Effort)?;

        let model = if model.is_some() || effort.is_some() {
            let catalog = self
                .model_options(model.as_deref())
                .await
                .map_err(TurnRejected::Unavailable)?;

            let choice = catalog
                .into_iter()
                .find(|m| model.as_ref().map_or(m.is_default, |id| *id == m.model))
                .ok_or(TurnRejected::Model)?;
            if let Some(e) = &effort
                && !choice.reasoning.efforts().contains(e)
            {
                return Err(TurnRejected::Effort);
            }

            // An effort alone must reach the same model it was validated for.
            // The daemon's implicit model may differ from the CLI setting.
            Some(choice.model)
        } else {
            None
        };

        let mode = selected.permission_mode.as_deref().unwrap_or(ASK);
        let native = profile(mode);
        let modes = self
            .permission_modes("")
            .await
            .map_err(TurnRejected::Unavailable)?;
        if selected.speed != NORMAL_SPEED
            || !modes.options.iter().any(|p| p.mode == native && p.allowed)
        {
            return Err(TurnRejected::Unavailable(AgentError::Held(
                "Unsupported Muse speed or permission profile.".into(),
            )));
        }

        Ok(TurnOptions {
            model,
            effort,
            speed: NORMAL_SPEED.into(),
            permission_mode: Some(mode.into()),
        })
    }
}

pub(super) fn profile(mode: &str) -> &str {
    if mode == REVIEWED_PERMISSION_MODE {
        ASK
    } else {
        mode
    }
}

pub(super) async fn version(exe: &str) -> Result<()> {
    let value = installed(exe)
        .await?
        .ok_or_else(|| unavailable("Muse Code is not installed."))?;
    supported(&value)
}

async fn installed(exe: &str) -> Result<Option<String>> {
    let result = timeout(
        Duration::from_secs(4),
        Command::new(exe)
            .arg("--version")
            .env("MUSE_NO_AUTO_UPDATE", "1")
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| unavailable("Muse version timed out."))?;

    match result {
        Ok(o) if o.status.success() => {
            Ok(Some(String::from_utf8_lossy(&o.stdout).trim().to_string()))
        }

        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(unavailable("Could not read the Muse CLI version.")),
    }
}

pub(super) fn supported(value: &str) -> Result<()> {
    let raw = value
        .strip_prefix("Muse Code ")
        .unwrap_or(value)
        .split_whitespace()
        .next()
        .unwrap_or_default();
    if Version::parse(raw).is_ok_and(|v| v.major == 1 && v >= Version::new(1, 4, 28)) {
        Ok(())
    } else {
        Err(failed(format!(
            "Muse Code {MINIMUM} or later in the 1.x series is required. Check the installed CLI and running daemon."
        )))
    }
}

fn options(catalog: &Value) -> Result<Vec<ModelOption>> {
    let models: Vec<Model> = decode(catalog["models"].clone())?;
    Ok(models.into_iter().map(Model::option).collect())
}

async fn meta_models(exe: &str, default: Option<&str>) -> Vec<ModelOption> {
    // Without a configured model, use a real CLI id to trigger discovery.
    // The seed does not determine the default or start a session.
    let mut ids = if default.is_none() {
        list_meta_models(exe).await
    } else {
        vec![]
    };

    if let Some(seed) = default.or_else(|| ids.first().map(String::as_str))
        && let Ok(Ok(catalog)) = timeout(Duration::from_secs(5), meta_catalog(exe, seed)).await
        && let Ok(models) = options(&catalog)
    {
        return models;
    }

    // The CLI can supply model IDs when MSP discovery is unavailable. It
    // cannot supply effort tiers. Never infer them from the temporary bundle.
    if let Some(id) = default {
        ids = list_meta_models(exe).await;
        if ids.is_empty() {
            ids.push(id.to_owned());
        }
    }

    ids.into_iter()
        .map(|id| ModelOption {
            is_default: false,
            display_name: id.clone(),
            model: id,
            description: None,
            reasoning: ModelReasoning::unsupported(),
            speeds: vec![],
            supports_auto_mode: false,
        })
        .collect()
}

async fn list_meta_models(exe: &str) -> Vec<String> {
    let output = timeout(
        Duration::from_secs(8),
        Command::new(exe)
            .args(["exec", "--provider", "meta", "--list-models"])
            .env("MUSE_NO_AUTO_UPDATE", "1")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await;

    let Ok(Ok(output)) = output else {
        return vec![];
    };
    if !output.status.success() {
        return vec![];
    }

    let Ok(stdout) = String::from_utf8(output.stdout) else {
        return vec![];
    };
    let mut ids = Vec::new();
    for id in stdout.lines().map(str::trim) {
        if valid_id(id) && !ids.iter().any(|item| item == id) {
            ids.push(id.to_owned());
        }
    }

    ids
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id != HOST_DEFAULT
        && !id.chars().any(|c| c.is_whitespace() || c.is_control())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    model_id: String,
    display_label: String,
    description: Option<String>,
    is_default: bool,
    default_reasoning_effort: Option<String>,
    variants: Option<Value>,
    reasoning_effort_variants: Option<Value>,
}

impl Model {
    fn option(self) -> ModelOption {
        // variants is complete and ordered. reasoningEffortVariants only
        // describes a subset, even an empty one. "unknown" offers no choice.
        let efforts: Vec<_> = self
            .variants
            .as_ref()
            .or(self.reasoning_effort_variants.as_ref())
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().or_else(|| v["tier"].as_str()))
            .map(str::to_owned)
            .collect();

        ModelOption {
            model: self.model_id,
            display_name: self.display_label,
            description: self.description,
            is_default: self.is_default,
            reasoning: ModelReasoning::known(efforts, self.default_reasoning_effort),
            speeds: vec![],
            supports_auto_mode: false,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    profile_id: String,
    label: String,
    description: Option<String>,
    available: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_ends_of_the_connection_must_be_compatible() {
        supported("Muse Code 1.4.28 (1.4.28-R10562.1)").unwrap();
        supported("1.4.29").unwrap();

        assert!(supported("1.4.27").is_err());
        assert!(supported("2.0.0").is_err());
        assert!(supported("1.4").is_err());
    }

    #[test]
    fn complete_variants_take_precedence_over_described_tiers() {
        let row: Model = decode(json!({
            "modelId": "ember",
            "displayLabel": "Ember",
            "isDefault": true,
            "variants": ["low", "high", "max"],
            "defaultReasoningEffort": "max",
            "reasoningEffortVariants": [{"tier": "high", "description": "more"}],
        }))
        .unwrap();

        let choice = row.option();
        assert_eq!(choice.reasoning.efforts(), ["low", "high", "max"]);
        assert_eq!(choice.reasoning.default_effort(), Some("max"));
    }

    #[test]
    fn unknown_effort_support_cannot_offer_a_default() {
        let row: Model = decode(json!({
            "modelId": "other", "displayLabel": "Other", "isDefault": true,
            "variants": "unknown", "defaultReasoningEffort": "high",
        }))
        .unwrap();

        let choice = row.option();

        assert!(choice.reasoning.efforts().is_empty());
        assert!(choice.reasoning.default_effort().is_none());
    }

    #[test]
    fn a_catalog_entry_does_not_need_to_be_active_to_be_offered() {
        let row: Model = decode(json!({
            "modelId": "ember",
            "displayLabel": "Ember",
            "isDefault": false,
            "isActive": false,
            "defaultReasoningEffort": "high",
            "reasoningEffortVariants": [{"tier": "high", "description": "more"}],
        }))
        .unwrap();

        let choice = row.option();
        assert_eq!(choice.model, "ember");
        assert_eq!(choice.reasoning.efforts(), ["high"]);
        assert_eq!(choice.reasoning.default_effort(), Some("high"));
        assert!(choice.speeds.is_empty());
    }

    #[test]
    fn the_default_and_reviewed_mode_are_caffold_choices() {
        let options = TurnOptions {
            model: Some(HOST_DEFAULT.into()),
            ..Default::default()
        };

        assert_eq!(explicit_model(&options), None);
        assert_eq!(profile(REVIEWED_PERMISSION_MODE), ":ask-me");
        assert_eq!(profile(":read-only"), ":read-only");
    }
}
