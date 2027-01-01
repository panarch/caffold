//! One catalog for MCP, conversation details, Settings, and the static listener.
mod files;

use crate::{
    agent::preview_tools::PreviewCall,
    app::{
        auth::BrowserAuth,
        error::ApiError,
        tailscale::{PreviewLinks, PreviewServer},
    },
    task_store::{Preview, TaskStore, TaskStoreError, TaskStoreTables},
};
use chrono::Utc;
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};
use tokio::{net::TcpListener, sync::broadcast};
use uuid::Uuid;

#[derive(Clone)]
pub(super) struct Previews {
    root: PathBuf,
    store: TaskStore,
    links: Arc<OnceLock<PreviewLinks>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Item {
    preview_id: String,
    title: String,
    description: String,
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unavailable: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentItem {
    #[serde(flatten)]
    item: Item,
    directory_path: PathBuf,
}

pub(super) enum DeleteScope {
    Conversation(String),
    Settings,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Deleted {
    preview_id: String,
    files_removed: bool,
}

#[derive(Serialize)]
pub(super) struct Catalog {
    server: Option<PreviewServer>,
    groups: Vec<Group>,
}

#[derive(Serialize)]
struct Group {
    kind: Owner,
    id: String,
    name: String,
    items: Vec<Item>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Owner {
    Bot,
    Task,
}

impl Previews {
    pub(super) fn new(root: PathBuf, store: TaskStore) -> Self {
        Self {
            root,
            store,
            links: Arc::default(),
        }
    }

    pub(super) fn start(
        &self,
        auth: BrowserAuth,
        listener: Option<TcpListener>,
        links: PreviewLinks,
        shutdown: broadcast::Receiver<()>,
    ) {
        if let Some(listener) = listener {
            files::serve(
                auth,
                listener,
                self.root.clone(),
                self.store.clone(),
                shutdown,
            );
            let _ = self.links.set(links);
        }
    }

    pub(super) async fn execute(&self, task: &str, call: PreviewCall) -> Result<Value, ApiError> {
        let row = match call {
            PreviewCall::ListPreviews {} => {
                let items = self.list(task, None).await?;
                let entries: Vec<_> = items.into_iter().map(|item| self.for_agent(item)).collect();
                return Ok(json!(entries));
            }
            PreviewCall::DeletePreview { preview_id } => {
                let scope = DeleteScope::Conversation(task.to_owned());
                let (_, deleted) = self.delete(scope, preview_id).await?;
                return Ok(json!(deleted));
            }
            PreviewCall::CreatePreview { title, description } => {
                let service = self.clone();
                let task = task.to_owned();
                blocking(move || service.create(task, title, description)).await?
            }
            PreviewCall::UpdatePreview {
                preview_id,
                title,
                description,
            } => {
                let store = self.store.clone();
                let task = task.to_owned();
                blocking(move || update(&store, &task, &preview_id, title, description)).await?
            }
        };

        let origin = self.origin().await;
        Ok(json!(self.for_agent(Item::new(row, origin.as_deref()))))
    }

    fn for_agent(&self, item: Item) -> AgentItem {
        AgentItem {
            directory_path: self.root.join(&item.preview_id),
            item,
        }
    }

    fn create(
        &self,
        task_id: String,
        title: String,
        description: String,
    ) -> Result<Preview, ApiError> {
        let row = Preview {
            preview_id: Uuid::new_v4().to_string(),
            task_id,
            title,
            description,
            created_at: Utc::now().naive_utc(),
        };

        let directory = self.root.join(&row.preview_id);
        ensure_root(&self.root)
            .and_then(|_| fs::create_dir(&directory))
            .map_err(internal)?;

        if let Err(error) = self.store.transaction(|t| {
            if t.managed_task(&row.task_id)?.is_none() {
                return Err(TaskStoreError::PreviewNotFound);
            }
            t.insert_preview(&row)
        }) {
            if let Err(e) = fs::remove_dir(&directory) {
                tracing::warn!(%e, "Could not discard unregistered preview");
            }
            return Err(preview_error(error));
        }
        Ok(row)
    }

    pub(super) async fn count(&self, task: &str) -> Result<usize, ApiError> {
        let store = self.store.clone();
        let task = task.to_owned();
        blocking(move || {
            store
                .read(|t| t.preview_count(&task))
                .map_err(preview_error)
        })
        .await
    }

    pub(super) async fn list(&self, task: &str, host: Option<&str>) -> Result<Vec<Item>, ApiError> {
        let store = self.store.clone();
        let task = task.to_owned();
        let rows =
            blocking(move || store.read(|t| t.previews(&task)).map_err(preview_error)).await?;
        if rows.is_empty() {
            return Ok(vec![]);
        }

        let origin = match (self.links.get(), host) {
            (Some(links), Some(host)) => links
                .server()
                .await
                .and_then(|server| server.for_browser(host)),
            (_, None) => self.origin().await,
            (None, _) => None,
        };

        Ok(rows
            .into_iter()
            .map(|row| Item::new(row, origin.as_deref()))
            .collect())
    }

    pub(super) async fn catalog(&self, host: &str) -> Result<Catalog, ApiError> {
        let server = match self.links.get() {
            Some(links) => links.server().await,
            None => None,
        };

        let store = self.store.clone();
        let origin = server.as_ref().and_then(|server| server.for_browser(host));

        blocking(move || {
            let groups = store
                .read(|t| groups(t, origin.as_deref()))
                .map_err(preview_error)?;
            Ok(Catalog { server, groups })
        })
        .await
    }

    async fn origin(&self) -> Option<String> {
        self.links.get()?.origin().await
    }

    // Resolve the owner for detail publication in the same transaction that
    // removes the row. Only Settings can operate without a conversation.
    pub(super) async fn delete(
        &self,
        scope: DeleteScope,
        id: String,
    ) -> Result<(String, Deleted), ApiError> {
        let service = self.clone();
        blocking(move || {
            let task = service
                .store
                .transaction(|t| {
                    let row = match scope {
                        DeleteScope::Conversation(task) => owned(t, &task, &id)?,
                        DeleteScope::Settings => {
                            t.preview(&id)?.ok_or(TaskStoreError::PreviewNotFound)?
                        }
                    };
                    t.delete_preview(&id)?;
                    Ok(row.task_id)
                })
                .map_err(preview_error)?;

            let files_removed = service.cleanup(std::slice::from_ref(&id));
            Ok((
                task,
                Deleted {
                    preview_id: id,
                    files_removed,
                },
            ))
        })
        .await
    }

    // The transaction removes membership first. Leftover files cannot be served.
    pub(super) fn remove_rows(
        t: &mut TaskStoreTables<'_>,
        task: &str,
    ) -> Result<Vec<String>, TaskStoreError> {
        let mut ids = Vec::new();
        for row in t.previews(task)? {
            t.delete_preview(&row.preview_id)?;
            ids.push(row.preview_id);
        }
        Ok(ids)
    }

    pub(super) fn cleanup(&self, ids: &[String]) -> bool {
        let mut removed = true;
        for id in ids {
            if let Err(error) = remove_files(&self.root, id) {
                tracing::warn!(
                    %id, %error,
                    "Preview no longer served, but files could not be removed"
                );
                removed = false;
            }
        }
        removed
    }
}

// Registration order determines both group order and order within a group.
fn groups(t: &mut TaskStoreTables<'_>, origin: Option<&str>) -> Result<Vec<Group>, TaskStoreError> {
    let mut groups = Vec::new();
    let mut positions = HashMap::new();
    for row in t.all_previews()? {
        let index = match positions.get(&row.task_id) {
            Some(&index) => index,
            None => {
                let index = groups.len();
                groups.push(Group::for_task(t, &row.task_id)?);
                positions.insert(row.task_id.clone(), index);
                index
            }
        };
        groups[index].items.push(Item::new(row, origin));
    }
    Ok(groups)
}

impl Group {
    fn for_task(t: &mut TaskStoreTables<'_>, task_id: &str) -> Result<Self, TaskStoreError> {
        let task = t
            .find_task(task_id)?
            .ok_or(TaskStoreError::UnexpectedPayload)?;
        let (kind, id) = match t.bot_for_task(task_id)? {
            Some(bot) => (Owner::Bot, bot.bot_id),
            None => (Owner::Task, task.task_id),
        };
        Ok(Self {
            kind,
            id,
            name: task.display_name,
            items: Vec::new(),
        })
    }
}

impl Item {
    fn new(row: Preview, origin: Option<&str>) -> Self {
        Self {
            url: origin.map(|base| format!("{base}/{}/", row.preview_id)),
            unavailable: origin.is_none().then_some(
                "Web preview address unavailable. Check the local web preview server and Remote Access.",
            ),
            preview_id: row.preview_id,
            title: row.title,
            description: row.description,
        }
    }
}

fn update(
    store: &TaskStore,
    task: &str,
    id: &str,
    title: Option<String>,
    description: Option<String>,
) -> Result<Preview, ApiError> {
    store
        .transaction(|tables| {
            let mut row = owned(tables, task, id)?;
            if let Some(title) = title {
                row.title = title;
            }
            if let Some(description) = description {
                row.description = description;
            }

            tables.update_preview(&row)?;
            Ok(row)
        })
        .map_err(preview_error)
}

fn owned(t: &mut TaskStoreTables<'_>, task: &str, id: &str) -> Result<Preview, TaskStoreError> {
    t.preview(id)?
        .filter(|row| row.task_id == task)
        .ok_or(TaskStoreError::PreviewNotFound)
}

pub(super) fn ensure_root(root: &Path) -> io::Result<()> {
    if !root.is_absolute() {
        return Err(io::Error::other("Preview directory is not configured"));
    }
    fs::create_dir_all(root)?;
    if !root.symlink_metadata()?.is_dir() {
        return Err(io::Error::other("Invalid preview directory"));
    }
    Ok(())
}

fn remove_files(root: &Path, id: &str) -> io::Result<()> {
    if !valid_id(id) {
        return Err(io::Error::other("Invalid preview ID"));
    }
    ensure_root(root)?;
    let path = root.join(id);
    match fs::remove_dir_all(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id)
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(f).await.map_err(internal)?
}

fn preview_error(error: TaskStoreError) -> ApiError {
    match error {
        TaskStoreError::PreviewNotFound => ApiError::NotFound {
            code: "preview_not_found",
            message: "Preview not found for this conversation.".into(),
        },
        _ => internal(error),
    }
}

fn internal(error: impl ToString) -> ApiError {
    ApiError::Internal(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        agent::codex::CodexThreadClient,
        app::tasks::test_support::task_state_with_codex_client,
        fs::RootedFs,
        task_store::{ManagedTask, RunBy, TaskProvider},
    };
    use std::os::unix::fs::symlink;

    #[tokio::test]
    async fn preview_mcp_uses_the_conversation_and_reuses_files_on_update() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let store = &state.task_store;
        store
            .transaction(|t| {
                for owner in ["bot", "task"] {
                    t.insert_managed_task(&ManagedTask::new(
                        owner,
                        RunBy::Codex,
                        None,
                        None,
                        None,
                    ))?;
                }
                t.insert_bot("public-bot", "bot")
            })
            .unwrap();

        let runtime = &state.task_runtime;
        assert!(
            runtime
                .execute_mcp_tool("unknown", "list_previews", json!({}))
                .await
                .is_err()
        );
        assert!(
            runtime
                .execute_http_mcp_tool(
                    Some(TaskProvider::Claude),
                    "task",
                    "list_previews",
                    json!({})
                )
                .await
                .is_err()
        );

        for (owner, other) in [("bot", "task"), ("task", "bot")] {
            let create = runtime
                .execute_mcp_tool(
                    owner,
                    "create_preview",
                    json!({ "title": " A ", "description": "old" }),
                )
                .await
                .unwrap();
            let created: Value = serde_json::from_str(&create).unwrap();
            let id = &created["previewId"];
            assert!(valid_id(id.as_str().unwrap()));
            assert_eq!(created["title"], "A");

            let path = Path::new(created["directoryPath"].as_str().unwrap());
            assert!(path.is_absolute());
            assert_eq!(fs::read_dir(path).unwrap().count(), 0);
            fs::write(path.join("index.html"), "hello").unwrap();

            assert_eq!(
                runtime
                    .execute_mcp_tool(other, "list_previews", json!({}))
                    .await
                    .unwrap(),
                "[]"
            );
            assert!(
                runtime
                    .execute_mcp_tool(
                        other,
                        "update_preview",
                        json!({ "previewId": id, "title": "B" })
                    )
                    .await
                    .is_err()
            );
            assert!(
                runtime
                    .execute_mcp_tool(other, "delete_preview", json!({ "previewId": id }))
                    .await
                    .is_err()
            );

            let update = runtime
                .execute_mcp_tool(
                    owner,
                    "update_preview",
                    json!({ "previewId": id, "description": "" }),
                )
                .await
                .unwrap();
            let updated: Value = serde_json::from_str(&update).unwrap();
            assert_eq!(updated["directoryPath"], created["directoryPath"]);
            assert_eq!(updated["description"], "");
            assert_eq!(updated["title"], "A");
            assert_eq!(
                fs::read_to_string(path.join("index.html")).unwrap(),
                "hello"
            );

            let listing = runtime
                .execute_mcp_tool(owner, "list_previews", json!({}))
                .await
                .unwrap();
            let items: Value = serde_json::from_str(&listing).unwrap();
            assert_eq!(items[0], updated);

            let web = json!(
                runtime
                    .previews
                    .list(owner, Some("localhost"))
                    .await
                    .unwrap()
            );
            assert!(web[0].get("directoryPath").is_none());

            let unrelated = root.path().join("keep");
            fs::write(&unrelated, "unchanged").unwrap();
            symlink(&unrelated, path.join("link")).unwrap();

            let result = runtime
                .execute_mcp_tool(owner, "delete_preview", json!({ "previewId": id }))
                .await
                .unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&result).unwrap()["filesRemoved"],
                true
            );
            assert!(!path.exists());
            assert_eq!(fs::read_to_string(&unrelated).unwrap(), "unchanged");
            assert!(
                runtime
                    .execute_mcp_tool(owner, "delete_preview", json!({ "previewId": id }))
                    .await
                    .is_err()
            );
        }
    }

    #[tokio::test]
    async fn preview_files_and_metadata_survive_restart_and_cleanup_failure_stops_serving() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("previews");
        let db = temp.path().join("caffold.redb");
        let task = "owner";
        let store = TaskStore::redb(&db).unwrap();
        let service = Previews::new(root.clone(), store.clone());
        store
            .transaction(|t| {
                t.insert_managed_task(&ManagedTask::new(task, RunBy::Codex, None, None, None))
            })
            .unwrap();

        let first = service
            .create(task.into(), "one".into(), String::new())
            .unwrap();
        let second = service
            .create(task.into(), "two".into(), String::new())
            .unwrap();
        let index = root.join(&first.preview_id).join("index.html");
        fs::write(&index, "first").unwrap();
        drop(service);
        drop(store);

        let store = TaskStore::redb(&db).unwrap();
        let service = Previews::new(root.clone(), store.clone());
        let catalog = service.catalog("localhost").await.unwrap();
        assert_eq!(catalog.groups.len(), 1);
        assert_eq!(catalog.groups[0].id, task);
        assert_eq!(catalog.groups[0].items.len(), 2);
        assert_eq!(service.count(task).await.unwrap(), 2);
        let rows = service.list(task, None).await.unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().any(|item| item.preview_id == first.preview_id));

        let renamed = service
            .execute(
                task,
                PreviewCall::UpdatePreview {
                    preview_id: first.preview_id.clone(),
                    title: Some("changed".into()),
                    description: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(renamed["title"], "changed");
        assert_eq!(fs::read_to_string(&index).unwrap(), "first");

        let saved = temp.path().join("saved");
        fs::rename(&root, &saved).unwrap();
        fs::write(&root, "busy").unwrap();

        let (owner, deletion) = service
            .delete(DeleteScope::Settings, first.preview_id.clone())
            .await
            .unwrap();
        assert_eq!(owner, task);
        assert!(!deletion.files_removed);
        assert_eq!(service.count(task).await.unwrap(), 1);

        fs::remove_file(&root).unwrap();
        fs::rename(saved, &root).unwrap();

        assert!(index.is_file());
        assert!(
            store
                .read(|t| t.preview(&first.preview_id))
                .unwrap()
                .is_none()
        );
        assert!(
            service
                .delete(DeleteScope::Settings, first.preview_id.clone())
                .await
                .is_err()
        );
        assert_eq!(
            store.read(|t| t.previews(task)).unwrap(),
            vec![second.clone()]
        );
        assert!(root.join(second.preview_id).is_dir());
    }

    #[test]
    fn unregistered_preview_creation_does_not_leave_files() {
        let temp = tempfile::tempdir().unwrap();
        let db = TaskStore::memory().unwrap();
        let service = Previews::new(temp.path().join("previews"), db);
        assert!(
            service
                .create("absent".into(), "a".into(), String::new())
                .is_err()
        );
        assert_eq!(fs::read_dir(&service.root).unwrap().count(), 0);
    }

    #[test]
    fn preview_cleanup_does_not_follow_a_replaced_root() {
        let temp = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4().to_string();
        let outside = temp.path().join("outside");
        fs::create_dir_all(outside.join(&id)).unwrap();
        let root = temp.path().join("previews");
        symlink(&outside, &root).unwrap();
        assert!(remove_files(&root, &id).is_err());
        assert!(outside.join(id).is_dir());
    }
}
