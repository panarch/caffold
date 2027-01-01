//! Native model/configuration choices. Passive menus only read the last explicit
//! catalog refresh; they never start OAuth or create a native session.
use super::{
    AntigravityClient, AntigravityError, ModelOption, PermissionModes, Session, SessionStart,
    TurnOptions, protocol, usage::UsageStatus,
};
use crate::agent::driver::{
    AgentError, ModelReasoning, NORMAL_SPEED, PermissionModeOption, REVIEWED_PERMISSION_MODE,
    Setting, TurnRejected, bounded,
};
use serde::{Deserialize, Serialize};
#[cfg(test)]
use serde_json::Value;
use std::{
    fs,
    io::{ErrorKind, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
};
use uuid::Uuid;

pub(super) const BYPASS: &str = "bypassPermissions";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Catalog {
    version: u32,
    models: Vec<CatalogModel>,
    modes: protocol::ConfigOption,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogModel {
    id: String,
    name: String,
    is_default: bool,
    thinking: Option<protocol::ConfigOption>,
}

impl AntigravityClient {
    pub(crate) async fn models(&self) -> Result<Vec<ModelOption>, AntigravityError> {
        let catalog = self.inner.catalog.lock().await;
        let catalog = catalog.as_ref().ok_or_else(|| {
            AntigravityError::Unreachable("Refresh Antigravity Settings after signing in".into())
        })?;
        Ok(catalog
            .models
            .iter()
            .map(|model| ModelOption {
                model: model.id.clone(),
                display_name: model.name.clone(),
                description: None,
                is_default: model.is_default,
                reasoning: ModelReasoning::known(
                    model
                        .thinking
                        .iter()
                        .flat_map(|option| &option.options)
                        .map(|choice| choice.value.clone())
                        .collect(),
                    model
                        .thinking
                        .as_ref()
                        .map(|option| option.current_value.clone()),
                ),
                // The native agent has no faster tier.
                speeds: Vec::new(),
                supports_auto_mode: false,
            })
            .collect())
    }

    pub(crate) async fn permission_modes(&self) -> Result<PermissionModes, AntigravityError> {
        let catalog = self.inner.catalog.lock().await;
        let catalog = catalog.as_ref().ok_or_else(|| {
            AntigravityError::Unreachable("Refresh Antigravity Settings after signing in".into())
        })?;
        Ok(PermissionModes {
            default_mode: catalog.modes.current_value.clone(),
            fixed_when_conversation_starts: false,
            options: catalog
                .modes
                .options
                .iter()
                .map(|choice| PermissionModeOption {
                    mode: choice.value.clone(),
                    label: choice.name.clone(),
                    description: choice.description.clone().unwrap_or_default(),
                    allowed: true,
                    unavailable_reason: None,
                    dangerous: false,
                })
                .chain(std::iter::once(PermissionModeOption {
                    mode: BYPASS.into(), label: "Bypass permissions".into(),
                    description: "Skip all native permission prompts. Restarts the idle CLI session when changed.".into(),
                    allowed: true, unavailable_reason: None, dangerous: true,
                }))
                .collect(),
        })
    }

    pub(crate) async fn accept_options(
        &self,
        options: &TurnOptions,
    ) -> Result<TurnOptions, TurnRejected> {
        let models = self
            .models()
            .await
            .map_err(|error| TurnRejected::Unavailable(error.into()))?;
        let model = bounded(options.model.as_deref(), 128).ok_or(TurnRejected::Model)?;
        let chosen = match model.as_deref() {
            Some(id) => Some(
                models
                    .iter()
                    .find(|model| model.model == id)
                    .ok_or(TurnRejected::Model)?,
            ),
            None => None,
        };

        let effort = bounded(options.effort.as_deref(), 64).ok_or(TurnRejected::Effort)?;
        if effort.as_ref().is_some_and(|effort| match chosen {
            Some(model) => !model.reasoning.efforts().contains(effort),
            None => !models
                .iter()
                .any(|model| model.reasoning.efforts().contains(effort)),
        }) {
            return Err(TurnRejected::Effort);
        }

        let permissions = self
            .permission_modes()
            .await
            .map_err(|error| TurnRejected::Unavailable(error.into()))?;
        let mode = options.permission_mode.clone();
        if mode.as_ref().is_some_and(|mode| {
            mode != REVIEWED_PERMISSION_MODE
                && !permissions
                    .options
                    .iter()
                    .any(|choice| choice.mode == *mode)
        }) {
            return Err(TurnRejected::Unavailable(
                AntigravityError::Protocol("unsupported Antigravity permission mode".into()).into(),
            ));
        }

        Ok(TurnOptions {
            model,
            effort,
            speed: NORMAL_SPEED.to_string(),
            permission_mode: mode,
        })
    }

    pub(in crate::agent) async fn update_settings(
        &self,
        task: &str,
        change: &mut Setting,
    ) -> Result<(), AgentError> {
        let current = self.current(task).await?;
        let mut selected = TurnOptions::default();
        change.apply_to(&mut selected);

        if let Some(mode) = &selected.permission_mode
            && current.bypass().await != (mode == BYPASS)
        {
            // A launch flag changes. Carry the same session's choices into the new process.
            let before = self.settings_of(task).await?;
            selected.model = before.model;
            selected.effort = before.effort;
        }

        let session = self
            .session_for_mode(task, current, selected.permission_mode.as_deref())
            .await?;

        let reservation = session.reserve().await?;
        let applied = self.apply_options(&session, &selected).await;
        session.release_reservation(reservation).await;

        let actual = applied?;
        if matches!(change, Setting::Permission(_))
            && selected.model.is_some()
            && (actual.model != selected.model || actual.effort != selected.effort)
        {
            return Err(AgentError::Failed(
                "Antigravity did not keep the model settings.".into(),
            ));
        }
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
        options: &TurnOptions,
    ) -> Result<TurnOptions, AntigravityError> {
        if let Some(model) = &options.model {
            session.configure(protocol::MODEL, model).await?;
        }
        if let Some(effort) = &options.effort {
            session.configure(protocol::THINKING, effort).await?;
        }
        if let Some(mode) = &options.permission_mode {
            let reviewed = mode == REVIEWED_PERMISSION_MODE;
            session
                .configure(
                    protocol::MODE,
                    if reviewed || mode == BYPASS {
                        "default"
                    } else {
                        mode
                    },
                )
                .await?;
            session.set_reviewed(reviewed).await;
        }
        settings(
            &session.options().await,
            session.reviewed().await,
            session.bypass().await,
        )
    }

    pub(crate) async fn settings_of(&self, task: &str) -> Result<TurnOptions, AntigravityError> {
        let session = self.current(task).await?;
        let options = settings(
            &session.options().await,
            session.reviewed().await,
            session.bypass().await,
        )?;
        Ok(options)
    }

    pub(crate) async fn refresh_settings(&self, cwd: &str) -> Result<(), AntigravityError> {
        let _runtime = self.runtime_access()?;
        let _job = self.inner.refresh_job.try_lock().map_err(|_| {
            AntigravityError::Protocol("a Settings refresh is already running".into())
        })?;
        let executable = match self.inner.cli.executable().await {
            Ok(path) => path,
            Err(AntigravityError::NotInstalled) => return Ok(()),
            Err(error) => return Err(error),
        };

        let (usage, catalog) = tokio::join!(
            UsageStatus::read(&executable, cwd),
            self.refresh_catalog(cwd),
        );
        *self.inner.usage.lock().await = UsageStatus::from_result(usage);
        let catalog_error = match catalog {
            Ok(catalog) => {
                *self.inner.catalog.lock().await = Some(catalog);
                None
            }
            Err(error) => Some(error.to_string()),
        };
        *self.inner.catalog_error.lock().await = catalog_error;
        Ok(())
    }

    async fn refresh_catalog(&self, cwd: &str) -> Result<Catalog, AntigravityError> {
        let task = Uuid::new_v4().to_string();
        let catalog = match self
            .open_for(
                &task,
                Some(cwd),
                SessionStart::New { first: false },
                false,
                false,
            )
            .await
        {
            Ok(session) => Catalog::inspect(&session).await,
            Err(error) => Err(error),
        };
        self.erase(&task).await?;
        let catalog = catalog?;

        let directory = self.inner.data.clone();
        tokio::task::spawn_blocking(move || {
            catalog.write(&directory)?;
            Ok(catalog)
        })
        .await
        .map_err(|e| AntigravityError::Record(e.to_string()))?
    }
}

pub(super) fn settings(
    options: &[protocol::ConfigOption],
    reviewed: bool,
    bypass: bool,
) -> Result<TurnOptions, AntigravityError> {
    Ok(TurnOptions {
        model: Some(
            protocol::config(options, protocol::MODEL)?
                .current_value
                .clone(),
        ),
        effort: options
            .iter()
            .find(|option| option.id == protocol::THINKING)
            .map(|option| option.current_value.clone()),
        speed: NORMAL_SPEED.to_string(),
        permission_mode: Some(if bypass {
            BYPASS.into()
        } else if reviewed {
            REVIEWED_PERMISSION_MODE.into()
        } else {
            protocol::config(options, protocol::MODE)?
                .current_value
                .clone()
        }),
    })
}

impl Catalog {
    async fn inspect(session: &Session) -> Result<Self, AntigravityError> {
        let options = session.options().await;
        let model = protocol::config(&options, protocol::MODEL)?.clone();
        let modes = protocol::config(&options, protocol::MODE)?.clone();

        let mut models = Vec::new();
        for choice in &model.options {
            session.configure(protocol::MODEL, &choice.value).await?;
            let options = session.options().await;
            models.push(CatalogModel {
                id: choice.value.clone(),
                name: choice.name.clone(),
                is_default: choice.value == model.current_value,
                thinking: options
                    .iter()
                    .find(|option| option.id == protocol::THINKING)
                    .cloned(),
            });
        }

        let catalog = Self {
            version: 2,
            models,
            modes,
        };
        catalog.validate()?;
        Ok(catalog)
    }

    pub(super) fn read(directory: &Path) -> Result<Option<Self>, AntigravityError> {
        check_directory(directory)?;
        let mut file = match fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(directory.join("catalog.json"))
        {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(AntigravityError::Record(error.to_string())),
        };

        if !file
            .metadata()
            .map_err(|error| AntigravityError::Record(error.to_string()))?
            .is_file()
        {
            return Err(AntigravityError::Record(
                "model catalog is not a regular file".into(),
            ));
        }
        let mut bytes = Vec::new();
        Read::by_ref(&mut file)
            .take(65537)
            .read_to_end(&mut bytes)
            .map_err(|error| AntigravityError::Record(error.to_string()))?;
        if bytes.len() > 65536 {
            return Err(AntigravityError::Record(
                "model catalog exceeds its limit".into(),
            ));
        }

        let catalog: Self = serde_json::from_slice(&bytes)
            .map_err(|e| AntigravityError::Protocol(e.to_string()))?;
        if catalog.version != 2 {
            return Ok(None);
        }
        catalog.validate()?;
        Ok(Some(catalog))
    }

    fn validate(&self) -> Result<(), AntigravityError> {
        if self.version != 2
            || self.models.is_empty()
            || self.models.iter().filter(|model| model.is_default).count() != 1
            || self.models.iter().any(|model| {
                model.id.is_empty()
                    || model.thinking.as_ref().is_some_and(|thinking| {
                        thinking.id != protocol::THINKING
                            || !thinking
                                .options
                                .iter()
                                .any(|choice| choice.value == thinking.current_value)
                    })
            })
            || !self
                .modes
                .options
                .iter()
                .any(|choice| choice.value == self.modes.current_value)
        {
            return Err(AntigravityError::Protocol("invalid native catalog".into()));
        }
        Ok(())
    }

    fn write(&self, directory: &Path) -> Result<(), AntigravityError> {
        check_directory(directory)?;
        fs::create_dir_all(directory).map_err(|e| AntigravityError::Record(e.to_string()))?;

        let temporary = directory.join(format!(".catalog-{}.tmp", Uuid::new_v4()));
        let result = (|| {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&temporary)
                .map_err(|e| AntigravityError::Record(e.to_string()))?;
            file.write_all(
                &serde_json::to_vec(self).map_err(|e| AntigravityError::Record(e.to_string()))?,
            )
            .map_err(|e| AntigravityError::Record(e.to_string()))?;
            fs::rename(&temporary, directory.join("catalog.json"))
                .map_err(|e| AntigravityError::Record(e.to_string()))
        })();
        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result
    }
}

fn check_directory(directory: &Path) -> Result<(), AntigravityError> {
    match fs::symlink_metadata(directory) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => Ok(()),
        Ok(_) => Err(AntigravityError::Record(
            "catalog directory is not a regular directory".into(),
        )),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(AntigravityError::Record(error.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn catalog() -> Catalog {
        serde_json::from_value(serde_json::json!({"version":2,"models":[{"id":"native-model","name":"Native model","isDefault":true,"thinking":{"id":"thought_level","currentValue":"low","options":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]}}],"modes":{"id":"mode","currentValue":"default","options":[{"value":"default","name":"Default"},{"value":"accept-edits","name":"Accept edits"}]}})).unwrap()
    }

    #[tokio::test]
    async fn one_refresh_owner_releases_after_inspection() {
        let client = AntigravityClient::uninstalled();
        let job = client.inner.refresh_job.lock().await;
        assert!(client.refresh_settings(".").await.is_err());
        assert!(client.introspect().await.refreshing);

        drop(job);
        client.refresh_settings(".").await.unwrap();
        assert!(!client.introspect().await.refreshing);
    }

    #[tokio::test]
    async fn usage_refresh_succeeds_when_the_catalog_session_cannot_open() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        fs::create_dir(&bin).unwrap();
        symlink(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src/agent/antigravity/installation/fixtures/fake-agy-1.5.23"),
            bin.join("agy"),
        )
        .unwrap();
        let client = AntigravityClient::at_paths(root.path(), root.path().to_owned());

        client
            .refresh_settings(root.path().to_str().unwrap())
            .await
            .unwrap();
        let status = serde_json::to_value(client.introspect().await).unwrap();
        assert!(status["modelsError"].is_string());
        assert_eq!(status["usage"]["error"], Value::Null);
        assert_eq!(status["usage"]["windows"][0]["percent"], 25.0);
    }

    #[tokio::test]
    async fn cached_native_choices_validate_explicit_options_without_overwriting_unspecified_task_choices()
     {
        let client = AntigravityClient::uninstalled();
        *client.inner.catalog.lock().await = Some(catalog());

        let options = client
            .accept_options(&TurnOptions {
                model: None,
                effort: None,
                speed: NORMAL_SPEED.to_string(),
                permission_mode: None,
            })
            .await
            .unwrap();
        assert!(
            options.model.is_none()
                && options.effort.is_none()
                && options.permission_mode.is_none()
        );

        assert!(
            client
                .accept_options(&TurnOptions {
                    model: Some("invented".into()),
                    ..options.clone()
                })
                .await
                .is_err()
        );
        assert!(
            client
                .accept_options(&TurnOptions {
                    effort: Some("ultra".into()),
                    ..options.clone()
                })
                .await
                .is_err()
        );

        // Like Grok, the native agent has no faster tier; the applied
        // settings explicitly report ordinary speed.
        assert_eq!(
            client
                .accept_options(&TurnOptions {
                    speed: "fast".into(),
                    ..options.clone()
                })
                .await
                .unwrap()
                .speed,
            NORMAL_SPEED
        );

        assert!(
            client
                .accept_options(&TurnOptions {
                    permission_mode: Some("invented".into()),
                    ..options
                })
                .await
                .is_err()
        );

        assert_eq!(
            client.models().await.unwrap()[0].reasoning.efforts(),
            ["low", "high"]
        );
        assert!(
            client
                .permission_modes()
                .await
                .unwrap()
                .options
                .iter()
                .any(|mode| mode.mode == BYPASS && mode.dangerous)
        );
    }

    #[test]
    fn catalog_roundtrip_rejects_malformed_and_linked_sources() {
        let root = tempfile::tempdir().unwrap();
        assert!(Catalog::read(root.path()).unwrap().is_none());

        catalog().write(root.path()).unwrap();
        assert_eq!(
            Catalog::read(root.path()).unwrap().unwrap().models[0].id,
            "native-model"
        );

        let path = root.path().join("catalog.json");
        fs::write(&path, b"malformed").unwrap();
        assert!(Catalog::read(root.path()).is_err());

        fs::remove_file(&path).unwrap();
        symlink("/etc/hosts", &path).unwrap();
        assert!(Catalog::read(root.path()).is_err());
    }

    #[tokio::test]
    async fn models_without_thought_options_have_no_effort_and_old_choices_are_not_translated() {
        let client = AntigravityClient::uninstalled();
        let mut native = catalog();
        native.models[0].thinking = None;
        native.validate().unwrap();
        *client.inner.catalog.lock().await = Some(native);

        let models = client.models().await.unwrap();
        assert!(models[0].reasoning.efforts().is_empty());
        assert_eq!(models[0].reasoning.default_effort(), None);

        let options = TurnOptions {
            model: Some("native-model".into()),
            effort: Some("low".into()),
            speed: NORMAL_SPEED.to_string(),
            permission_mode: None,
        };
        assert!(matches!(
            client.accept_options(&options).await,
            Err(TurnRejected::Effort)
        ));

        for mode in ["auto_edit", "yolo"] {
            assert!(matches!(
                client
                    .accept_options(&TurnOptions {
                        effort: None,
                        permission_mode: Some(mode.into()),
                        ..options.clone()
                    })
                    .await,
                Err(TurnRejected::Unavailable(_))
            ));
        }
    }

    #[test]
    fn cli_catalog_discards_the_old_version_and_reports_launch_permissions() {
        let root = tempfile::tempdir().unwrap();
        let mut old = catalog();
        old.version = 1;
        old.models[0].thinking.as_mut().unwrap().id = "thinking_level".into();
        old.write(root.path()).unwrap();
        assert!(Catalog::read(root.path()).unwrap().is_none());

        let native = catalog();
        let options = vec![
            protocol::ConfigOption {
                id: protocol::MODEL.into(),
                current_value: "native-model".into(),
                options: vec![],
            },
            native.modes,
        ];
        assert_eq!(settings(&options, false, false).unwrap().effort, None);
        assert_eq!(
            settings(&options, false, false)
                .unwrap()
                .permission_mode
                .as_deref(),
            Some("default")
        );
        assert_eq!(
            settings(&options, true, false)
                .unwrap()
                .permission_mode
                .as_deref(),
            Some(REVIEWED_PERMISSION_MODE)
        );
        assert_eq!(
            settings(&options, true, true)
                .unwrap()
                .permission_mode
                .as_deref(),
            Some(BYPASS)
        );
    }
}
