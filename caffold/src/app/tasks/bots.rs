//! A bot owns its conversation. Its workspace owns the board and working directory. Its delegated
//! Tasks are independent and never share its membership or deletion path.
use std::{
    collections::HashSet,
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
};

mod list;
mod live;
pub(super) use list::{WorkspaceRow, snapshot};
pub(super) use live::{BotListEvent, bot_list};

use uuid::Uuid;

use super::{lifecycle::TaskLifecycle, live::TaskListEvents};
use crate::{
    app::error::ApiError,
    task_store::{ManagedBot, ManagedTask, TaskStore, TaskStoreError, TaskStoreTables},
};

impl TaskLifecycle {
    pub(super) fn new_workspace_directory(&self, id: &str) -> Result<PathBuf, ApiError> {
        match fs::create_dir(&self.workspace_root) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(internal(e)),
        }

        let root = self.checked_workspace_root()?;
        self.fs.logical_path_for_absolute(&root)?;
        check_id(id)?;

        let path = root.join(id);
        fs::create_dir(&path).map_err(internal)?;
        Ok(path)
    }

    pub(super) fn workspace_directory(&self, id: &str) -> Result<PathBuf, ApiError> {
        check_id(id)?;
        let root = self.checked_workspace_root()?;
        self.fs.logical_path_for_absolute(&root)?;
        let path = root.join(id);

        match path.symlink_metadata() {
            Ok(m) if m.is_dir() => Ok(path),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(path),
            _ => Err(unavailable()),
        }
    }

    fn checked_workspace_root(&self) -> Result<PathBuf, ApiError> {
        if !self
            .workspace_root
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir())
        {
            return Err(unavailable());
        }

        self.workspace_root
            .canonicalize()
            .map_err(|_| unavailable())
    }
}

/// Both startup and the navigator read the same ordered, active conversations.
/// A missing directory on disk is recoverable and is checked at use time.
pub(super) fn registered(
    tables: &mut TaskStoreTables<'_>,
) -> Result<Vec<(ManagedBot, ManagedTask)>, TaskStoreError> {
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

            Ok((bot, row))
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
    let store = store.clone();
    let id = task.task_id.clone();
    let bot = tokio::task::spawn_blocking(move || store.read(|t| t.bot_for_task(&id)))
        .await
        .map_err(internal)?
        .map_err(internal)?;

    let Some(bot) = bot else { return Ok(None) };
    if task.placement.is_some() || task.archived_at_ms.is_some() {
        return Err(unavailable());
    }

    let path = lifecycle
        .ok_or_else(unavailable)?
        .workspace_directory(&bot.workspace_id)?;
    if !path.is_dir() {
        return Err(unavailable());
    }

    Ok(Some(path.to_string_lossy().into_owned()))
}

// Rename only after the transaction has checked membership. If we stop between
// the rename and cleanup, the committed workspace row tells us which way to go.
pub(super) fn stage_workspace_removal(path: &Path) -> io::Result<bool> {
    match path.symlink_metadata() {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(false),
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => return Err(io::Error::other("Invalid workspace directory")),
        Err(err) => return Err(err),
    }

    rename_without_replacing(path, &path.with_extension("deleting"))?;
    Ok(true)
}

pub(super) fn rename_without_replacing(from: &Path, to: &Path) -> io::Result<()> {
    match to.symlink_metadata() {
        Err(err) if err.kind() == ErrorKind::NotFound => fs::rename(from, to),
        Err(err) => Err(err),
        Ok(_) => Err(ErrorKind::AlreadyExists.into()),
    }
}

pub(super) fn finish_workspace_removal(
    store: &TaskStore,
    id: &str,
    path: &Path,
) -> anyhow::Result<()> {
    let staged = path.with_extension("deleting");
    if store.read(|t| t.workspace(id))?.is_some() {
        rename_without_replacing(&staged, path)?;
    } else {
        fs::remove_dir_all(staged)?;
    }

    Ok(())
}

pub(super) fn recover_workspace_removals(store: &TaskStore, root: &Path) -> anyhow::Result<()> {
    match root.symlink_metadata() {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        meta => anyhow::ensure!(meta?.is_dir(), "Invalid workspaces directory"),
    }

    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        if let Some(id) = name
            .to_str()
            .and_then(|name| name.strip_suffix(".deleting"))
            && check_id(id).is_ok()
            && entry.file_type()?.is_dir()
        {
            finish_workspace_removal(store, id, &root.join(id))?;
        }
    }

    Ok(())
}

/// After DB publication, move each directory intact and leave its old path
/// empty for clients that start there when resuming the existing conversation.
/// Never use a user- or provider-supplied cwd as a filesystem operand.
pub(super) fn move_legacy_directories(store: &TaskStore, data: &Path) -> anyhow::Result<()> {
    let legacy = data.join("bots");
    if !directory_exists(&legacy)? {
        return Ok(());
    }

    let legacy = legacy.canonicalize()?;
    let root = data.join("workspaces");

    for (bot, task) in store.read(registered)? {
        let from = legacy.join(&bot.bot_id);
        if task
            .run_by
            .cwd()
            .or(task.codex_cwd.as_deref())
            .map(Path::new)
            != Some(from.as_path())
        {
            continue;
        }

        anyhow::ensure!(
            check_id(&bot.bot_id).is_ok() && check_id(&bot.workspace_id).is_ok(),
            "Invalid workspace mapping for {}",
            bot.bot_id
        );

        let source_exists = directory_exists(&from)?;
        if !directory_exists(&root)? {
            if !source_exists {
                continue;
            }
            fs::create_dir(&root)?;
        }

        let to = root.join(&bot.workspace_id);
        match (source_exists, directory_exists(&to)?) {
            (true, false) => fs::rename(&from, &to)?,
            (false, true) => {} // Restart after rename, before create_dir.
            (true, true) => {
                anyhow::ensure!(
                    fs::read_dir(&from)?.next().is_none(),
                    "Cannot move {} to {}. Check both folders and retry.",
                    from.display(),
                    to.display()
                );
                continue;
            }
            (false, false) => continue,
        }

        fs::create_dir(&from)?;
    }

    Ok(())
}

pub(super) fn check_id(id: &str) -> Result<(), ApiError> {
    let uuid = Uuid::parse_str(id).map_err(|_| unavailable())?;
    if uuid.get_version_num() != 7 || uuid.to_string() != id {
        return Err(unavailable());
    }

    Ok(())
}

pub(super) fn directory_exists(path: &Path) -> anyhow::Result<bool> {
    match path.symlink_metadata() {
        Ok(meta) if meta.is_dir() => Ok(true),
        Ok(_) => anyhow::bail!("Invalid directory: {}", path.display()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

pub(super) fn name(input: &str) -> Result<String, ApiError> {
    if input.trim().is_empty() {
        return Err(ApiError::BadRequest {
            code: "workspace_name_required",
            message: "Enter a workspace name.".into(),
        });
    }

    Ok(input.to_owned())
}

pub(super) async fn rename(
    store: TaskStore,
    events: TaskListEvents,
    id: String,
    input: &str,
) -> Result<(), ApiError> {
    let name = name(input)?;

    tokio::task::spawn_blocking(move || store.transaction(|t| t.rename_workspace(&id, &name)))
        .await
        .map_err(internal)?
        .map_err(workspace_error)?;

    events.refresh_bots();
    Ok(())
}

pub(super) fn workspace_error(error: TaskStoreError) -> ApiError {
    match error {
        TaskStoreError::BoardInput(message) => ApiError::Conflict {
            code: "workspace_conflict",
            message,
        },
        e => internal(e),
    }
}

pub(super) fn unavailable() -> ApiError {
    ApiError::Conflict {
        code: "bot_directory_unavailable",
        message: "The workspace directory is unavailable.".into(),
    }
}

fn internal(error: impl std::fmt::Display) -> ApiError {
    ApiError::Internal(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::RunBy;

    #[test]
    fn interrupted_workspace_deletion_follows_the_committed_database() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("workspaces");
        let db = tmp.path().join("test.redb");
        let store = TaskStore::redb(&db).unwrap();
        let kept = Uuid::now_v7().to_string();
        let deleted = Uuid::now_v7().to_string();

        for id in [&kept, &deleted] {
            let path = root.join(id);
            fs::create_dir_all(path.join(".caffold")).unwrap();
            fs::write(path.join(".caffold/plan"), id).unwrap();
            store
                .transaction(|t| t.insert_workspace(id, "Shared"))
                .unwrap();
            assert!(stage_workspace_removal(&path).unwrap());
        }

        store.transaction(|t| t.delete_workspace(&deleted)).unwrap();
        drop(store);

        let store = TaskStore::redb(&db).unwrap();
        let unrelated = root.join("unrelated.deleting");
        fs::create_dir(&unrelated).unwrap();

        for _ in 0..2 {
            recover_workspace_removals(&store, &root).unwrap();
        }

        assert_eq!(
            fs::read_to_string(root.join(&kept).join(".caffold/plan")).unwrap(),
            kept
        );
        assert!(!root.join(&deleted).exists());
        assert!(!root.join(&deleted).with_extension("deleting").exists());
        assert!(unrelated.exists());

        let original = root.join(&kept);
        let conflict = original.with_extension("deleting");
        fs::create_dir(&conflict).unwrap();

        assert!(stage_workspace_removal(&original).is_err());
        assert!(recover_workspace_removals(&store, &root).is_err());
        assert_eq!(
            fs::read_to_string(original.join(".caffold/plan")).unwrap(),
            kept
        );
        assert!(conflict.is_dir());
    }

    #[test]
    fn startup_never_creates_a_legacy_directory_for_a_new_bot() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().canonicalize().unwrap();
        let store = TaskStore::memory().unwrap();
        let workspace = Uuid::now_v7().to_string();
        let shared = data.join("workspaces").join(&workspace);
        fs::create_dir_all(&shared).unwrap();

        let fresh = Uuid::now_v7().to_string();
        let mut task = ManagedTask::new("new", RunBy::Codex, None, None, None);
        task.codex_cwd = Some(shared.display().to_string());
        store
            .transaction(|t| {
                t.insert_workspace(&workspace, "Shared")?;
                t.insert_managed_task(&task)?;
                t.register_bot(&fresh, "new", &workspace)
            })
            .unwrap();

        move_legacy_directories(&store, &data).unwrap();
        let legacy = data.join("bots");
        assert!(!legacy.exists());

        // The same workspace can also contain a migrated Bot awaiting its first session.
        let original = Uuid::now_v7().to_string();
        let old = legacy.join(&original);
        fs::create_dir_all(&old).unwrap();

        let mut migrated = ManagedTask::new("old", RunBy::Codex, None, None, None);
        migrated.codex_cwd = Some(old.display().to_string());
        store
            .transaction(|t| {
                t.insert_managed_task(&migrated)?;
                t.register_bot(&original, "old", &workspace)
            })
            .unwrap();

        move_legacy_directories(&store, &data).unwrap();
        assert!(fs::read_dir(old).unwrap().next().is_none());
        assert!(!legacy.join(fresh).exists());
    }

    #[test]
    fn offline_restart_finishes_folder_moves_without_touching_the_session_locator() {
        let files = [
            "files/plan.md",
            ".caffold/uploads/same.txt",
            ".caffold/plans/current/PLAN.md",
            ".claude/settings.json",
        ];

        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().canonicalize().unwrap();
        let db = data.join("test.redb");
        let store = TaskStore::redb(&db).unwrap();

        let mut pairs = vec![];
        for name in ["one", "two"] {
            let bot = Uuid::now_v7().to_string();
            let workspace = Uuid::now_v7().to_string();
            let old = data.join("bots").join(&bot);
            let new = data.join("workspaces").join(&workspace);

            for file in files {
                fs::create_dir_all(old.join(file).parent().unwrap()).unwrap();
                fs::write(old.join(file), name).unwrap();
            }

            let mut task = ManagedTask::new(name, RunBy::Codex, None, None, None);
            task.codex_cwd = Some(old.display().to_string());
            store
                .transaction(|t| {
                    t.insert_managed_task(&task)?;
                    t.insert_workspace(&workspace, "Same")?;
                    t.register_bot(&bot, name, &workspace)
                })
                .unwrap();
            pairs.push((name, old, new));
        }

        fs::create_dir(data.join("workspaces")).unwrap();
        // The first rename reached disk before the old path could be recreated.
        fs::rename(&pairs[0].1, &pairs[0].2).unwrap();
        fs::create_dir(&pairs[1].2).unwrap();

        assert!(move_legacy_directories(&store, &data).is_err());
        assert!(pairs[1].1.is_dir());
        fs::remove_dir(&pairs[1].2).unwrap();
        drop(store);

        let store = TaskStore::redb(&db).unwrap();
        for _ in 0..2 {
            move_legacy_directories(&store, &data).unwrap();
        }

        for (name, old, new) in pairs {
            assert!(fs::read_dir(&old).unwrap().next().is_none());
            assert_eq!(
                store.get(name).unwrap().unwrap().codex_cwd.as_deref(),
                old.to_str()
            );

            for file in files {
                assert_eq!(fs::read_to_string(new.join(file)).unwrap(), name);
            }
        }
    }

    #[test]
    fn changing_membership_before_first_open_does_not_move_the_files_again() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().canonicalize().unwrap();
        let store = TaskStore::redb(data.join("db")).unwrap();
        let bot = Uuid::now_v7().to_string();
        let first = Uuid::now_v7().to_string();
        let next = Uuid::now_v7().to_string();

        let old = data.join("bots").join(&bot);
        let first_path = data.join("workspaces").join(&first);
        let next_path = data.join("workspaces").join(&next);
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("plan"), "first").unwrap();

        let mut task = ManagedTask::new("pm", RunBy::Codex, None, None, None);
        task.codex_cwd = Some(old.display().to_string());
        store
            .transaction(|t| {
                t.insert_managed_task(&task)?;
                t.insert_workspace(&first, "Original")?;
                t.register_bot(&bot, "pm", &first)
            })
            .unwrap();

        move_legacy_directories(&store, &data).unwrap();

        fs::create_dir(&next_path).unwrap();
        fs::write(next_path.join("plan"), "next").unwrap();
        store
            .transaction(|t| {
                t.insert_workspace(&next, "Next")?;
                t.change_workspace(&bot, &next)
            })
            .unwrap();

        move_legacy_directories(&store, &data).unwrap();

        assert_eq!(
            fs::read_to_string(first_path.join("plan")).unwrap(),
            "first"
        );
        assert_eq!(fs::read_to_string(next_path.join("plan")).unwrap(), "next");
        assert!(fs::read_dir(&old).unwrap().next().is_none());
        assert_eq!(store.get("pm").unwrap().unwrap().codex_cwd, task.codex_cwd);
    }

    #[test]
    fn a_missing_source_needs_a_real_destination_to_restore_the_empty_path() {
        use std::os::unix::fs::symlink;

        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().canonicalize().unwrap();
        let store = TaskStore::memory().unwrap();
        let bot = Uuid::now_v7().to_string();
        let workspace = Uuid::now_v7().to_string();
        let old = data.join("bots").join(&bot);
        let new = data.join("workspaces").join(&workspace);

        let mut task = ManagedTask::new("pm", RunBy::Codex, None, None, None);
        task.codex_cwd = Some(old.display().to_string());
        store
            .transaction(|t| {
                t.insert_managed_task(&task)?;
                t.insert_workspace(&workspace, "Shared")?;
                t.register_bot(&bot, "pm", &workspace)
            })
            .unwrap();

        fs::create_dir(data.join("bots")).unwrap();
        move_legacy_directories(&store, &data).unwrap();
        assert!(!old.exists() && !new.exists());

        fs::create_dir(data.join("workspaces")).unwrap();
        move_legacy_directories(&store, &data).unwrap();
        assert!(!old.exists() && !new.exists());

        symlink(data.join("bots"), &new).unwrap();
        assert!(move_legacy_directories(&store, &data).is_err());
        assert!(!old.exists());
        assert!(new.is_symlink());
    }
}
