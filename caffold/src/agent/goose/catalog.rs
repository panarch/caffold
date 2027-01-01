//! The inventory belongs to Goose. Only explicit picker additions belong to
//! Caffold, shared by all browsers connected to this server.
use super::{
    GooseClient, GooseError, InstallationStatus, ModelOption, RunnerStatus, Selection,
    probe::Probe,
    protocol::ConfigOption,
    settings::{effort, native, unavailable},
};
use crate::agent::driver::ModelReasoning;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::BTreeSet,
    fs,
    io::{ErrorKind, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    sync::Arc,
};
use tokio::sync::OnceCell;
use uuid::Uuid;

/// Requests queued during a refresh can use its result. A manual refresh
/// still needs to ask about fresh inventories skipped by an entry refresh.
pub(super) struct Refresh {
    completed: std::time::Instant,
    forced: bool,
    result: Result<(), GooseError>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Provider {
    provider_id: String,
    provider_name: String,
    configured: bool,
    acp: bool,
    supports_refresh: bool,
    refreshing: bool,
    stale: bool,
    last_updated_at: Option<String>,
    last_refresh_error: Option<String>,
    models: Vec<Model>,
}

#[derive(Clone, Deserialize)]
struct Model {
    id: String,
    name: String,
    // A refreshed inventory starts with no observations. Clones of one
    // inventory share a single lookup per model, including off-only answers.
    #[serde(skip)]
    effort: Arc<OnceCell<Option<ConfigOption>>>,
}

#[derive(Clone)]
pub(super) struct Catalog {
    pub(super) default: Option<Selection>,
    pub(super) mode: Option<String>,
    preference: Option<String>,
    providers: Vec<Provider>,
    skipped: BTreeSet<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GooseStatus {
    installation: InstallationStatus,
    runtime: RunnerStatus,
    providers: Vec<ProviderView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProviderView {
    id: String,
    name: String,
    last_updated_at: Option<String>,
    state: InventoryState,
    models: Vec<ModelView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum InventoryState {
    Ready,
    Stale,
    Skipped,
    Failed,
    Refreshing,
    Unrefreshed,
}

#[derive(Serialize)]
struct ModelView {
    key: String,
    id: String,
    name: String,
    group: Option<String>,
    visibility: Display,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Display {
    Default,
    Shown,
    Hidden,
}

#[derive(Deserialize)]
pub(crate) struct Visibility {
    key: String,
    visible: bool,
}

impl GooseClient {
    pub(super) async fn catalog(&self) -> Result<Catalog, GooseError> {
        if let Some(known) = self.inner.catalog.lock().await.as_ref() {
            return Ok(known.clone());
        }
        let _job = self.inner.refresh_job.lock().await;
        if let Some(known) = self.inner.catalog.lock().await.as_ref() {
            return Ok(known.clone());
        }
        self.read_catalog(None).await
    }

    async fn read_catalog(&self, refresh: Option<bool>) -> Result<Catalog, GooseError> {
        let mut probe = self.probe().await?;
        let read = Catalog::read(&mut probe, refresh).await?;
        *self.inner.catalog.lock().await = Some(read.clone());
        Ok(read)
    }

    pub(crate) async fn refresh_settings(&self, force: bool) -> Result<(), GooseError> {
        let requested = std::time::Instant::now();
        let mut last = self.inner.refresh_job.lock().await;
        if let Some(job) = &*last
            && job.completed >= requested
            && (job.forced || !force)
        {
            return job.result.clone();
        }
        let result = self.read_catalog(Some(force)).await.map(|_| ());
        *last = Some(Refresh {
            completed: std::time::Instant::now(),
            forced: force,
            result: result.clone(),
        });
        result
    }

    pub(super) async fn require_choice(&self, choice: &Selection) -> Result<(), GooseError> {
        if !self.catalog().await?.contains(choice) {
            return Err(unavailable());
        }
        Ok(())
    }

    pub(crate) async fn introspect(&self) -> Result<GooseStatus, GooseError> {
        let installation = self.inner.cli.status().await;
        let runtime = self.runtime_status().await;
        let visible = self.visible().await?;
        let providers = self
            .inner
            .catalog
            .lock()
            .await
            .as_ref()
            .map(|c| c.view(&visible))
            .unwrap_or_default();
        Ok(GooseStatus {
            installation,
            runtime,
            providers,
        })
    }

    async fn visible(&self) -> Result<BTreeSet<Selection>, GooseError> {
        let data = self.inner.data.clone();
        tokio::task::spawn_blocking(move || read(&data))
            .await
            .map_err(storage)?
    }

    pub(crate) async fn set_visible(&self, change: Visibility) -> Result<(), GooseError> {
        let selection = Selection::parse(&change.key)?;
        let catalog = self.catalog().await?;
        if !catalog.contains(&selection) || catalog.default.as_ref() == Some(&selection) {
            return Err(unavailable());
        }
        let data = self.inner.data.clone();
        let _write = self.inner.visibility.lock().await;
        tokio::task::spawn_blocking(move || {
            let mut visible = read(&data)?;
            if change.visible {
                visible.insert(selection);
            } else {
                visible.remove(&selection);
            }
            write(&data, &visible)
        })
        .await
        .map_err(storage)?
    }

    pub(crate) async fn models(&self) -> Result<Vec<ModelOption>, GooseError> {
        self.models_for(None).await
    }

    pub(crate) async fn models_for(
        &self,
        task: Option<&str>,
    ) -> Result<Vec<ModelOption>, GooseError> {
        let catalog = self.catalog().await?;
        let visible = self.visible().await?;
        let current = self.picker_choice(task).await?;

        Ok(catalog.models(&visible, current.as_ref()))
    }

    /// Only the selected entry may open an isolated session. The active Task
    /// and its saved level never write to another Task's shared inventory.
    pub(in crate::agent) async fn model_reasoning(
        &self,
        task: Option<&str>,
        key: &str,
    ) -> Result<ModelReasoning, GooseError> {
        let pair = Selection::parse(key)?;
        let catalog = self.catalog().await?;
        let current = self.picker_choice(task).await?.filter(|c| c.pair == pair);
        let model = catalog.model(&pair).ok_or_else(unavailable)?;

        if current.is_none()
            && matches!(
                catalog.display(&pair, &self.visible().await?),
                Display::Hidden
            )
        {
            return Err(unavailable());
        }

        let selected = current.as_ref().map(|choice| &choice.reasoning);
        if let Some(TaskReasoning::Live(answer)) = selected {
            return Ok(answer.clone());
        }

        let answer = model
            .effort
            .get_or_try_init(|| self.candidate_effort(&pair, catalog.preference.as_deref()))
            .await?;

        Ok(reasoning(answer.as_ref(), selected))
    }

    async fn picker_choice(&self, task: Option<&str>) -> Result<Option<PickerChoice>, GooseError> {
        let Some(task) = task else {
            return Ok(None);
        };

        let choice = if let Ok(session) = self.current(task).await {
            let options = session.options().await;
            PickerChoice {
                pair: Selection::current(&options)?,
                reasoning: TaskReasoning::Live(reasoning(effort(&options), None)),
            }
        } else {
            let snapshot = self.read_snapshot(task, None, 1).await?;
            PickerChoice {
                pair: snapshot.selection,
                reasoning: TaskReasoning::Saved(snapshot.effort),
            }
        };

        Ok(Some(choice))
    }
}

struct PickerChoice {
    pair: Selection,
    reasoning: TaskReasoning,
}

enum TaskReasoning {
    Live(ModelReasoning),
    Saved(Option<String>),
}

impl Catalog {
    fn models(
        &self,
        visible: &BTreeSet<Selection>,
        current: Option<&PickerChoice>,
    ) -> Vec<ModelOption> {
        let mut models = vec![];

        for provider in &self.providers {
            let mut unique = BTreeSet::new();
            let duplicates = provider
                .models
                .iter()
                .filter_map(|m| (!unique.insert(&m.name)).then_some(&m.name))
                .collect::<BTreeSet<_>>();

            for model in &provider.models {
                let Ok(pair) = Selection::new(provider.provider_id.clone(), model.id.clone())
                else {
                    continue;
                };
                let active = current.filter(|choice| choice.pair == pair);
                let visibility = self.display(&pair, visible);
                if active.is_none() && matches!(visibility, Display::Hidden) {
                    continue;
                }

                let display_name = if duplicates.contains(&model.name) {
                    format!("{} · {} ({})", provider.provider_name, model.name, model.id)
                } else {
                    format!("{} · {}", provider.provider_name, model.name)
                };

                models.push(ModelOption {
                    model: pair.key(),
                    display_name,
                    description: Some(model.id.clone()),
                    is_default: matches!(visibility, Display::Default),
                    reasoning: model.known_reasoning(active.map(|choice| &choice.reasoning)),
                    speeds: vec![],
                    supports_auto_mode: false,
                });
            }
        }

        if let Some(choice) = current
            && !self.contains(&choice.pair)
        {
            let pair = &choice.pair;
            models.push(ModelOption {
                model: pair.key(),
                display_name: format!("{} · {} (unavailable)", pair.provider, pair.model),
                description: Some(unavailable().to_string()),
                is_default: false,
                // An absent pair cannot confirm that there is no adjustment.
                // Keep submission pending until it returns or the user switches.
                reasoning: ModelReasoning::deferred(),
                speeds: vec![],
                supports_auto_mode: false,
            });
        }

        models
    }
}

impl Model {
    fn known_reasoning(&self, current: Option<&TaskReasoning>) -> ModelReasoning {
        if let Some(TaskReasoning::Live(live)) = current {
            return live.clone();
        }

        match self.effort.get() {
            Some(answer) => reasoning(answer.as_ref(), current),
            None => ModelReasoning::deferred(),
        }
    }
}

fn reasoning(option: Option<&ConfigOption>, current: Option<&TaskReasoning>) -> ModelReasoning {
    let Some(option) = option else {
        return ModelReasoning::unsupported();
    };

    let levels: Vec<_> = option.options.iter().map(|v| v.value.clone()).collect();
    let selected = match current {
        Some(TaskReasoning::Saved(Some(saved))) if levels.contains(saved) => saved,
        _ => &option.current_value,
    };

    ModelReasoning::known(levels, Some(selected.clone()))
}

impl Provider {
    fn needs_refresh(&self, force: bool) -> bool {
        self.supports_refresh
            && !self.refreshing
            && (force || self.stale || self.last_updated_at.is_none())
    }

    fn state(&self, skipped: bool) -> InventoryState {
        if self.refreshing {
            InventoryState::Refreshing
        } else if self.last_refresh_error.is_some() {
            InventoryState::Failed
        } else if skipped {
            InventoryState::Skipped
        } else if self.needs_refresh(false) && self.last_updated_at.is_none() {
            InventoryState::Unrefreshed
        } else if self.stale {
            InventoryState::Stale
        } else {
            InventoryState::Ready
        }
    }
}

async fn inventory(probe: &mut Probe) -> Result<Vec<Provider>, GooseError> {
    let mut list = probe
        .call("_goose/unstable/providers/list", json!({}))
        .await?;
    let providers: Vec<Provider> = serde_json::from_value(list["entries"].take())
        .map_err(|e| GooseError::Protocol(format!("Invalid Goose inventory: {e}")))?;
    Ok(providers
        .into_iter()
        .filter(|p| p.configured && native(&p.provider_id, p.acp))
        .collect())
}

impl Catalog {
    async fn read(probe: &mut Probe, refresh: Option<bool>) -> Result<Self, GooseError> {
        let defaults = probe
            .call("_goose/unstable/defaults/read", json!({}))
            .await?;
        let mode = probe
            .call(
                "_goose/unstable/config/read",
                json!({"key":"GOOSE_MODE","isSecret":false}),
            )
            .await?["value"]
            .as_str()
            .map(str::to_string);
        let preference = probe
            .call(
                "_goose/unstable/preferences/read",
                json!({"keys":["gooseThinkingEffort"]}),
            )
            .await
            .ok()
            .and_then(|r| {
                r["values"]
                    .as_array()?
                    .iter()
                    .find(|v| v["key"] == "gooseThinkingEffort")?["value"]
                    .as_str()
                    .map(str::to_owned)
            });
        let mut providers = inventory(probe).await?;
        let mut skipped = BTreeSet::new();
        if let Some(force) = refresh {
            let targets = providers
                .iter()
                .filter(|p| p.needs_refresh(force))
                .map(|p| p.provider_id.clone())
                .collect::<Vec<_>>();
            // Goose treats an empty array as a request to refresh everyone.
            if !targets.is_empty() {
                let answer = probe
                    .call(
                        "_goose/unstable/providers/inventory/refresh",
                        json!({"providerIds":targets}),
                    )
                    .await?;
                let refreshed = answer["refreshed"].as_array().ok_or_else(|| {
                    GooseError::Protocol("Missing inventory refresh result".into())
                })?;
                skipped.extend(
                    targets
                        .into_iter()
                        .filter(|id| !refreshed.iter().any(|v| v.as_str() == Some(id))),
                );
                providers = inventory(probe).await?;
            }
        }
        let default = match (
            defaults["providerId"].as_str(),
            defaults["modelId"].as_str(),
        ) {
            (Some(id), Some(model))
                if let Some(p) = providers.iter_mut().find(|p| p.provider_id == id) =>
            {
                let choice = Selection::new(id.into(), model.into())?;
                // Local and custom defaults can be absent from a seed catalog.
                if !p.models.iter().any(|m| m.id == model) {
                    p.models.insert(
                        0,
                        Model {
                            id: model.into(),
                            name: model.into(),
                            effort: Arc::default(),
                        },
                    );
                }
                Some(choice)
            }
            _ => None,
        };
        Ok(Self {
            default,
            providers,
            mode,
            preference,
            skipped,
        })
    }

    pub(super) fn contains(&self, selection: &Selection) -> bool {
        self.model(selection).is_some()
    }

    fn model(&self, selection: &Selection) -> Option<&Model> {
        self.providers
            .iter()
            .filter(|provider| provider.provider_id == selection.provider)
            .flat_map(|provider| &provider.models)
            .find(|model| model.id == selection.model)
    }

    fn display(&self, pair: &Selection, visible: &BTreeSet<Selection>) -> Display {
        if self.default.as_ref() == Some(pair) {
            Display::Default
        } else if visible.contains(pair) {
            Display::Shown
        } else {
            Display::Hidden
        }
    }

    fn view(&self, visible: &BTreeSet<Selection>) -> Vec<ProviderView> {
        self.providers
            .iter()
            .map(|p| ProviderView {
                id: p.provider_id.clone(),
                name: p.provider_name.clone(),
                last_updated_at: p.last_updated_at.clone(),
                state: p.state(self.skipped.contains(&p.provider_id)),
                models: p
                    .models
                    .iter()
                    .filter_map(|m| {
                        let pair = Selection::new(p.provider_id.clone(), m.id.clone()).ok()?;
                        let visibility = self.display(&pair, visible);
                        Some(ModelView {
                            key: pair.key(),
                            id: m.id.clone(),
                            name: m.name.clone(),
                            group: if p.provider_id == "openrouter" {
                                m.id.split_once('/')
                                    .map(|(prefix, _)| prefix.to_owned())
                                    .filter(|s| !s.is_empty())
                            } else {
                                None
                            },
                            visibility,
                        })
                    })
                    .collect(),
            })
            .collect()
    }
}

fn storage(e: impl std::fmt::Display) -> GooseError {
    GooseError::Binding(format!("Goose model visibility: {e}"))
}

fn read(data: &Path) -> Result<BTreeSet<Selection>, GooseError> {
    if data.is_symlink() {
        return Err(storage("linked data directory"));
    }
    let file = match fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(data.join("visible.json"))
    {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(BTreeSet::new()),
        Err(e) => return Err(storage(e)),
    };
    if !file.metadata().map_err(storage)?.is_file() {
        return Err(storage("expected a regular file"));
    }
    let entries: Vec<Selection> =
        serde_json::from_reader(file.take(4 * 1024 * 1024)).map_err(storage)?;
    entries
        .into_iter()
        .map(|s| Selection::new(s.provider, s.model))
        .collect()
}

fn write(data: &Path, visible: &BTreeSet<Selection>) -> Result<(), GooseError> {
    fs::create_dir_all(data).map_err(storage)?;
    let path = data.join(format!("{}.tmp", Uuid::new_v4()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)
        .map_err(storage)?;
    let result = (|| {
        let bytes = serde_json::to_vec(visible).map_err(storage)?;
        if bytes.len() > 4 * 1024 * 1024 {
            return Err(storage("visibility file too large"));
        }
        file.write_all(&bytes).map_err(storage)?;
        file.sync_all().map_err(storage)?;
        fs::rename(&path, data.join("visible.json")).map_err(storage)
    })();
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};

    fn fixture() -> Catalog {
        let provider = serde_json::from_value(json!({
            "providerId":"openrouter", "providerName":"OpenRouter", "configured":true, "acp":false,
            "supportsRefresh":true, "refreshing":false, "stale":true,
            "models":[{"id":"a","name":"Same"},{"id":"b","name":"Same"},{"id":"c","name":"Third"}]
        }))
        .unwrap();
        Catalog {
            default: Some(pair("a")),
            mode: None,
            preference: None,
            providers: vec![provider],
            skipped: BTreeSet::new(),
        }
    }

    fn pair(id: &str) -> Selection {
        Selection::new("openrouter".into(), id.into()).unwrap()
    }

    fn show(id: &str) -> Visibility {
        Visibility {
            key: pair(id).key(),
            visible: true,
        }
    }

    #[test]
    fn listing_models_reads_only_completed_observations() {
        let catalog = fixture();
        let visible = BTreeSet::from([pair("b"), pair("c")]);
        let models = catalog.models(&visible, None);
        assert_eq!(models.len(), 3);
        assert!(models.iter().all(|model| model.reasoning.is_deferred()));

        let a = catalog.model(&pair("a")).unwrap();
        let b = catalog.model(&pair("b")).unwrap();
        assert!(a.effort.get().is_none());
        b.effort.set(None).unwrap();

        let live = PickerChoice {
            pair: pair("b"),
            reasoning: TaskReasoning::Live(ModelReasoning::known(vec!["high".into()], None)),
        };
        let current = catalog.models(&visible, Some(&live));
        assert_eq!(current[1].reasoning.efforts(), ["high"]);

        let shared = catalog.models(&visible, None);
        assert_eq!(shared[1].reasoning, ModelReasoning::unsupported());
        assert!(shared[0].reasoning.is_deferred());
        assert!(shared[2].reasoning.is_deferred());
    }

    #[tokio::test]
    async fn concurrent_picker_changes_survive_restart_without_storing_computed_defaults() {
        let root = tempfile::tempdir().unwrap();
        let client = GooseClient::in_data_dir(root.path());
        *client.inner.catalog.lock().await = Some(fixture());
        assert_eq!(client.models().await.unwrap().len(), 1);
        assert!(client.set_visible(show("a")).await.is_err());
        assert!(client.set_visible(show("unknown")).await.is_err());
        let (a, b) = tokio::join!(client.set_visible(show("b")), client.set_visible(show("c")));
        a.unwrap();
        b.unwrap();
        let path = root.path().join("goose/visible.json");
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let other = GooseClient::in_data_dir(root.path());
        *other.inner.catalog.lock().await = Some(fixture());
        assert_eq!(
            other.visible().await.unwrap(),
            BTreeSet::from([pair("b"), pair("c")])
        );
        let models = other.models().await.unwrap();
        assert_eq!(models.len(), 3);
        assert_ne!(models[0].display_name, models[1].display_name);
        other
            .set_visible(Visibility {
                key: pair("b").key(),
                visible: false,
            })
            .await
            .unwrap();
        assert_eq!(client.models().await.unwrap().len(), 2);
    }

    #[test]
    fn a_damaged_or_redirected_visibility_file_is_not_replaced() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("visible.json");
        fs::write(&file, b"{").unwrap();
        assert!(read(root.path()).is_err());
        let dir = root.path().join("linked");
        symlink(root.path(), &dir).unwrap();
        assert!(read(&dir).is_err());
        let inside = root.path().join("other");
        fs::create_dir(&inside).unwrap();
        symlink(&file, inside.join("visible.json")).unwrap();
        assert!(read(&inside).is_err());
        assert!(write(&file, &BTreeSet::new()).is_err());
        assert_eq!(fs::read(file).unwrap(), b"{");
    }

    #[test]
    fn a_refresh_attempt_can_succeed_while_the_provider_reports_failure() {
        let provider: Provider = serde_json::from_value(json!({
            "providerId":"ollama", "providerName":"Ollama", "configured":true, "acp":false,
            "supportsRefresh":true, "refreshing":false, "stale":false, "models":[],
            "lastRefreshError":"private connection error"
        }))
        .unwrap();
        assert!(matches!(provider.state(false), InventoryState::Failed));
    }

    #[test]
    fn only_refreshable_idle_inventories_are_targets() {
        let mut p = fixture().providers.remove(0);
        assert!(p.needs_refresh(false));
        p.last_updated_at = Some("now".into());
        p.stale = false;
        assert!(!p.needs_refresh(false));
        assert!(p.needs_refresh(true));
        p.refreshing = true;
        assert!(!p.needs_refresh(true));
        p.refreshing = false;
        p.supports_refresh = false;
        assert!(!p.needs_refresh(true));
    }
}
