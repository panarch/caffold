//! A bot owns a conversation and a private working directory. Its delegated
//! Tasks are independent and never share its membership or deletion path.
use std::{
    collections::HashSet,
    io::ErrorKind,
    path::{Path, PathBuf},
};

mod list;
mod live;
pub(super) use list::{ActiveBot, snapshot};
pub(super) use live::{BotListEvent, bot_list};

use uuid::Uuid;

use super::lifecycle::TaskLifecycle;
use crate::{
    app::error::ApiError,
    task_store::{ManagedTask, TaskStore, TaskStoreError, TaskStoreTables},
};

impl TaskLifecycle {
    pub(super) fn new_bot_directory(&self, id: &str) -> Result<PathBuf, ApiError> {
        match std::fs::create_dir(&self.bot_root) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(internal(e)),
        }
        let root = self.checked_bot_root()?;
        self.fs.logical_path_for_absolute(&root)?;
        let path = root.join(id);
        std::fs::create_dir(&path).map_err(internal)?;
        Ok(path)
    }

    pub(super) fn bot_directory(
        &self,
        bot_id: &str,
        task: &ManagedTask,
    ) -> Result<PathBuf, ApiError> {
        let root = self.checked_bot_root()?;
        let stored = task
            .run_by
            .cwd()
            .or(task.codex_cwd.as_deref())
            .ok_or_else(unavailable)?;
        let path = Path::new(stored);
        let id = Uuid::parse_str(bot_id).map_err(|_| unavailable())?;
        if id.get_version_num() != 7
            || id.to_string() != bot_id
            || root.join(id.to_string()).as_os_str() != path.as_os_str()
            || task.placement.is_some()
            || task.archived_at_ms.is_some()
        {
            return Err(unavailable());
        }
        match path.symlink_metadata() {
            Ok(metadata) if metadata.is_dir() => {}
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            _ => return Err(unavailable()),
        }
        Ok(path.to_path_buf())
    }

    fn checked_bot_root(&self) -> Result<PathBuf, ApiError> {
        if !self.bot_root.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            return Err(unavailable());
        }
        self.bot_root.canonicalize().map_err(|_| unavailable())
    }
}

/// Both startup and the navigator read the same ordered, active conversations.
/// A missing directory on disk is recoverable and is checked at use time.
pub(super) fn registered(
    tables: &mut TaskStoreTables<'_>,
) -> Result<Vec<(String, ManagedTask)>, TaskStoreError> {
    tables
        .managed_bots()?
        .into_iter()
        .map(|bot| {
            let row = tables
                .managed_task(&bot.task_id)?
                .ok_or(TaskStoreError::InvalidRow("managed_bots.task_id"))?;
            if row.placement.is_some() || row.archived_at_ms.is_some() {
                return Err(TaskStoreError::InvalidRow("bot placement"));
            }
            if row
                .run_by
                .cwd()
                .or(row.codex_cwd.as_deref())
                .is_none_or(str::is_empty)
            {
                return Err(TaskStoreError::InvalidRow("bot cwd"));
            }
            Ok((bot.bot_id, row))
        })
        .collect()
}

pub(super) async fn task_id(store: &TaskStore, bot_id: &str) -> Result<String, ApiError> {
    let store = store.clone();
    let bot_id = bot_id.to_owned();
    tokio::task::spawn_blocking(move || store.read(|t| t.managed_bot(&bot_id)))
        .await
        .map_err(internal)?
        .map_err(internal)?
        .map(|bot| bot.task_id)
        .ok_or_else(|| ApiError::NotFound {
            code: "bot_not_found",
            message: "Bot not found.".into(),
        })
}

pub(super) async fn bot_id(store: &TaskStore, task_id: &str) -> Result<Option<String>, ApiError> {
    let store = store.clone();
    let task_id = task_id.to_owned();
    let bot = tokio::task::spawn_blocking(move || store.read(|t| t.bot_for_task(&task_id)))
        .await
        .map_err(internal)?
        .map_err(internal)?;
    Ok(bot.map(|b| b.bot_id))
}

pub(super) fn regular_tasks(
    tables: &mut TaskStoreTables<'_>,
) -> Result<Vec<ManagedTask>, TaskStoreError> {
    let bots = tables
        .managed_bots()?
        .into_iter()
        .map(|b| b.task_id)
        .collect::<HashSet<_>>();
    let mut tasks = tables.active_managed_tasks()?;
    tasks.retain(|t| !bots.contains(&t.task_id));
    Ok(tasks)
}

pub(super) async fn is_bot(store: &TaskStore, id: &str) -> Result<bool, ApiError> {
    Ok(bot_id(store, id).await?.is_some())
}

pub(super) async fn require_regular(store: &TaskStore, id: &str) -> Result<(), ApiError> {
    if is_bot(store, id).await? {
        return Err(ApiError::BadRequest {
            code: "not_regular_task",
            message: "This action requires a project Task.".into(),
        });
    }
    Ok(())
}

pub(super) async fn fixed_cwd(
    store: &TaskStore,
    lifecycle: Option<&TaskLifecycle>,
    task: &ManagedTask,
) -> Result<Option<String>, ApiError> {
    let Some(id) = bot_id(store, &task.task_id).await? else {
        return Ok(None);
    };
    let path = lifecycle
        .ok_or_else(unavailable)?
        .bot_directory(&id, task)?;
    if !path.is_dir() {
        return Err(unavailable());
    }
    Ok(Some(path.to_string_lossy().into_owned()))
}

pub(super) fn unavailable() -> ApiError {
    ApiError::Conflict {
        code: "bot_directory_unavailable",
        message: "The bot's managed directory is unavailable.".into(),
    }
}

fn internal(error: impl std::fmt::Display) -> ApiError {
    ApiError::Internal(error.to_string())
}
