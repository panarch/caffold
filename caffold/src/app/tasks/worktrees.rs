use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use thiserror::Error;
use uuid::Uuid;

mod force_archive;

use crate::app::error::{ApiError, ErrorBody};

use crate::{
    fs::{FsError, RootedFs},
    git::{
        WorktreeCheckout, WorktreeError, WorktreeIsolationMode, attached_worktree_is_dirty,
        delete_local_branch_if_matches, delete_transfer_snapshot, execute_worktree_transfer,
        inspect_attached_worktree, prepare_worktree_transfer, recover_worktree_transfer,
        remove_attached_worktree, remove_worktree_admin_entries, restore_attached_worktree,
        worktree_admin_entries,
    },
    task_store::{
        CheckoutAnchor, ManagedWorktree, ManagedWorktreeState, TaskStore, TaskStoreError,
    },
};

#[derive(Debug, Error)]
pub(in crate::app::tasks) enum ManagedWorktreeError {
    #[error("{}", .0.message)]
    Unavailable(Box<ErrorBody>),
    #[error(transparent)]
    Store(#[from] TaskStoreError),
    #[error(transparent)]
    Git(#[from] WorktreeError),
    #[error(transparent)]
    Fs(#[from] FsError),
    #[error("managed worktree root is unavailable: {0}")]
    RootUnavailable(String),
    #[error("managed worktree record has an invalid identifier: {0}")]
    InvalidId(String),
    #[error("managed worktree record does not own its configured path: {0}")]
    UnownedPath(String),
    #[error("The archived worktree path is occupied.")]
    ArchivedPathOccupied,
    #[error("managed worktree worker failed: {0}")]
    Worker(String),
    #[error("system clock is before the Unix epoch")]
    Clock,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::app::tasks) enum ArchiveOutcome {
    NotManaged,
    AlreadyArchived,
    Archived(ManagedWorktree),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::app::tasks) enum RestoreOutcome {
    NotManaged,
    AlreadyReady(ManagedWorktree),
    Restored(ManagedWorktree),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::app::tasks) enum IsolateOutcome {
    AlreadyReady {
        worktree: ManagedWorktree,
        checkout: WorktreeCheckout,
    },
    Isolated {
        worktree: ManagedWorktree,
        checkout: WorktreeCheckout,
        source_warning: Option<String>,
    },
}

impl IsolateOutcome {
    pub(in crate::app::tasks) fn worktree(&self) -> &ManagedWorktree {
        match self {
            Self::AlreadyReady { worktree, .. } | Self::Isolated { worktree, .. } => worktree,
        }
    }
}

#[derive(Clone)]
pub(in crate::app::tasks) struct ManagedWorktrees {
    root: Arc<PathBuf>,
    store: TaskStore,
}

impl ManagedWorktrees {
    pub(in crate::app::tasks) fn root(&self) -> &Path {
        &self.root
    }

    pub(in crate::app::tasks) fn new(
        fs: Arc<RootedFs>,
        store: TaskStore,
        root: PathBuf,
    ) -> Result<Self, ManagedWorktreeError> {
        let prospective_root = resolve_prospective_path(&root)?;
        if !prospective_root.starts_with(fs.root()) {
            return Err(ManagedWorktreeError::Fs(FsError::PathEscapesRoot));
        }
        std::fs::create_dir_all(&root).map_err(|error| {
            ManagedWorktreeError::RootUnavailable(format!("{}: {error}", root.display()))
        })?;
        let root = root.canonicalize().map_err(|error| {
            ManagedWorktreeError::RootUnavailable(format!("{}: {error}", root.display()))
        })?;
        fs.logical_path_for_absolute(&root)?;

        let worktrees = Self {
            root: Arc::new(root),
            store,
        };
        worktrees.recover_interrupted()?;
        Ok(worktrees)
    }

    pub(in crate::app::tasks) async fn isolate_current(
        &self,
        source: PathBuf,
        task_id: String,
        task_name: String,
        requested_branch: Option<String>,
        base_ref: Option<String>,
        include_changes: bool,
    ) -> Result<IsolateOutcome, ManagedWorktreeError> {
        let worktrees = self.clone();
        tokio::task::spawn_blocking(move || {
            worktrees.isolate_current_blocking(
                &source,
                &task_id,
                &task_name,
                requested_branch.as_deref(),
                base_ref.as_deref(),
                include_changes,
            )
        })
        .await
        .map_err(|error| ManagedWorktreeError::Worker(error.to_string()))?
    }

    pub(in crate::app::tasks) async fn archive_for_thread(
        &self,
        task_id: String,
    ) -> Result<ArchiveOutcome, ManagedWorktreeError> {
        let worktrees = self.clone();
        tokio::task::spawn_blocking(move || worktrees.archive_blocking(&task_id))
            .await
            .map_err(|error| ManagedWorktreeError::Worker(error.to_string()))?
    }

    pub(in crate::app::tasks) async fn preflight_archive_for_thread(
        &self,
        task_id: String,
    ) -> Result<(), ManagedWorktreeError> {
        let worktrees = self.clone();
        tokio::task::spawn_blocking(move || worktrees.preflight_archive_blocking(&task_id))
            .await
            .map_err(|error| ManagedWorktreeError::Worker(error.to_string()))?
    }

    /// Called only under the archived Task's mutation reservation. A ready
    /// checkout predates this request and must never be removed on rollback.
    pub(in crate::app::tasks) async fn preflight_restore(
        &self,
        task_id: String,
    ) -> Result<Option<ManagedWorktree>, ManagedWorktreeError> {
        let worktrees = self.clone();
        tokio::task::spawn_blocking(move || {
            let Some(record) = worktrees.store.worktree_for_task(&task_id)? else {
                return Ok(None);
            };
            if record.state != ManagedWorktreeState::Ready {
                require_state(&record, ManagedWorktreeState::Archived)?;
                return Ok(None);
            }

            let path = worktrees.owned_path(&record)?;
            let unavailable = |error: WorktreeError| {
                ManagedWorktreeError::Unavailable(Box::new(unavailable_diagnostic(
                    &record,
                    "managed_worktree_unavailable",
                    error.to_string(),
                    vec![],
                )))
            };
            let checkout = inspect_ready_worktree(&record).map_err(unavailable)?;
            if checkout.path != path || checkout.common_dir != Path::new(&record.repository_git_dir)
            {
                return Err(ManagedWorktreeError::UnownedPath(record.worktree_path));
            }
            let entries =
                worktree_admin_entries(&path, &checkout.common_dir).map_err(unavailable)?;
            if entries.as_slice() != [checkout.git_dir] {
                return Err(ManagedWorktreeError::UnownedPath(record.worktree_path));
            }
            Ok(Some(record))
        })
        .await
        .map_err(|error| ManagedWorktreeError::Worker(error.to_string()))?
    }

    pub(in crate::app::tasks) async fn restore_for_thread(
        &self,
        task_id: String,
    ) -> Result<RestoreOutcome, ManagedWorktreeError> {
        let worktrees = self.clone();
        tokio::task::spawn_blocking(move || worktrees.restore_blocking(&task_id))
            .await
            .map_err(|error| ManagedWorktreeError::Worker(error.to_string()))?
    }

    pub(in crate::app::tasks) async fn availability_error(
        &self,
        task_id: String,
    ) -> Result<Option<ErrorBody>, ManagedWorktreeError> {
        let worktrees = self.clone();
        tokio::task::spawn_blocking(move || worktrees.availability_error_blocking(&task_id))
            .await
            .map_err(|error| ManagedWorktreeError::Worker(error.to_string()))?
    }

    pub(in crate::app::tasks) async fn preflight_broken_deletion(
        &self,
        task_id: String,
        expected_id: String,
    ) -> Result<ManagedWorktree, ManagedWorktreeError> {
        let worktrees = self.clone();
        tokio::task::spawn_blocking(move || {
            worktrees.broken_deletion_record(&task_id, &expected_id)
        })
        .await
        .map_err(|error| ManagedWorktreeError::Worker(error.to_string()))?
    }

    pub(in crate::app::tasks) async fn delete_broken_files(
        &self,
        task_id: String,
        expected_id: String,
    ) -> Result<(), ManagedWorktreeError> {
        let worktrees = self.clone();
        tokio::task::spawn_blocking(move || {
            let record = worktrees.broken_deletion_record(&task_id, &expected_id)?;
            let path = worktrees.owned_path(&record)?;
            match fs::remove_dir_all(&path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
                    make_remaining_directories_writable(&path).map_err(WorktreeError::Io)?;
                    fs::remove_dir_all(&path).map_err(WorktreeError::Io)?;
                }
                Err(error) => return Err(WorktreeError::Io(error).into()),
            }
            remove_worktree_admin_entries(&path, Path::new(&record.repository_git_dir))?;
            Ok(())
        })
        .await
        .map_err(|error| ManagedWorktreeError::Worker(error.to_string()))?
    }

    fn availability_error_blocking(
        &self,
        task_id: &str,
    ) -> Result<Option<ErrorBody>, ManagedWorktreeError> {
        let Some(record) = self.store.worktree_for_task(task_id)? else {
            return Ok(None);
        };
        if record.state == ManagedWorktreeState::Archived && self.store.get(task_id)?.is_some() {
            let (message, actions) = match self.require_absent_archived_path(&record) {
                Ok(()) => (
                    "The worktree was removed. Archive this task to finish.".to_string(),
                    vec!["archiveTask"],
                ),
                Err(error) => (error.to_string(), vec![]),
            };
            let mut diagnostic = ErrorBody::new("managed_worktree_archive_incomplete", message);
            diagnostic.allowed_actions = Some(actions);
            return Ok(Some(diagnostic));
        }
        Ok(self.checkout_availability_error(&record))
    }

    fn checkout_availability_error(&self, record: &ManagedWorktree) -> Option<ErrorBody> {
        if !matches!(
            record.state,
            ManagedWorktreeState::Ready | ManagedWorktreeState::Removing
        ) {
            return None;
        }
        let result = self.owned_path(record).and_then(|path| {
            inspect_attached_worktree(
                &path,
                Path::new(&record.repository_git_dir),
                record
                    .checkout_anchor
                    .as_ref()
                    .map(|anchor| anchor.branch_name.as_str()),
            )
            .map_err(Into::into)
        });
        match result {
            Ok(_) if record.state == ManagedWorktreeState::Ready => None,
            Ok(_) => Some(unavailable_diagnostic(
                record,
                "managed_worktree_removing",
                "worktree removal has not completed".to_string(),
                vec!["retry"],
            )),
            Err(error) => Some(self.diagnostic(record, error)),
        }
    }

    fn diagnostic(&self, record: &ManagedWorktree, error: ManagedWorktreeError) -> ErrorBody {
        let (code, missing) = match &error {
            ManagedWorktreeError::Git(WorktreeError::TargetMissing(_)) => {
                ("managed_worktree_missing", Some(true))
            }
            ManagedWorktreeError::Git(WorktreeError::NotRepository(_)) => {
                ("managed_worktree_not_repository", Some(false))
            }
            ManagedWorktreeError::Git(WorktreeError::MissingMetadata(_)) => {
                ("managed_worktree_missing_metadata", Some(false))
            }
            _ => ("managed_worktree_unavailable", None),
        };

        if let Some(missing) = missing {
            match worktree_admin_entries(
                Path::new(&record.worktree_path),
                Path::new(&record.repository_git_dir),
            ) {
                Ok(_) => {
                    let mut body =
                        unavailable_diagnostic(record, code, error.to_string(), vec!["deleteTask"]);
                    body.worktree_id = Some(record.worktree_id.clone());
                    body.worktree_path = Some(record.worktree_path.clone());
                    body.worktree_missing = Some(missing);
                    return body;
                }
                Err(error) => {
                    let actions =
                        if matches!(error, WorktreeError::Io(_) | WorktreeError::Command { .. }) {
                            vec!["retry"]
                        } else {
                            vec![]
                        };
                    return unavailable_diagnostic(
                        record,
                        "managed_worktree_unavailable",
                        error.to_string(),
                        actions,
                    );
                }
            }
        }

        let actions = if matches!(
            error,
            ManagedWorktreeError::Git(WorktreeError::Io(_) | WorktreeError::Command { .. })
                | ManagedWorktreeError::Worker(_)
        ) {
            vec!["retry"]
        } else {
            vec![]
        };
        unavailable_diagnostic(record, code, error.to_string(), actions)
    }

    fn broken_deletion_record(
        &self,
        task_id: &str,
        expected_id: &str,
    ) -> Result<ManagedWorktree, ManagedWorktreeError> {
        let record = self.store.worktree_for_task(task_id)?.ok_or_else(|| {
            ManagedWorktreeError::UnownedPath("Task no longer has a managed worktree".to_string())
        })?;
        if record.worktree_id != expected_id
            || !matches!(
                record.state,
                ManagedWorktreeState::Ready | ManagedWorktreeState::Removing
            )
        {
            return Err(ManagedWorktreeError::UnownedPath(
                "the confirmed worktree has changed".to_string(),
            ));
        }

        let Some(body) = self.checkout_availability_error(&record) else {
            return Err(ManagedWorktreeError::Unavailable(Box::new(
                unavailable_diagnostic(
                    &record,
                    "managed_worktree_not_broken",
                    "the worktree is usable; broken Task deletion is not allowed".to_string(),
                    vec![],
                ),
            )));
        };
        if !body
            .allowed_actions
            .as_ref()
            .is_some_and(|actions| actions.contains(&"deleteTask"))
        {
            return Err(ManagedWorktreeError::Unavailable(Box::new(body)));
        }
        Ok(record)
    }

    fn isolate_current_blocking(
        &self,
        source: &Path,
        task_id: &str,
        task_name: &str,
        requested_branch: Option<&str>,
        base_ref: Option<&str>,
        include_changes: bool,
    ) -> Result<IsolateOutcome, ManagedWorktreeError> {
        if let Some(existing) = self.store.worktree_for_task(task_id)? {
            return if existing.state == ManagedWorktreeState::Ready {
                let checkout = inspect_ready_worktree(&existing)?;
                Ok(IsolateOutcome::AlreadyReady {
                    worktree: existing,
                    checkout,
                })
            } else {
                Err(TaskStoreError::ManagedWorktreeStateConflict {
                    worktree_id: existing.worktree_id,
                    actual: existing.state.as_str().to_string(),
                    expected: ManagedWorktreeState::Ready.as_str().to_string(),
                }
                .into())
            };
        }

        let source = source.canonicalize().map_err(WorktreeError::Io)?;
        let worktree_id = Uuid::new_v4().to_string();
        let path = self.root.join(&worktree_id);
        let automatic_branch = automatic_branch_name(task_name, &worktree_id);
        let plan = prepare_worktree_transfer(
            &source,
            &path,
            &automatic_branch,
            requested_branch,
            base_ref,
            include_changes,
        )?;

        let active_state = isolation_active_state(plan.mode);
        let created_at_ms = now_ms()?;
        self.store.create_worktree(ManagedWorktree {
            worktree_id: worktree_id.clone(),
            task_id: Some(task_id.to_string()),
            repository_git_dir: path_text(&plan.common_dir)?.to_string(),
            worktree_path: path_text(&path)?.to_string(),
            state: active_state,
            checkout_anchor: Some(CheckoutAnchor {
                branch_name: plan.branch_name.clone(),
                head_sha: plan.head_sha.clone(),
            }),
            created_at_ms,
            updated_at_ms: created_at_ms,
        })?;

        let transferred = match execute_worktree_transfer(&plan, &worktree_id) {
            Ok(transferred) => transferred,
            Err(error) => {
                self.mark_recovery_required(&worktree_id);
                return Err(error.into());
            }
        };
        let ready = match self.finish_isolation(&worktree_id, active_state) {
            Ok(ready) => ready,
            Err(error) => {
                self.mark_recovery_required(&worktree_id);
                return Err(error);
            }
        };
        self.try_delete_transfer_snapshot(&ready);
        Ok(IsolateOutcome::Isolated {
            worktree: ready,
            checkout: transferred.checkout,
            source_warning: transferred.source_warning,
        })
    }

    fn finish_isolation(
        &self,
        worktree_id: &str,
        expected_state: ManagedWorktreeState,
    ) -> Result<ManagedWorktree, ManagedWorktreeError> {
        self.store
            .transition_worktree(
                worktree_id,
                expected_state,
                ManagedWorktreeState::Ready,
                None,
                now_ms()?,
            )
            .map_err(Into::into)
    }

    fn mark_recovery_required(&self, worktree_id: &str) {
        let record = match self.store.worktree(worktree_id) {
            Ok(Some(record)) => record,
            Ok(None) => return,
            Err(error) => {
                eprintln!("failed to read interrupted worktree transfer {worktree_id}: {error}");
                return;
            }
        };
        if isolation_recovery_mode(record.state).is_some() {
            return;
        }
        let Some(recovery_state) =
            isolation_mode_for_state(record.state).map(isolation_recovery_state)
        else {
            return;
        };
        if let Err(error) = self.store.transition_worktree(
            worktree_id,
            record.state,
            recovery_state,
            record.checkout_anchor,
            now_ms().unwrap_or(u64::MAX),
        ) {
            eprintln!(
                "failed to mark interrupted worktree transfer {worktree_id} for recovery: {error}"
            );
        }
    }

    fn try_delete_transfer_snapshot(&self, record: &ManagedWorktree) {
        if let Err(error) =
            delete_transfer_snapshot(Path::new(&record.repository_git_dir), &record.worktree_id)
        {
            eprintln!(
                "failed to remove completed worktree transfer snapshot {}: {error}",
                record.worktree_id
            );
        }
    }

    fn archive_blocking(&self, task_id: &str) -> Result<ArchiveOutcome, ManagedWorktreeError> {
        self.archive_blocking_with(task_id, remove_attached_worktree)
    }

    fn archive_blocking_with(
        &self,
        task_id: &str,
        remove: impl FnOnce(&Path, &Path, &str) -> Result<WorktreeCheckout, WorktreeError>,
    ) -> Result<ArchiveOutcome, ManagedWorktreeError> {
        let Some(record) = self.archive_record(task_id)? else {
            return Ok(ArchiveOutcome::NotManaged);
        };
        if record.state == ManagedWorktreeState::Archived {
            return Ok(ArchiveOutcome::AlreadyArchived);
        }

        let path = self.owned_path(&record)?;
        let common_dir = PathBuf::from(&record.repository_git_dir);
        let checkout = inspect_attached_worktree(&path, &common_dir, None)?;
        if attached_worktree_is_dirty(&path)? {
            return Err(WorktreeError::Dirty(path.display().to_string()).into());
        }

        let anchor = CheckoutAnchor {
            branch_name: checkout.branch_name.clone(),
            head_sha: checkout.head_sha.clone(),
        };
        let removing = self.store.transition_worktree(
            &record.worktree_id,
            ManagedWorktreeState::Ready,
            ManagedWorktreeState::Removing,
            Some(anchor.clone()),
            now_ms()?,
        )?;

        if let Err(error) = remove(&path, &checkout.common_dir, &checkout.branch_name) {
            return match self.reconcile_removal(&removing) {
                Ok(record) if record.state == ManagedWorktreeState::Archived => {
                    Ok(ArchiveOutcome::Archived(record))
                }
                Ok(_) => Err(error.into()),
                Err(error) => Err(ManagedWorktreeError::Unavailable(Box::new(
                    self.diagnostic(&removing, error),
                ))),
            };
        }
        let archived = self.store.transition_worktree(
            &record.worktree_id,
            ManagedWorktreeState::Removing,
            ManagedWorktreeState::Archived,
            Some(anchor),
            now_ms()?,
        )?;
        Ok(ArchiveOutcome::Archived(archived))
    }

    fn preflight_archive_blocking(&self, task_id: &str) -> Result<(), ManagedWorktreeError> {
        let Some(record) = self.archive_record(task_id)? else {
            return Ok(());
        };
        if record.state == ManagedWorktreeState::Archived {
            return Ok(());
        }
        let path = self.owned_path(&record)?;
        inspect_attached_worktree(&path, Path::new(&record.repository_git_dir), None)?;
        if attached_worktree_is_dirty(&path)? {
            return Err(WorktreeError::Dirty(path.display().to_string()).into());
        }
        Ok(())
    }

    fn archive_record(
        &self,
        task_id: &str,
    ) -> Result<Option<ManagedWorktree>, ManagedWorktreeError> {
        let Some(record) = self.store.worktree_for_task(task_id)? else {
            return Ok(None);
        };
        if record.state == ManagedWorktreeState::Archived {
            self.require_absent_archived_path(&record)?;
        } else {
            if let Some(error) = self.checkout_availability_error(&record) {
                return Err(ManagedWorktreeError::Unavailable(Box::new(error)));
            }
            require_state(&record, ManagedWorktreeState::Ready)?;
        }
        Ok(Some(record))
    }

    fn require_absent_archived_path(
        &self,
        record: &ManagedWorktree,
    ) -> Result<(), ManagedWorktreeError> {
        let path = self.owned_path(record)?;
        if path.try_exists().map_err(WorktreeError::Io)? {
            return Err(ManagedWorktreeError::ArchivedPathOccupied);
        }
        Ok(())
    }

    fn reconcile_removal(
        &self,
        record: &ManagedWorktree,
    ) -> Result<ManagedWorktree, ManagedWorktreeError> {
        let path = self.owned_path(record)?;
        let next = match inspect_attached_worktree(
            &path,
            Path::new(&record.repository_git_dir),
            record
                .checkout_anchor
                .as_ref()
                .map(|anchor| anchor.branch_name.as_str()),
        ) {
            Ok(_) => ManagedWorktreeState::Ready,
            Err(WorktreeError::TargetMissing(_)) => {
                if let Err(error) =
                    remove_worktree_admin_entries(&path, Path::new(&record.repository_git_dir))
                {
                    eprintln!(
                        "could not clean removed worktree metadata {}: {error}",
                        record.worktree_id
                    );
                }
                ManagedWorktreeState::Archived
            }
            Err(error) => return Err(error.into()),
        };

        self.store
            .transition_worktree(
                &record.worktree_id,
                ManagedWorktreeState::Removing,
                next,
                if next == ManagedWorktreeState::Ready {
                    None
                } else {
                    record.checkout_anchor.clone()
                },
                now_ms()?,
            )
            .map_err(Into::into)
    }

    fn restore_blocking(&self, task_id: &str) -> Result<RestoreOutcome, ManagedWorktreeError> {
        let Some(record) = self.store.worktree_for_task(task_id)? else {
            return Ok(RestoreOutcome::NotManaged);
        };
        require_state(&record, ManagedWorktreeState::Archived)?;
        let path = self.owned_path(&record)?;
        let common_dir = PathBuf::from(&record.repository_git_dir);
        let anchor = record.checkout_anchor.clone().ok_or_else(|| {
            ManagedWorktreeError::Unavailable(Box::new(unavailable_diagnostic(
                &record,
                "managed_worktree_restore_unavailable",
                "the checkout could not be identified when this Task was archived".to_string(),
                vec![],
            )))
        })?;

        self.store.transition_worktree(
            &record.worktree_id,
            ManagedWorktreeState::Archived,
            ManagedWorktreeState::Restoring,
            Some(anchor.clone()),
            now_ms()?,
        )?;

        if let Err(error) = restore_attached_worktree(&common_dir, &path, &anchor.branch_name) {
            if !path.exists() {
                let _ = self.store.transition_worktree(
                    &record.worktree_id,
                    ManagedWorktreeState::Restoring,
                    ManagedWorktreeState::Archived,
                    Some(anchor.clone()),
                    now_ms()?,
                );
            }
            return Err(error.into());
        }
        let restored = self.store.transition_worktree(
            &record.worktree_id,
            ManagedWorktreeState::Restoring,
            ManagedWorktreeState::Ready,
            None,
            now_ms()?,
        )?;
        Ok(RestoreOutcome::Restored(restored))
    }

    fn recover_interrupted(&self) -> Result<(), ManagedWorktreeError> {
        for record in self.store.managed_worktrees()? {
            let path = self.owned_path(&record)?;
            match record.state {
                ManagedWorktreeState::Creating if record.task_id.is_none() => {
                    let anchor = required_anchor(&record)?;
                    if path.exists() {
                        remove_attached_worktree(
                            &path,
                            Path::new(&record.repository_git_dir),
                            &anchor.branch_name,
                        )?;
                    }
                    delete_created_branch_if_unchanged(&record)?;
                    self.store.delete_worktree(&record.worktree_id)?;
                }
                ManagedWorktreeState::Creating
                | ManagedWorktreeState::IsolatingClean
                | ManagedWorktreeState::HandingOff
                | ManagedWorktreeState::Transferring
                | ManagedWorktreeState::CleanRecoveryRequired
                | ManagedWorktreeState::HandoffRecoveryRequired
                | ManagedWorktreeState::RecoveryRequired
                    if record.task_id.is_some() =>
                {
                    if let Err(error) = self.recover_owned_isolation(&record, &path) {
                        self.mark_recovery_required(&record.worktree_id);
                        eprintln!(
                            "managed worktree transfer {} requires recovery: {error}",
                            record.worktree_id
                        );
                    }
                }
                ManagedWorktreeState::Ready => match inspect_ready_worktree(&record) {
                    Ok(_) => self.try_delete_transfer_snapshot(&record),
                    Err(error) => eprintln!(
                        "managed worktree {} is unavailable: {error}",
                        record.worktree_id
                    ),
                },
                ManagedWorktreeState::Removing => {
                    if let Err(error) = self.reconcile_removal(&record) {
                        eprintln!(
                            "managed worktree removal {} is unavailable: {error}",
                            record.worktree_id
                        );
                    }
                }
                ManagedWorktreeState::Restoring => {
                    let anchor = required_anchor(&record)?.clone();
                    let next = if path.exists() {
                        match inspect_attached_worktree(
                            &path,
                            Path::new(&record.repository_git_dir),
                            Some(&anchor.branch_name),
                        ) {
                            Ok(_) => {}
                            Err(error) => {
                                eprintln!(
                                    "managed worktree restoration {} requires recovery: {error}",
                                    record.worktree_id
                                );
                                continue;
                            }
                        }
                        ManagedWorktreeState::Ready
                    } else {
                        ManagedWorktreeState::Archived
                    };

                    self.store.transition_worktree(
                        &record.worktree_id,
                        ManagedWorktreeState::Restoring,
                        next,
                        if next == ManagedWorktreeState::Ready {
                            None
                        } else {
                            Some(anchor)
                        },
                        now_ms()?,
                    )?;
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn recover_owned_isolation(
        &self,
        record: &ManagedWorktree,
        path: &Path,
    ) -> Result<(), ManagedWorktreeError> {
        let mode = isolation_mode_for_state(record.state).ok_or_else(|| {
            TaskStoreError::InvalidManagedWorktreeState(record.state.as_str().to_string())
        })?;
        let active_state = isolation_active_state(mode);
        let anchor = required_anchor(record)?.clone();

        if record.state != active_state {
            self.store.transition_worktree(
                &record.worktree_id,
                record.state,
                active_state,
                Some(anchor.clone()),
                now_ms()?,
            )?;
        }

        let transferred = recover_worktree_transfer(
            Path::new(&record.repository_git_dir),
            path,
            &anchor.branch_name,
            &anchor.head_sha,
            &record.worktree_id,
            mode,
        )?;
        let ready = self.finish_isolation(&record.worktree_id, active_state)?;
        if let Some(warning) = transferred.source_warning {
            eprintln!(
                "managed worktree transfer {} recovered with a source checkout warning: {warning}",
                record.worktree_id
            );
        }
        self.try_delete_transfer_snapshot(&ready);
        Ok(())
    }

    pub(super) fn owned_path(
        &self,
        record: &ManagedWorktree,
    ) -> Result<PathBuf, ManagedWorktreeError> {
        Uuid::parse_str(&record.worktree_id)
            .map_err(|_| ManagedWorktreeError::InvalidId(record.worktree_id.clone()))?;
        let expected = self.root.join(&record.worktree_id);
        if Path::new(&record.worktree_path) != expected {
            return Err(ManagedWorktreeError::UnownedPath(
                record.worktree_path.clone(),
            ));
        }
        match fs::symlink_metadata(&expected) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(ManagedWorktreeError::UnownedPath(
                    record.worktree_path.clone(),
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(WorktreeError::Io(error).into()),
        }
        if resolve_prospective_path(&expected)? != expected {
            return Err(ManagedWorktreeError::UnownedPath(
                record.worktree_path.clone(),
            ));
        }
        Ok(expected)
    }
}

// Only a confirmed broken checkout reaches this retry. Use directory handles
// throughout so a symlink swap cannot redirect chmod to an external target.
fn make_remaining_directories_writable(path: &Path) -> io::Result<()> {
    use rustix::fs::{
        Access, AtFlags, Dir, FileType, Mode, OFlags, accessat, fchmod, open, openat, statat,
    };
    use rustix::io::Errno;

    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let root = Dir::new(open(path, flags, Mode::empty())?)?;
    let device = root.stat()?.st_dev;
    let mut stack = vec![(root, false)];
    while let Some((dir, checked)) = stack.last_mut() {
        let Some(entry) = dir.read().transpose()? else {
            stack.pop();
            continue;
        };
        let name = entry.file_name();
        if matches!(name.to_bytes(), b"." | b"..") {
            continue;
        }

        let fd = dir.fd()?;
        let child = statat(fd, name, AtFlags::SYMLINK_NOFOLLOW)?;
        // Only nonempty directories need write access to unlink their entries.
        if !*checked {
            match accessat(fd, c".", Access::WRITE_OK, AtFlags::EACCESS) {
                Ok(()) => {}
                Err(Errno::ACCESS) => {
                    fchmod(fd, Mode::from_raw_mode(dir.stat()?.st_mode) | Mode::WUSR)?;
                }
                Err(error) => return Err(error.into()),
            }
            *checked = true;
        }
        if FileType::from_raw_mode(child.st_mode) == FileType::Directory {
            let child = Dir::new(openat(fd, name, flags, Mode::empty())?)?;
            if child.stat()?.st_dev != device {
                return Err(Errno::XDEV.into());
            }
            stack.push((child, false));
        }
    }
    Ok(())
}

fn isolation_active_state(mode: WorktreeIsolationMode) -> ManagedWorktreeState {
    match mode {
        WorktreeIsolationMode::CreateClean => ManagedWorktreeState::IsolatingClean,
        WorktreeIsolationMode::HandoffClean => ManagedWorktreeState::HandingOff,
        WorktreeIsolationMode::TransferChanges => ManagedWorktreeState::Transferring,
    }
}

pub(in crate::app::tasks) fn managed_prompt_cwd(
    worktree: Option<&ManagedWorktree>,
) -> Result<Option<String>, ApiError> {
    let Some(worktree) = worktree else {
        return Ok(None);
    };
    match worktree.state {
        ManagedWorktreeState::Ready => {
            inspect_ready_worktree(worktree).map_err(|error| ApiError::BadRequest {
                code: "managed_worktree_unavailable",
                message: format!(
                    "the managed worktree is unavailable at {}: {error}",
                    worktree.worktree_path
                ),
            })?;
            Ok(Some(worktree.worktree_path.clone()))
        }
        ManagedWorktreeState::Creating
        | ManagedWorktreeState::IsolatingClean
        | ManagedWorktreeState::HandingOff
        | ManagedWorktreeState::Transferring => Err(ApiError::BadRequest {
            code: "worktree_transfer_in_progress",
            message: "the task worktree transfer is still in progress; retry after it finishes"
                .to_string(),
        }),
        ManagedWorktreeState::CleanRecoveryRequired
        | ManagedWorktreeState::HandoffRecoveryRequired
        | ManagedWorktreeState::RecoveryRequired => Err(ApiError::BadRequest {
            code: "worktree_transfer_recovery_required",
            message: format!(
                "the task worktree transfer requires recovery; keep the source and target checkouts intact and preserve refs/caffold/transfers/{} if it exists",
                worktree.worktree_id
            ),
        }),
        state => Err(ApiError::BadRequest {
            code: "managed_worktree_unavailable",
            message: format!(
                "the managed worktree is unavailable while it is {}",
                state.as_str()
            ),
        }),
    }
}

pub(super) fn inspect_ready_worktree(
    record: &ManagedWorktree,
) -> Result<WorktreeCheckout, WorktreeError> {
    inspect_attached_worktree(
        Path::new(&record.worktree_path),
        Path::new(&record.repository_git_dir),
        None,
    )
}

fn isolation_recovery_state(mode: WorktreeIsolationMode) -> ManagedWorktreeState {
    match mode {
        WorktreeIsolationMode::CreateClean => ManagedWorktreeState::CleanRecoveryRequired,
        WorktreeIsolationMode::HandoffClean => ManagedWorktreeState::HandoffRecoveryRequired,
        WorktreeIsolationMode::TransferChanges => ManagedWorktreeState::RecoveryRequired,
    }
}

fn unavailable_diagnostic(
    record: &ManagedWorktree,
    code: &'static str,
    reason: String,
    actions: Vec<&'static str>,
) -> ErrorBody {
    let mut body = ErrorBody::new(
        code,
        format!(
            "the managed worktree is unavailable at {}: {reason}",
            record.worktree_path
        ),
    );
    body.allowed_actions = Some(actions);
    body
}

fn isolation_mode_for_state(state: ManagedWorktreeState) -> Option<WorktreeIsolationMode> {
    match state {
        ManagedWorktreeState::Creating
        | ManagedWorktreeState::Transferring
        | ManagedWorktreeState::RecoveryRequired => Some(WorktreeIsolationMode::TransferChanges),
        ManagedWorktreeState::IsolatingClean | ManagedWorktreeState::CleanRecoveryRequired => {
            Some(WorktreeIsolationMode::CreateClean)
        }
        ManagedWorktreeState::HandingOff | ManagedWorktreeState::HandoffRecoveryRequired => {
            Some(WorktreeIsolationMode::HandoffClean)
        }
        _ => None,
    }
}

fn isolation_recovery_mode(state: ManagedWorktreeState) -> Option<WorktreeIsolationMode> {
    match state {
        ManagedWorktreeState::RecoveryRequired => Some(WorktreeIsolationMode::TransferChanges),
        ManagedWorktreeState::CleanRecoveryRequired => Some(WorktreeIsolationMode::CreateClean),
        ManagedWorktreeState::HandoffRecoveryRequired => Some(WorktreeIsolationMode::HandoffClean),
        _ => None,
    }
}

fn required_anchor(record: &ManagedWorktree) -> Result<&CheckoutAnchor, ManagedWorktreeError> {
    record.checkout_anchor.as_ref().ok_or_else(|| {
        TaskStoreError::InvalidManagedWorktreeCheckoutAnchor(record.state.as_str().to_string())
            .into()
    })
}

fn delete_created_branch_if_unchanged(
    record: &ManagedWorktree,
) -> Result<(), ManagedWorktreeError> {
    let anchor = required_anchor(record)?;
    match delete_local_branch_if_matches(
        Path::new(&record.repository_git_dir),
        &anchor.branch_name,
        &anchor.head_sha,
    ) {
        Ok(_) | Err(WorktreeError::BranchHeadMismatch { .. }) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

fn require_state(
    record: &ManagedWorktree,
    expected: ManagedWorktreeState,
) -> Result<(), ManagedWorktreeError> {
    if record.state == expected {
        Ok(())
    } else {
        Err(TaskStoreError::ManagedWorktreeStateConflict {
            worktree_id: record.worktree_id.clone(),
            actual: record.state.as_str().to_string(),
            expected: expected.as_str().to_string(),
        }
        .into())
    }
}

fn automatic_branch_name(task_name: &str, worktree_id: &str) -> String {
    let mut slug = task_name
        .chars()
        .flat_map(char::to_lowercase)
        .map(|character| {
            if character.is_ascii_alphanumeric() {
                character
            } else {
                '-'
            }
        })
        .collect::<String>()
        .split('-')
        .filter(|segment| !segment.is_empty())
        .take(6)
        .collect::<Vec<_>>()
        .join("-");
    slug.truncate(48);
    let slug = slug.trim_matches('-');
    let slug = if slug.is_empty() { "task" } else { slug };
    format!("caffold/{slug}-{}", &worktree_id[..8])
}

fn now_ms() -> Result<u64, ManagedWorktreeError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| ManagedWorktreeError::Clock)
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
}

fn path_text(path: &Path) -> Result<&str, ManagedWorktreeError> {
    path.to_str()
        .ok_or_else(|| ManagedWorktreeError::UnownedPath(path.display().to_string()))
}

fn resolve_prospective_path(path: &Path) -> Result<PathBuf, ManagedWorktreeError> {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|error| ManagedWorktreeError::RootUnavailable(error.to_string()))?
            .join(path)
    };

    let mut existing = absolute.as_path();
    let mut suffix = Vec::new();
    while !existing.exists() {
        let component = existing
            .file_name()
            .ok_or_else(|| ManagedWorktreeError::RootUnavailable(absolute.display().to_string()))?;
        suffix.push(component.to_os_string());
        existing = existing
            .parent()
            .ok_or_else(|| ManagedWorktreeError::RootUnavailable(absolute.display().to_string()))?;
    }

    let mut resolved = existing.canonicalize().map_err(|error| {
        ManagedWorktreeError::RootUnavailable(format!("{}: {error}", existing.display()))
    })?;
    for component in suffix.iter().rev() {
        resolved.push(component);
    }
    Ok(normalize_absolute_path(&resolved))
}

fn normalize_absolute_path(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            component => normalized.push(component.as_os_str()),
        }
    }
    normalized
}

#[cfg(test)]
mod tests {
    use crate::git;
    use std::process::Command;

    use super::*;

    #[tokio::test]
    async fn broken_ready_deletion_preserves_other_worktrees_branches_and_symlink_targets() {
        use std::os::unix::fs::{PermissionsExt, symlink};

        let (temp, source, worktrees, record) = deletion_fixture();
        let checkout = inspect_ready_worktree(&record).unwrap();
        let IsolateOutcome::Isolated {
            checkout: other, ..
        } = worktrees
            .isolate_current_blocking(&source, "other", "Other", None, None, false)
            .unwrap()
        else {
            panic!()
        };
        let external = temp.path().join("external");
        fs::create_dir(&external).unwrap();
        let keep = external.join("keep.txt");
        fs::write(&keep, "keep").unwrap();
        symlink(&external, checkout.path.join("external-link")).unwrap();
        fs::hard_link(&keep, checkout.path.join("hard-link")).unwrap();
        fs::set_permissions(&keep, fs::Permissions::from_mode(0o444)).unwrap();
        fs::set_permissions(&external, fs::Permissions::from_mode(0o555)).unwrap();
        fs::set_permissions(&checkout.path, fs::Permissions::from_mode(0o555)).unwrap();

        fs::remove_dir_all(&checkout.git_dir).unwrap();
        let diagnosis = worktrees
            .availability_error_blocking("broken")
            .unwrap()
            .unwrap();
        assert_eq!(diagnosis.code, "managed_worktree_not_repository");
        assert_eq!(diagnosis.allowed_actions, Some(vec!["deleteTask"]));
        assert_eq!(
            diagnosis.worktree_id.as_deref(),
            Some(record.worktree_id.as_str())
        );
        assert!(record.checkout_anchor.is_none());

        worktrees
            .delete_broken_files("broken".to_string(), record.worktree_id.clone())
            .await
            .unwrap();
        assert!(!checkout.path.exists());
        assert!(other.path.is_dir());
        assert!(other.git_dir.is_dir());
        assert_eq!(fs::read_to_string(&keep).unwrap(), "keep");
        let mode = |path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&keep), 0o444);
        assert_eq!(mode(&external), 0o555);
        fs::set_permissions(&external, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(checkout.common_dir.is_dir());
        assert!(!git_output(&source, &["branch", "--list", &checkout.branch_name]).is_empty());
        // Filesystem cleanup never erases the durable row before native/store
        // deletion has completed at the route boundary.
        assert!(
            worktrees
                .store
                .worktree(&record.worktree_id)
                .unwrap()
                .is_some()
        );
    }

    #[tokio::test]
    async fn missing_target_cleanup_is_scoped_by_backlink_even_with_a_different_admin_name() {
        let (_temp, source, worktrees, record) = deletion_fixture();
        let checkout = inspect_ready_worktree(&record).unwrap();
        let renamed = checkout.git_dir.with_file_name("not-the-task-uuid");
        fs::rename(&checkout.git_dir, &renamed).unwrap();
        let IsolateOutcome::Isolated {
            checkout: other, ..
        } = worktrees
            .isolate_current_blocking(&source, "other", "Other", None, None, false)
            .unwrap()
        else {
            panic!()
        };

        fs::remove_dir_all(&other.path).unwrap();
        fs::remove_dir_all(&checkout.path).unwrap();
        let diagnosis = worktrees
            .availability_error_blocking("broken")
            .unwrap()
            .unwrap();
        assert_eq!(diagnosis.code, "managed_worktree_missing");
        assert_eq!(diagnosis.worktree_missing, Some(true));
        assert_eq!(diagnosis.allowed_actions, Some(vec!["deleteTask"]));

        worktrees
            .delete_broken_files("broken".to_string(), record.worktree_id)
            .await
            .unwrap();
        assert!(!renamed.exists());
        assert!(other.git_dir.is_dir());
    }

    #[tokio::test]
    async fn missing_common_pointer_is_deletable_only_with_an_owned_admin_backlink() {
        let (_temp, _source, worktrees, record) = deletion_fixture();
        let checkout = inspect_ready_worktree(&record).unwrap();
        fs::remove_file(checkout.git_dir.join("commondir")).unwrap();
        assert_eq!(
            worktrees
                .availability_error_blocking("broken")
                .unwrap()
                .unwrap()
                .allowed_actions,
            Some(vec!["deleteTask"])
        );

        worktrees
            .delete_broken_files("broken".to_string(), record.worktree_id)
            .await
            .unwrap();
        assert!(!checkout.git_dir.exists());
        assert!(!checkout.path.exists());
    }

    #[tokio::test]
    async fn a_missing_admin_parent_still_allows_the_owned_broken_slot_to_be_deleted() {
        let (_temp, _source, worktrees, record) = deletion_fixture();
        let checkout = inspect_ready_worktree(&record).unwrap();
        fs::remove_dir_all(checkout.git_dir.parent().unwrap()).unwrap();
        let diagnosis = worktrees
            .availability_error_blocking("broken")
            .unwrap()
            .unwrap();
        assert_eq!(diagnosis.code, "managed_worktree_not_repository");
        assert_eq!(diagnosis.allowed_actions, Some(vec!["deleteTask"]));

        worktrees
            .delete_broken_files("broken".to_string(), record.worktree_id)
            .await
            .unwrap();
        assert!(!checkout.path.exists());
        assert!(checkout.common_dir.is_dir());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn metadata_cleanup_does_not_follow_admin_or_backlink_symlinks() {
        use std::os::unix::fs::symlink;
        let (temp, _source, worktrees, record) = deletion_fixture();
        let checkout = inspect_ready_worktree(&record).unwrap();
        let external = temp.path().join("external-admin");
        fs::create_dir(&external).unwrap();
        fs::write(
            external.join("gitdir"),
            checkout.path.join(".git").to_str().unwrap(),
        )
        .unwrap();
        fs::write(external.join("keep"), "external metadata").unwrap();
        let admins = checkout.git_dir.parent().unwrap();
        let admin_link = admins.join("linked-admin");
        symlink(&external, &admin_link).unwrap();
        let linked_backlink = admins.join("linked-backlink");
        fs::create_dir(&linked_backlink).unwrap();
        symlink(external.join("gitdir"), linked_backlink.join("gitdir")).unwrap();
        let unrelated = admins.join("unrelated-file");
        fs::write(&unrelated, "not an admin directory").unwrap();
        fs::remove_file(checkout.git_dir.join("commondir")).unwrap();

        worktrees
            .delete_broken_files("broken".to_string(), record.worktree_id)
            .await
            .unwrap();
        assert!(!checkout.git_dir.exists());
        assert!(!checkout.path.exists());
        assert!(
            admin_link
                .symlink_metadata()
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert!(
            linked_backlink
                .join("gitdir")
                .symlink_metadata()
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(
            fs::read_to_string(external.join("keep")).unwrap(),
            "external metadata"
        );
        assert_eq!(
            fs::read_to_string(unrelated).unwrap(),
            "not an admin directory"
        );
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_admin_ownership_is_retryable_and_never_authorizes_deletion() {
        use std::os::unix::fs::PermissionsExt;
        let (_temp, _source, worktrees, record) = deletion_fixture();
        let checkout = inspect_ready_worktree(&record).unwrap();
        fs::remove_dir_all(&checkout.git_dir).unwrap();
        let admin = checkout.git_dir.with_file_name("unreadable-admin");
        fs::create_dir(&admin).unwrap();
        let backlink = admin.join("gitdir");
        fs::write(&backlink, checkout.path.join(".git").to_str().unwrap()).unwrap();

        let original = fs::metadata(&backlink).unwrap().permissions();
        fs::set_permissions(&backlink, fs::Permissions::from_mode(0o000)).unwrap();
        let diagnosis = worktrees
            .availability_error_blocking("broken")
            .unwrap()
            .unwrap();
        let deletion = worktrees.broken_deletion_record("broken", &record.worktree_id);
        fs::set_permissions(&backlink, original).unwrap();

        assert_eq!(diagnosis.code, "managed_worktree_unavailable");
        assert_eq!(diagnosis.allowed_actions, Some(vec!["retry"]));
        assert!(diagnosis.worktree_id.is_none());
        assert!(deletion.is_err());
        assert!(checkout.path.exists());
        assert!(admin.is_dir());
    }

    #[test]
    fn a_missing_backlink_and_git_command_failure_do_not_authorize_deletion() {
        let (_temp, _source, worktrees, _record) = deletion_fixture();
        let record = worktrees
            .store
            .worktree_for_task("broken")
            .unwrap()
            .unwrap();
        let checkout = inspect_ready_worktree(&record).unwrap();

        fs::write(checkout.git_dir.join("HEAD"), "invalid HEAD\n").unwrap();
        let diagnosis = worktrees
            .availability_error_blocking("broken")
            .unwrap()
            .unwrap();
        assert_eq!(diagnosis.allowed_actions, Some(vec!["retry"]));

        fs::remove_file(checkout.git_dir.join("gitdir")).unwrap();
        let diagnosis = worktrees
            .availability_error_blocking("broken")
            .unwrap()
            .unwrap();
        assert_eq!(diagnosis.allowed_actions, Some(vec![]));
        assert!(
            worktrees
                .broken_deletion_record("broken", &record.worktree_id)
                .is_err()
        );
        assert!(checkout.path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn permission_errors_are_not_classified_as_missing_repository_metadata() {
        use std::os::unix::fs::PermissionsExt;
        let (_temp, _source, worktrees, record) = deletion_fixture();
        let marker = Path::new(&record.worktree_path).join(".git");

        let original = fs::metadata(&marker).unwrap().permissions();
        fs::set_permissions(&marker, fs::Permissions::from_mode(0o000)).unwrap();
        let diagnosis = worktrees
            .availability_error_blocking("broken")
            .unwrap()
            .unwrap();
        fs::set_permissions(&marker, original).unwrap();

        assert_eq!(diagnosis.code, "managed_worktree_unavailable");
        assert_eq!(diagnosis.allowed_actions, Some(vec!["retry"]));
        assert!(diagnosis.worktree_id.is_none());
    }

    #[test]
    fn deletion_confirmation_cannot_remove_a_healthy_dirty_or_detached_checkout() {
        let (_temp, _source, worktrees, record) = deletion_fixture();
        assert!(
            worktrees
                .broken_deletion_record("broken", &record.worktree_id)
                .is_err()
        );

        let path = Path::new(&record.worktree_path);
        fs::write(path.join("uncommitted.txt"), "changes").unwrap();
        assert!(
            worktrees
                .broken_deletion_record("broken", &record.worktree_id)
                .is_err()
        );

        git(path, &["checkout", "--detach"]);
        assert_eq!(
            worktrees
                .availability_error_blocking("broken")
                .unwrap()
                .unwrap()
                .allowed_actions,
            Some(vec![])
        );
        assert!(
            worktrees
                .broken_deletion_record("broken", &record.worktree_id)
                .is_err()
        );
        assert!(
            worktrees
                .broken_deletion_record("broken", &Uuid::new_v4().to_string())
                .is_err()
        );

        assert_eq!(
            fs::read_to_string(path.join("uncommitted.txt")).unwrap(),
            "changes"
        );
    }

    #[test]
    fn an_intact_removing_checkout_and_an_anchor_branch_mismatch_cannot_be_deleted() {
        let (_temp, _source, worktrees, record) = deletion_fixture();
        let checkout = inspect_ready_worktree(&record).unwrap();
        worktrees
            .store
            .transition_worktree(
                &record.worktree_id,
                ManagedWorktreeState::Ready,
                ManagedWorktreeState::Removing,
                Some(CheckoutAnchor {
                    branch_name: checkout.branch_name,
                    head_sha: checkout.head_sha,
                }),
                now_ms().unwrap(),
            )
            .unwrap();
        let diagnosis = worktrees
            .availability_error_blocking("broken")
            .unwrap()
            .unwrap();
        assert_eq!(diagnosis.code, "managed_worktree_removing");
        assert_eq!(diagnosis.allowed_actions, Some(vec!["retry"]));
        assert!(
            worktrees
                .broken_deletion_record("broken", &record.worktree_id)
                .is_err()
        );

        git(&checkout.path, &["switch", "-c", "another-branch"]);
        let diagnosis = worktrees
            .availability_error_blocking("broken")
            .unwrap()
            .unwrap();
        assert_eq!(diagnosis.allowed_actions, Some(vec![]));
        assert!(
            worktrees
                .broken_deletion_record("broken", &record.worktree_id)
                .is_err()
        );
        assert!(checkout.path.exists());
        assert_eq!(
            worktrees
                .store
                .worktree(&record.worktree_id)
                .unwrap()
                .unwrap()
                .state,
            ManagedWorktreeState::Removing
        );
    }

    #[test]
    fn failed_removal_of_an_intact_checkout_returns_to_ready_even_when_it_became_dirty() {
        let (_temp, _source, worktrees, record) = deletion_fixture();
        let error = worktrees
            .archive_blocking_with("broken", |path, _, _| {
                fs::write(path.join("new.txt"), "late write").unwrap();
                Err(removal_failure())
            })
            .unwrap_err();
        assert!(matches!(
            error,
            ManagedWorktreeError::Git(WorktreeError::Command { .. })
        ));
        let current = worktrees
            .store
            .worktree(&record.worktree_id)
            .unwrap()
            .unwrap();
        assert_eq!(current.state, ManagedWorktreeState::Ready);
        assert!(current.checkout_anchor.is_none());
        assert!(attached_worktree_is_dirty(Path::new(&current.worktree_path)).unwrap());
    }

    #[test]
    fn failed_removal_with_a_missing_target_completes_archive_and_retains_the_anchor() {
        let (_temp, _source, worktrees, record) = deletion_fixture();
        let checkout = inspect_ready_worktree(&record).unwrap();
        let ArchiveOutcome::Archived(archived) = worktrees
            .archive_blocking_with("broken", |path, _, _| {
                fs::remove_dir_all(path).unwrap();
                Err(removal_failure())
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(archived.state, ManagedWorktreeState::Archived);
        assert_eq!(
            archived.checkout_anchor.unwrap().head_sha,
            checkout.head_sha
        );
        assert!(!checkout.git_dir.exists());
    }

    #[test]
    fn partial_removal_preserves_removing_and_anchor_across_a_redb_restart() {
        let (temp, _source, worktrees, record) = deletion_fixture();
        let checkout = inspect_ready_worktree(&record).unwrap();
        let error = worktrees
            .archive_blocking_with("broken", |path, _, _| {
                fs::remove_dir_all(&checkout.git_dir).unwrap();
                fs::remove_file(path.join(".git")).unwrap();
                Err(removal_failure())
            })
            .unwrap_err();
        assert!(
            matches!(error, ManagedWorktreeError::Unavailable(ref body) if body.allowed_actions == Some(vec!["deleteTask"]))
        );
        let before = worktrees
            .store
            .worktree(&record.worktree_id)
            .unwrap()
            .unwrap();
        assert_eq!(before.state, ManagedWorktreeState::Removing);
        assert_eq!(
            before.checkout_anchor.as_ref().unwrap().head_sha,
            checkout.head_sha
        );

        let managed_root = worktrees.root.as_ref().clone();
        drop(worktrees);
        let store = TaskStore::redb(temp.path().join("tasks.redb")).unwrap();
        let restarted = ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store,
            managed_root,
        )
        .unwrap();
        assert_eq!(
            restarted
                .store
                .worktree(&record.worktree_id)
                .unwrap()
                .unwrap(),
            before
        );
        assert!(
            restarted
                .broken_deletion_record("broken", &record.worktree_id)
                .is_ok()
        );
    }

    fn deletion_fixture() -> (
        tempfile::TempDir,
        PathBuf,
        ManagedWorktrees,
        ManagedWorktree,
    ) {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        let store = TaskStore::redb(temp.path().join("tasks.redb")).unwrap();
        let worktrees = ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store,
            temp.path().join("managed"),
        )
        .unwrap();
        let IsolateOutcome::Isolated { worktree, .. } = worktrees
            .isolate_current_blocking(&source, "broken", "Broken", None, None, false)
            .unwrap()
        else {
            panic!()
        };
        (temp, source, worktrees, worktree)
    }

    fn removal_failure() -> WorktreeError {
        WorktreeError::Command {
            operation: "worktree removal",
            message: "deterministic removal failure".to_string(),
        }
    }

    #[tokio::test]
    async fn ready_branch_switch_survives_restart_and_becomes_the_archive_restore_anchor() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let store_path = temp.path().join("tasks.redb");
        let store = TaskStore::redb(&store_path).unwrap();
        let managed_root = temp.path().join("managed");
        let worktrees =
            ManagedWorktrees::new(fs.clone(), store.clone(), managed_root.clone()).unwrap();

        let IsolateOutcome::Isolated {
            worktree: created,
            checkout,
            ..
        } = worktrees
            .isolate_current(
                source,
                "thread-1".to_string(),
                "Review branch".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("isolation should create a managed worktree");
        };
        assert_eq!(created.state, ManagedWorktreeState::Ready);
        assert_eq!(created.checkout_anchor, None);
        assert!(checkout.branch_name.starts_with("caffold/review-branch-"));
        assert!(Path::new(&created.worktree_path).is_dir());

        let ready_before_switch = store.worktree(&created.worktree_id).unwrap().unwrap();
        let path = Path::new(&created.worktree_path);
        git(path, &["switch", "-c", "review/next"]);
        fs::write(path.join("next.txt"), "archive this branch\n").unwrap();
        git(path, &["add", "next.txt"]);
        git(path, &["commit", "-m", "Advance archive branch"]);
        let archived_head = git_output(path, &["rev-parse", "HEAD"]);

        drop(worktrees);
        drop(store);
        let store = TaskStore::redb(&store_path).unwrap();
        let worktrees = ManagedWorktrees::new(fs, store.clone(), managed_root).unwrap();
        assert_eq!(
            store.worktree(&created.worktree_id).unwrap().unwrap(),
            ready_before_switch,
            "restart inspection must not persist the live Ready checkout"
        );
        assert_eq!(
            inspect_ready_worktree(&ready_before_switch)
                .unwrap()
                .branch_name,
            "review/next"
        );

        let ArchiveOutcome::Archived(archived) = worktrees
            .archive_for_thread("thread-1".to_string())
            .await
            .unwrap()
        else {
            panic!("managed worktree should archive");
        };
        assert_eq!(archived.state, ManagedWorktreeState::Archived);
        assert_eq!(
            archived.checkout_anchor,
            Some(CheckoutAnchor {
                branch_name: "review/next".to_string(),
                head_sha: archived_head.clone(),
            })
        );
        assert!(!Path::new(&created.worktree_path).exists());

        let RestoreOutcome::Restored(restored) = worktrees
            .restore_for_thread("thread-1".to_string())
            .await
            .unwrap()
        else {
            panic!("managed worktree should restore");
        };
        assert_eq!(restored.state, ManagedWorktreeState::Ready);
        assert_eq!(restored.checkout_anchor, None);
        assert!(Path::new(&created.worktree_path).is_dir());
        assert_eq!(
            git_output(path, &["branch", "--show-current"]),
            "review/next"
        );
        assert_eq!(git_output(path, &["rev-parse", "HEAD"]), archived_head);
    }

    #[tokio::test]
    async fn clean_isolation_leaves_default_branch_dirty_state_in_the_source() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        fs::write(source.join("README.md"), "unstaged\n").unwrap();
        fs::write(source.join("staged.txt"), "staged\n").unwrap();
        git(&source, &["add", "staged.txt"]);
        fs::write(source.join("untracked.txt"), "untracked\n").unwrap();
        let source_status = git_output(&source, &["status", "--porcelain=v1"]);

        let store = TaskStore::memory().unwrap();
        let worktrees = ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store,
            temp.path().join("managed"),
        )
        .unwrap();
        let IsolateOutcome::Isolated { worktree, .. } = worktrees
            .isolate_current(
                source.clone(),
                "thread-clean".to_string(),
                "Clean review".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("clean isolation should create a managed worktree");
        };

        let target = Path::new(&worktree.worktree_path);
        assert_eq!(git_output(&source, &["branch", "--show-current"]), "main");
        assert_eq!(
            git_output(&source, &["status", "--porcelain=v1"]),
            source_status
        );
        assert_eq!(git_output(target, &["status", "--porcelain=v1"]), "");
        assert!(!target.join("staged.txt").exists());
        assert!(!target.join("untracked.txt").exists());
        assert!(
            !git_output(&source, &["show-ref"])
                .contains(&format!("refs/caffold/transfers/{}", worktree.worktree_id))
        );
    }

    #[tokio::test]
    async fn dirty_non_default_branch_requires_explicit_change_transfer() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        git(&source, &["switch", "-c", "review/pr-42"]);
        fs::write(source.join("review.txt"), "keep here\n").unwrap();
        let store = TaskStore::memory().unwrap();
        let worktrees = ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            temp.path().join("managed"),
        )
        .unwrap();

        let error = worktrees
            .isolate_current(
                source.clone(),
                "thread-dirty-feature".to_string(),
                "PR review".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap_err();
        assert!(matches!(
            error,
            ManagedWorktreeError::Git(WorktreeError::DirtyBranchRequiresTransfer { branch })
                if branch == "review/pr-42"
        ));
        assert!(store.managed_worktrees().unwrap().is_empty());
        assert_eq!(
            git_output(&source, &["branch", "--show-current"]),
            "review/pr-42"
        );
        assert_eq!(
            git_output(&source, &["status", "--porcelain=v1"]),
            "?? review.txt"
        );
    }

    #[tokio::test]
    async fn selected_base_creates_a_new_branch_without_moving_the_source_checkout() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        git(&source, &["switch", "-c", "release"]);
        fs::write(source.join("release.txt"), "selected base\n").unwrap();
        git(&source, &["add", "release.txt"]);
        git(&source, &["commit", "-m", "Release base"]);
        let base_head = git_output(&source, &["rev-parse", "HEAD"]);
        git(
            &source,
            &["update-ref", "refs/remotes/origin/release", &base_head],
        );
        git(&source, &["switch", "main"]);
        git(&source, &["switch", "-c", "review/current"]);
        fs::write(source.join("current.txt"), "current branch\n").unwrap();
        git(&source, &["add", "current.txt"]);
        git(&source, &["commit", "-m", "Current branch"]);
        fs::write(source.join("dirty.txt"), "stay here\n").unwrap();
        let source_head = git_output(&source, &["rev-parse", "HEAD"]);
        let source_status = git_output(&source, &["status", "--porcelain=v1"]);

        let store = TaskStore::memory().unwrap();
        let worktrees = ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            temp.path().join("managed"),
        )
        .unwrap();

        let error = worktrees
            .isolate_current(
                source.clone(),
                "thread-invalid-base".to_string(),
                "Issue 62".to_string(),
                Some("issue/62".to_string()),
                Some("origin/release".to_string()),
                true,
            )
            .await
            .unwrap_err();
        assert!(matches!(
            error,
            ManagedWorktreeError::Git(WorktreeError::BaseRefWithChanges)
        ));
        assert!(store.managed_worktrees().unwrap().is_empty());

        let IsolateOutcome::Isolated {
            worktree, checkout, ..
        } = worktrees
            .isolate_current(
                source.clone(),
                "thread-selected-base".to_string(),
                "Issue 62".to_string(),
                Some("issue/62".to_string()),
                Some("origin/release".to_string()),
                false,
            )
            .await
            .unwrap()
        else {
            panic!("selected base should create a managed worktree");
        };

        let target = Path::new(&worktree.worktree_path);
        assert_eq!(checkout.branch_name, "issue/62");
        assert_eq!(
            git_output(target, &["branch", "--show-current"]),
            "issue/62"
        );
        assert_eq!(git_output(target, &["rev-parse", "HEAD"]), base_head);
        assert!(target.join("release.txt").is_file());
        assert!(!target.join("current.txt").exists());
        assert_eq!(git_output(target, &["status", "--porcelain=v1"]), "");
        assert_eq!(
            git_output(&source, &["branch", "--show-current"]),
            "review/current"
        );
        assert_eq!(git_output(&source, &["rev-parse", "HEAD"]), source_head);
        assert_eq!(
            git_output(&source, &["status", "--porcelain=v1"]),
            source_status
        );
    }

    #[tokio::test]
    async fn clean_non_default_branch_is_handed_off_without_change_transfer() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        git(&source, &["switch", "-c", "review/pr-42"]);
        let worktrees = ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            TaskStore::memory().unwrap(),
            temp.path().join("managed"),
        )
        .unwrap();

        let IsolateOutcome::Isolated {
            worktree, checkout, ..
        } = worktrees
            .isolate_current(
                source.clone(),
                "thread-clean-feature".to_string(),
                "PR review".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("clean feature branch should be handed off");
        };
        assert_eq!(checkout.branch_name, "review/pr-42");
        assert_eq!(git_output(&source, &["branch", "--show-current"]), "main");
        assert_eq!(
            git_output(
                Path::new(&worktree.worktree_path),
                &["branch", "--show-current"]
            ),
            "review/pr-42"
        );
        assert_eq!(
            git_output(
                Path::new(&worktree.worktree_path),
                &["status", "--porcelain=v1"]
            ),
            ""
        );
    }

    #[tokio::test]
    async fn explicit_change_transfer_preserves_default_branch_dirty_state() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        fs::write(source.join(".gitignore"), "ignored.txt\n").unwrap();
        git(&source, &["add", ".gitignore"]);
        git(&source, &["commit", "-m", "Ignore build output"]);
        fs::write(source.join("README.md"), "unstaged\n").unwrap();
        fs::write(source.join("staged.txt"), "staged\n").unwrap();
        git(&source, &["add", "staged.txt"]);
        fs::write(source.join("untracked.txt"), "untracked\n").unwrap();
        fs::write(source.join("ignored.txt"), "keep in source\n").unwrap();

        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        let worktrees =
            ManagedWorktrees::new(fs, store.clone(), temp.path().join("managed")).unwrap();

        let isolated = worktrees
            .isolate_current(
                source.clone(),
                "thread-1".to_string(),
                "Review issue 42".to_string(),
                None,
                None,
                true,
            )
            .await
            .unwrap();
        let IsolateOutcome::Isolated {
            worktree, checkout, ..
        } = isolated
        else {
            panic!("first isolation should create a managed worktree");
        };
        let target = Path::new(&worktree.worktree_path);
        assert_eq!(worktree.task_id.as_deref(), Some("thread-1"));
        assert_eq!(worktree.state, ManagedWorktreeState::Ready);
        assert!(checkout.branch_name.starts_with("caffold/review-issue-42-"));
        assert_eq!(git_output(&source, &["branch", "--show-current"]), "main");
        assert_eq!(git_output(&source, &["status", "--porcelain=v1"]), "");
        assert!(source.join("ignored.txt").exists());
        assert_eq!(
            git_output(target, &["status", "--porcelain=v1"]),
            "M README.md\nA  staged.txt\n?? untracked.txt"
        );
        assert_eq!(
            git_output(target, &["diff", "--cached", "--name-only"]),
            "staged.txt"
        );
        assert_eq!(git_output(target, &["diff", "--name-only"]), "README.md");
        assert!(!target.join("ignored.txt").exists());
        assert!(
            !git_output(&source, &["show-ref"])
                .contains(&format!("refs/caffold/transfers/{}", worktree.worktree_id))
        );

        assert!(matches!(
            worktrees
                .isolate_current(
                    source,
                    "thread-1".to_string(),
                    "Review issue 42".to_string(),
                    None,
                    None,
                    true,
                )
                .await
                .unwrap(),
            IsolateOutcome::AlreadyReady {
                worktree: ManagedWorktree {
                    state: ManagedWorktreeState::Ready,
                    ..
                },
                ..
            }
        ));
    }

    #[tokio::test]
    async fn hands_off_a_non_default_branch_without_renaming_it() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        git(&source, &["switch", "-c", "review/pr-42"]);
        fs::write(source.join("review.txt"), "dirty review\n").unwrap();
        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        let worktrees = ManagedWorktrees::new(fs, store, temp.path().join("managed")).unwrap();

        let IsolateOutcome::Isolated {
            worktree, checkout, ..
        } = worktrees
            .isolate_current(
                source.clone(),
                "thread-1".to_string(),
                "PR review".to_string(),
                None,
                None,
                true,
            )
            .await
            .unwrap()
        else {
            panic!("first isolation should create a managed worktree");
        };

        assert_eq!(checkout.branch_name, "review/pr-42");
        assert_eq!(git_output(&source, &["branch", "--show-current"]), "main");
        assert_eq!(
            git_output(
                Path::new(&worktree.worktree_path),
                &["branch", "--show-current"]
            ),
            "review/pr-42"
        );
        assert_eq!(
            git_output(
                Path::new(&worktree.worktree_path),
                &["status", "--porcelain=v1"]
            ),
            "?? review.txt"
        );
    }

    #[tokio::test]
    async fn creates_a_requested_branch_from_detached_head() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        git(&source, &["switch", "--detach", "HEAD"]);
        fs::write(source.join("detached.txt"), "detached dirty state\n").unwrap();
        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        let worktrees = ManagedWorktrees::new(fs, store, temp.path().join("managed")).unwrap();

        let IsolateOutcome::Isolated {
            worktree, checkout, ..
        } = worktrees
            .isolate_current(
                source.clone(),
                "thread-1".to_string(),
                "Detached review".to_string(),
                Some("review/detached".to_string()),
                None,
                true,
            )
            .await
            .unwrap()
        else {
            panic!("first isolation should create a managed worktree");
        };

        assert_eq!(checkout.branch_name, "review/detached");
        assert_eq!(
            git_output(
                Path::new(&worktree.worktree_path),
                &["branch", "--show-current"]
            ),
            "review/detached"
        );
        assert_eq!(
            git_output(
                Path::new(&worktree.worktree_path),
                &["status", "--porcelain=v1"]
            ),
            "?? detached.txt"
        );
    }

    #[test]
    fn startup_recovers_clean_isolation_without_moving_new_source_changes() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        fs::write(source.join("README.md"), "new source edit\n").unwrap();
        fs::write(source.join("untracked.txt"), "stay in source\n").unwrap();
        let source_status = git_output(&source, &["status", "--porcelain=v1"]);

        let repository = git::managed_repository(&source).unwrap();
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        fs::create_dir(&managed_root).unwrap();
        let managed_root = managed_root.canonicalize().unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        let worktree_path = managed_root.join(&worktree_id);
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-clean-recovery".to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: worktree_path.display().to_string(),
                state: ManagedWorktreeState::IsolatingClean,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "caffold/recovered-clean".to_string(),
                    head_sha: repository.head_sha,
                }),
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();

        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root,
        )
        .unwrap();

        assert_eq!(
            store.worktree(&worktree_id).unwrap().unwrap().state,
            ManagedWorktreeState::Ready
        );
        assert_eq!(
            git_output(&source, &["status", "--porcelain=v1"]),
            source_status
        );
        assert_eq!(git_output(&source, &["branch", "--show-current"]), "main");
        assert_eq!(
            git_output(&worktree_path, &["status", "--porcelain=v1"]),
            ""
        );
        assert!(!worktree_path.join("untracked.txt").exists());
        assert!(
            !git_output(&source, &["show-ref"])
                .contains(&format!("refs/caffold/transfers/{worktree_id}"))
        );
    }

    #[test]
    fn startup_preserves_a_dirty_clean_isolation_target_for_recovery() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);

        let repository = git::managed_repository(&source).unwrap();
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        fs::create_dir(&managed_root).unwrap();
        let managed_root = managed_root.canonicalize().unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        let worktree_path = managed_root.join(&worktree_id);
        let checkout =
            git::create_attached_worktree(&source, &worktree_path, "caffold/recovered-clean", None)
                .unwrap();
        fs::write(worktree_path.join("keep.txt"), "do not reset\n").unwrap();
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-clean-recovery".to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: worktree_path.display().to_string(),
                state: ManagedWorktreeState::IsolatingClean,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: checkout.branch_name,
                    head_sha: checkout.head_sha,
                }),
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();

        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root,
        )
        .unwrap();

        assert_eq!(
            store.worktree(&worktree_id).unwrap().unwrap().state,
            ManagedWorktreeState::CleanRecoveryRequired
        );
        assert_eq!(
            fs::read_to_string(worktree_path.join("keep.txt")).unwrap(),
            "do not reset\n"
        );
    }

    #[test]
    fn startup_recovers_a_clean_feature_branch_handoff() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        git(&source, &["switch", "-c", "review/recover-clean"]);

        let repository = git::managed_repository(&source).unwrap();
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        fs::create_dir(&managed_root).unwrap();
        let managed_root = managed_root.canonicalize().unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        let worktree_path = managed_root.join(&worktree_id);
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-clean-handoff".to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: worktree_path.display().to_string(),
                state: ManagedWorktreeState::HandingOff,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "review/recover-clean".to_string(),
                    head_sha: repository.head_sha,
                }),
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();

        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root,
        )
        .unwrap();

        assert_eq!(
            store.worktree(&worktree_id).unwrap().unwrap().state,
            ManagedWorktreeState::Ready
        );
        assert_eq!(git_output(&source, &["branch", "--show-current"]), "main");
        assert_eq!(
            git_output(&worktree_path, &["branch", "--show-current"]),
            "review/recover-clean"
        );
        assert_eq!(
            git_output(&worktree_path, &["status", "--porcelain=v1"]),
            ""
        );
    }

    #[test]
    fn dirty_handoff_enters_its_specific_recovery_state_and_resumes_after_remediation() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        git(&source, &["switch", "-c", "review/recover-handoff"]);

        let repository = git::managed_repository(&source).unwrap();
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        fs::create_dir(&managed_root).unwrap();
        let managed_root = managed_root.canonicalize().unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        let worktree_path = managed_root.join(&worktree_id);
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-handoff-recovery".to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: worktree_path.display().to_string(),
                state: ManagedWorktreeState::HandingOff,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "review/recover-handoff".to_string(),
                    head_sha: repository.head_sha,
                }),
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();
        let obstruction = source.join("untracked.txt");
        fs::write(&obstruction, "remove before retry\n").unwrap();

        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root.clone(),
        )
        .unwrap();
        assert_eq!(
            store.worktree(&worktree_id).unwrap().unwrap().state,
            ManagedWorktreeState::HandoffRecoveryRequired
        );
        assert!(!worktree_path.exists());

        fs::remove_file(obstruction).unwrap();
        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root,
        )
        .unwrap();
        let ready = store.worktree(&worktree_id).unwrap().unwrap();
        assert_eq!(ready.state, ManagedWorktreeState::Ready);
        assert_eq!(ready.checkout_anchor, None);
        assert_eq!(git_output(&source, &["branch", "--show-current"]), "main");
        assert_eq!(
            git_output(&worktree_path, &["branch", "--show-current"]),
            "review/recover-handoff"
        );
    }

    #[test]
    fn startup_recovers_a_snapshot_created_before_the_target_worktree() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        fs::write(source.join("README.md"), "recover me\n").unwrap();
        fs::write(source.join("untracked.txt"), "also recover me\n").unwrap();

        let repository = git::managed_repository(&source).unwrap();
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        fs::create_dir(&managed_root).unwrap();
        let managed_root = managed_root.canonicalize().unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        let worktree_path = managed_root.join(&worktree_id);
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-1".to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: worktree_path.display().to_string(),
                state: ManagedWorktreeState::Transferring,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "caffold/recovered".to_string(),
                    head_sha: repository.head_sha,
                }),
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();
        git(
            &source,
            &[
                "stash",
                "push",
                "--include-untracked",
                "-m",
                &format!("caffold-transfer:{worktree_id}"),
            ],
        );

        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root,
        )
        .unwrap();

        let recovered = store.worktree(&worktree_id).unwrap().unwrap();
        assert_eq!(recovered.state, ManagedWorktreeState::Ready);
        assert_eq!(
            git_output(&worktree_path, &["status", "--porcelain=v1"]),
            "M README.md\n?? untracked.txt"
        );
        assert_eq!(
            git_output(&worktree_path, &["diff", "--name-only"]),
            "README.md"
        );
        assert_eq!(
            fs::read_to_string(worktree_path.join("README.md")).unwrap(),
            "recover me\n"
        );
    }

    #[test]
    fn startup_preserves_a_dirty_transfer_target_and_its_protected_snapshot() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        fs::write(source.join("README.md"), "recover existing target\n").unwrap();
        fs::write(source.join("staged.txt"), "keep staged\n").unwrap();
        git(&source, &["add", "staged.txt"]);

        let repository = git::managed_repository(&source).unwrap();
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        fs::create_dir(&managed_root).unwrap();
        let managed_root = managed_root.canonicalize().unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        let worktree_path = managed_root.join(&worktree_id);
        protect_transfer_snapshot(&source, &worktree_id);
        let checkout = git::create_attached_worktree(
            &source,
            &worktree_path,
            "caffold/recovered-existing",
            None,
        )
        .unwrap();
        fs::write(
            worktree_path.join("partial.txt"),
            "discard partial mutation\n",
        )
        .unwrap();
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-1".to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: worktree_path.display().to_string(),
                state: ManagedWorktreeState::Transferring,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: checkout.branch_name,
                    head_sha: checkout.head_sha,
                }),
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();

        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root.clone(),
        )
        .unwrap();

        assert_eq!(
            store.worktree(&worktree_id).unwrap().unwrap().state,
            ManagedWorktreeState::RecoveryRequired
        );
        assert!(worktree_path.join("partial.txt").exists());
        assert_eq!(
            git_output(&worktree_path, &["status", "--porcelain=v1"]),
            "?? partial.txt"
        );
        assert!(
            git_output(&source, &["show-ref"])
                .contains(&format!("refs/caffold/transfers/{worktree_id}"))
        );

        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root,
        )
        .unwrap();

        assert_eq!(
            store.worktree(&worktree_id).unwrap().unwrap().state,
            ManagedWorktreeState::RecoveryRequired
        );
        assert_eq!(
            fs::read_to_string(worktree_path.join("partial.txt")).unwrap(),
            "discard partial mutation\n"
        );
        assert!(
            git_output(&source, &["show-ref"])
                .contains(&format!("refs/caffold/transfers/{worktree_id}"))
        );
    }

    #[test]
    fn startup_hands_off_a_snapshotted_feature_branch_before_creating_the_target() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "-M", "main"]);
        git(&source, &["switch", "-c", "review/pr-77"]);
        fs::write(source.join("review.txt"), "recover feature review\n").unwrap();

        let repository = git::managed_repository(&source).unwrap();
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        fs::create_dir(&managed_root).unwrap();
        let managed_root = managed_root.canonicalize().unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        let worktree_path = managed_root.join(&worktree_id);
        protect_transfer_snapshot(&source, &worktree_id);
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-1".to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: worktree_path.display().to_string(),
                state: ManagedWorktreeState::Transferring,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "review/pr-77".to_string(),
                    head_sha: repository.head_sha,
                }),
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();

        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root,
        )
        .unwrap();

        assert_eq!(
            store.worktree(&worktree_id).unwrap().unwrap().state,
            ManagedWorktreeState::Ready
        );
        assert_eq!(git_output(&source, &["branch", "--show-current"]), "main");
        assert_eq!(
            git_output(&worktree_path, &["branch", "--show-current"]),
            "review/pr-77"
        );
        assert_eq!(
            git_output(&worktree_path, &["status", "--porcelain=v1"]),
            "?? review.txt"
        );
    }

    #[test]
    fn startup_preserves_an_uncertain_target_and_marks_recovery_required() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);

        let repository = git::managed_repository(&source).unwrap();
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        fs::create_dir(&managed_root).unwrap();
        let managed_root = managed_root.canonicalize().unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        let worktree_path = managed_root.join(&worktree_id);
        let checkout =
            git::create_attached_worktree(&source, &worktree_path, "caffold/uncertain", None)
                .unwrap();
        fs::write(worktree_path.join("uncertain.txt"), "do not delete\n").unwrap();
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-1".to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: worktree_path.display().to_string(),
                state: ManagedWorktreeState::Transferring,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: checkout.branch_name,
                    head_sha: checkout.head_sha,
                }),
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();

        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root,
        )
        .unwrap();

        let preserved = store.worktree(&worktree_id).unwrap().unwrap();
        assert_eq!(preserved.state, ManagedWorktreeState::RecoveryRequired);
        assert_eq!(
            fs::read_to_string(worktree_path.join("uncertain.txt")).unwrap(),
            "do not delete\n"
        );
    }

    #[tokio::test]
    async fn reports_unmanaged_worktrees_without_mutating_the_store() {
        let temp = tempfile::tempdir().unwrap();
        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        let worktrees =
            ManagedWorktrees::new(fs, store.clone(), temp.path().join("managed")).unwrap();

        assert_eq!(
            worktrees
                .archive_for_thread("missing".to_string())
                .await
                .unwrap(),
            ArchiveOutcome::NotManaged
        );
        assert_eq!(
            worktrees
                .restore_for_thread("missing".to_string())
                .await
                .unwrap(),
            RestoreOutcome::NotManaged
        );
        assert!(store.managed_worktrees().unwrap().is_empty());
    }

    #[tokio::test]
    async fn rejected_existing_branch_is_never_treated_as_caffold_owned() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        git(&source, &["branch", "shared/review"]);
        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        let worktrees = ManagedWorktrees::new(fs, store.clone(), managed_root.clone()).unwrap();

        assert!(matches!(
            worktrees
                .isolate_current(
                    source.clone(),
                    "thread-existing-branch".to_string(),
                    "Existing branch".to_string(),
                    Some("shared/review".to_string()),
                    None,
                    false,
                )
                .await,
            Err(ManagedWorktreeError::Git(
                WorktreeError::BranchAlreadyExists(branch)
            )) if branch == "shared/review"
        ));
        assert_eq!(
            git_output(&source, &["branch", "--list", "shared/review"]),
            "shared/review"
        );
        assert!(store.managed_worktrees().unwrap().is_empty());
        assert_eq!(fs::read_dir(managed_root).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn archive_rejects_a_symlinked_owned_slot_without_removing_its_target() {
        use std::os::unix::fs::symlink;

        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        let worktrees = ManagedWorktrees::new(fs, store.clone(), managed_root.clone()).unwrap();

        let external_path = temp.path().join("external-worktree");
        let branch_name = "caffold/external";
        let checkout =
            git::create_attached_worktree(&source, &external_path, branch_name, None).unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        let owned_slot = managed_root.canonicalize().unwrap().join(&worktree_id);
        symlink(&external_path, &owned_slot).unwrap();
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-1".to_string()),
                repository_git_dir: checkout.common_dir.display().to_string(),
                worktree_path: owned_slot.display().to_string(),
                state: ManagedWorktreeState::Ready,
                checkout_anchor: None,
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();

        assert!(matches!(
            worktrees.archive_for_thread("thread-1".to_string()).await,
            Err(ManagedWorktreeError::Unavailable(ref body))
                if body.allowed_actions == Some(vec![]) && body.message.contains(&owned_slot.display().to_string())
        ));
        assert!(external_path.is_dir());
        assert_eq!(
            git_output(&external_path, &["rev-parse", "HEAD"]),
            checkout.head_sha
        );
        assert_eq!(
            store.worktree(&worktree_id).unwrap().unwrap().state,
            ManagedWorktreeState::Ready
        );
    }

    #[tokio::test]
    async fn dirty_worktree_blocks_archive_without_changing_ownership() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        let worktrees =
            ManagedWorktrees::new(fs, store.clone(), temp.path().join("managed")).unwrap();
        let IsolateOutcome::Isolated {
            worktree: created, ..
        } = worktrees
            .isolate_current(
                source,
                "thread-1".to_string(),
                "Dirty task".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("isolation should create a managed worktree");
        };
        fs::write(
            Path::new(&created.worktree_path).join("dirty.txt"),
            "dirty\n",
        )
        .unwrap();

        assert!(matches!(
            worktrees.archive_for_thread("thread-1".to_string()).await,
            Err(ManagedWorktreeError::Git(WorktreeError::Dirty(_)))
        ));
        assert_eq!(
            store.worktree(&created.worktree_id).unwrap().unwrap().state,
            ManagedWorktreeState::Ready
        );
        assert!(Path::new(&created.worktree_path).exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn interrupted_restore_rejects_a_redirected_common_directory() {
        use std::os::unix::fs::symlink;

        let (temp, source, worktrees, record) = deletion_fixture();
        let moved = temp.path().join("redirected");
        fs::rename(source.join(".git"), &moved).unwrap();
        symlink(&moved, source.join(".git")).unwrap();

        let refused = worktrees.preflight_restore(record.task_id.unwrap()).await;
        assert!(matches!(refused, Err(ManagedWorktreeError::UnownedPath(_))));
        assert!(moved.join("HEAD").is_file());
    }

    #[tokio::test]
    async fn interrupted_restore_after_restart_requires_a_unique_git_registration() {
        let (temp, _, worktrees, created) = deletion_fixture();
        let id = created.task_id.unwrap();
        worktrees.archive_for_thread(id.clone()).await.unwrap();
        let RestoreOutcome::Restored(record) =
            worktrees.restore_for_thread(id.clone()).await.unwrap()
        else {
            panic!("expected a recreated checkout");
        };
        let checkout = inspect_ready_worktree(&record).unwrap();
        fs::write(checkout.path.join("pending"), "keep").unwrap();
        drop(worktrees);

        let store = TaskStore::redb(temp.path().join("tasks.redb")).unwrap();
        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let worktrees = ManagedWorktrees::new(fs, store, temp.path().join("managed")).unwrap();
        let ready = worktrees.preflight_restore(id.clone()).await.unwrap();
        assert_eq!(ready.as_ref(), Some(&record));

        let duplicate = checkout.common_dir.join("worktrees/duplicate");
        fs::create_dir(&duplicate).unwrap();
        fs::copy(checkout.git_dir.join("gitdir"), duplicate.join("gitdir")).unwrap();
        let refused = worktrees.preflight_restore(id).await;
        assert!(matches!(refused, Err(ManagedWorktreeError::UnownedPath(_))));
        assert_eq!(
            fs::read_to_string(checkout.path.join("pending")).unwrap(),
            "keep"
        );
        assert_eq!(inspect_ready_worktree(&record).unwrap(), checkout);
    }

    #[tokio::test]
    async fn failed_restore_returns_the_record_to_archived_when_no_path_was_created() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        let worktrees =
            ManagedWorktrees::new(fs, store.clone(), temp.path().join("managed")).unwrap();
        let IsolateOutcome::Isolated {
            worktree: created,
            checkout,
            ..
        } = worktrees
            .isolate_current(
                source.clone(),
                "thread-1".to_string(),
                "Missing branch".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("isolation should create a managed worktree");
        };
        worktrees
            .archive_for_thread("thread-1".to_string())
            .await
            .unwrap();
        git(&source, &["branch", "-D", &checkout.branch_name]);

        assert!(matches!(
            worktrees.restore_for_thread("thread-1".to_string()).await,
            Err(ManagedWorktreeError::Git(WorktreeError::Command {
                operation: "worktree restoration",
                ..
            }))
        ));
        assert_eq!(
            store.worktree(&created.worktree_id).unwrap().unwrap().state,
            ManagedWorktreeState::Archived
        );
        assert!(!Path::new(&created.worktree_path).exists());
    }

    #[tokio::test]
    async fn startup_recovers_interrupted_states_from_owned_paths() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        let worktrees =
            ManagedWorktrees::new(fs.clone(), store.clone(), managed_root.clone()).unwrap();

        let canonical_managed_root = managed_root.canonicalize().unwrap();
        let creating_id = Uuid::new_v4().to_string();
        let creating_path = canonical_managed_root.join(&creating_id);
        let creating_branch = "caffold/interrupted-create";
        let creating_checkout =
            git::create_attached_worktree(&source, &creating_path, creating_branch, None).unwrap();
        store
            .create_worktree(ManagedWorktree {
                worktree_id: creating_id.clone(),
                task_id: None,
                repository_git_dir: creating_checkout.common_dir.display().to_string(),
                worktree_path: creating_path.display().to_string(),
                state: ManagedWorktreeState::Creating,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: creating_branch.to_string(),
                    head_sha: creating_checkout.head_sha,
                }),
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();

        let IsolateOutcome::Isolated {
            worktree: removing,
            checkout: removing_checkout,
            ..
        } = worktrees
            .isolate_current(
                source.clone(),
                "thread-removing".to_string(),
                "Interrupted remove".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("isolation should create a removing fixture");
        };
        let removing_anchor = CheckoutAnchor {
            branch_name: removing_checkout.branch_name,
            head_sha: removing_checkout.head_sha,
        };
        store
            .transition_worktree(
                &removing.worktree_id,
                ManagedWorktreeState::Ready,
                ManagedWorktreeState::Removing,
                Some(removing_anchor.clone()),
                200,
            )
            .unwrap();
        git::remove_attached_worktree(
            Path::new(&removing.worktree_path),
            Path::new(&removing.repository_git_dir),
            &removing_anchor.branch_name,
        )
        .unwrap();

        let IsolateOutcome::Isolated {
            worktree: restoring,
            checkout: restoring_checkout,
            ..
        } = worktrees
            .isolate_current(
                source.clone(),
                "thread-restoring".to_string(),
                "Interrupted restore".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("isolation should create a restoring fixture");
        };
        let restoring_anchor = CheckoutAnchor {
            branch_name: restoring_checkout.branch_name,
            head_sha: restoring_checkout.head_sha,
        };
        store
            .transition_worktree(
                &restoring.worktree_id,
                ManagedWorktreeState::Ready,
                ManagedWorktreeState::Removing,
                Some(restoring_anchor.clone()),
                300,
            )
            .unwrap();
        git::remove_attached_worktree(
            Path::new(&restoring.worktree_path),
            Path::new(&restoring.repository_git_dir),
            &restoring_anchor.branch_name,
        )
        .unwrap();
        store
            .transition_worktree(
                &restoring.worktree_id,
                ManagedWorktreeState::Removing,
                ManagedWorktreeState::Archived,
                Some(restoring_anchor.clone()),
                310,
            )
            .unwrap();
        store
            .transition_worktree(
                &restoring.worktree_id,
                ManagedWorktreeState::Archived,
                ManagedWorktreeState::Restoring,
                Some(restoring_anchor.clone()),
                320,
            )
            .unwrap();
        git::restore_attached_worktree(
            Path::new(&restoring.repository_git_dir),
            Path::new(&restoring.worktree_path),
            &restoring_anchor.branch_name,
        )
        .unwrap();

        drop(worktrees);
        ManagedWorktrees::new(fs, store.clone(), managed_root).unwrap();

        assert!(store.worktree(&creating_id).unwrap().is_none());
        assert!(!creating_path.exists());
        assert_eq!(
            git_output(&source, &["branch", "--list", creating_branch]),
            ""
        );
        assert_eq!(
            store
                .worktree(&removing.worktree_id)
                .unwrap()
                .unwrap()
                .state,
            ManagedWorktreeState::Archived
        );
        assert!(!Path::new(&removing.worktree_path).exists());
        assert_eq!(
            store
                .worktree(&restoring.worktree_id)
                .unwrap()
                .unwrap()
                .state,
            ManagedWorktreeState::Ready
        );
        assert!(Path::new(&restoring.worktree_path).exists());
    }

    #[tokio::test]
    async fn startup_recovers_when_the_filesystem_mutation_did_not_happen() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);
        let fs = Arc::new(RootedFs::new(temp.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        let worktrees =
            ManagedWorktrees::new(fs.clone(), store.clone(), managed_root.clone()).unwrap();

        let IsolateOutcome::Isolated {
            worktree: removing,
            checkout: removing_checkout,
            ..
        } = worktrees
            .isolate_current(
                source.clone(),
                "thread-removing".to_string(),
                "Removal did not happen".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("isolation should create a removing fixture");
        };
        let removing_anchor = CheckoutAnchor {
            branch_name: removing_checkout.branch_name,
            head_sha: removing_checkout.head_sha,
        };
        store
            .transition_worktree(
                &removing.worktree_id,
                ManagedWorktreeState::Ready,
                ManagedWorktreeState::Removing,
                Some(removing_anchor),
                200,
            )
            .unwrap();

        let IsolateOutcome::Isolated {
            worktree: restoring,
            checkout: restoring_checkout,
            ..
        } = worktrees
            .isolate_current(
                source,
                "thread-restoring".to_string(),
                "Restore did not happen".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("isolation should create a restoring fixture");
        };
        let restoring_anchor = CheckoutAnchor {
            branch_name: restoring_checkout.branch_name,
            head_sha: restoring_checkout.head_sha,
        };
        store
            .transition_worktree(
                &restoring.worktree_id,
                ManagedWorktreeState::Ready,
                ManagedWorktreeState::Removing,
                Some(restoring_anchor.clone()),
                300,
            )
            .unwrap();
        git::remove_attached_worktree(
            Path::new(&restoring.worktree_path),
            Path::new(&restoring.repository_git_dir),
            &restoring_anchor.branch_name,
        )
        .unwrap();
        store
            .transition_worktree(
                &restoring.worktree_id,
                ManagedWorktreeState::Removing,
                ManagedWorktreeState::Archived,
                Some(restoring_anchor.clone()),
                310,
            )
            .unwrap();
        store
            .transition_worktree(
                &restoring.worktree_id,
                ManagedWorktreeState::Archived,
                ManagedWorktreeState::Restoring,
                Some(restoring_anchor),
                320,
            )
            .unwrap();
        drop(worktrees);

        ManagedWorktrees::new(fs, store.clone(), managed_root).unwrap();

        assert!(Path::new(&removing.worktree_path).exists());
        assert_eq!(
            store
                .worktree(&removing.worktree_id)
                .unwrap()
                .unwrap()
                .state,
            ManagedWorktreeState::Ready
        );
        assert!(!Path::new(&restoring.worktree_path).exists());
        assert_eq!(
            store
                .worktree(&restoring.worktree_id)
                .unwrap()
                .unwrap()
                .state,
            ManagedWorktreeState::Archived
        );
    }

    #[test]
    fn startup_keeps_an_unavailable_ready_record_without_failing() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);

        let repository = git::managed_repository(&source).unwrap();
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        fs::create_dir(&managed_root).unwrap();
        let managed_root = managed_root.canonicalize().unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        let worktree_path = managed_root.join(&worktree_id);
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-missing-ready".to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: worktree_path.display().to_string(),
                state: ManagedWorktreeState::Ready,
                checkout_anchor: None,
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();

        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root,
        )
        .unwrap();

        let record = store.worktree(&worktree_id).unwrap().unwrap();
        assert_eq!(record.state, ManagedWorktreeState::Ready);
        assert!(matches!(
            inspect_ready_worktree(&record),
            Err(WorktreeError::TargetMissing(path)) if path == worktree_path.display().to_string()
        ));
    }

    #[test]
    fn startup_preserves_a_mismatched_restoring_record_without_failing() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        initialize_repository(&source);

        let repository = git::managed_repository(&source).unwrap();
        let store = TaskStore::memory().unwrap();
        let managed_root = temp.path().join("managed");
        fs::create_dir(&managed_root).unwrap();
        let managed_root = managed_root.canonicalize().unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        let worktree_path = managed_root.join(&worktree_id);
        fs::create_dir(&worktree_path).unwrap();
        fs::write(worktree_path.join("keep.txt"), "external state\n").unwrap();
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-restoring".to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: worktree_path.display().to_string(),
                state: ManagedWorktreeState::Restoring,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "caffold/restoring".to_string(),
                    head_sha: repository.head_sha,
                }),
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();

        ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store.clone(),
            managed_root,
        )
        .unwrap();

        assert_eq!(
            store.worktree(&worktree_id).unwrap().unwrap().state,
            ManagedWorktreeState::Restoring
        );
        assert_eq!(
            fs::read_to_string(worktree_path.join("keep.txt")).unwrap(),
            "external state\n"
        );
    }

    #[test]
    fn root_must_be_inside_the_browsing_boundary() {
        let browse = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let fs = Arc::new(RootedFs::new(browse.path()).unwrap());
        let managed = outside.path().join("managed");
        assert!(matches!(
            ManagedWorktrees::new(fs, TaskStore::memory().unwrap(), managed.clone()),
            Err(ManagedWorktreeError::Fs(FsError::PathEscapesRoot))
        ));
        assert!(!managed.exists());
    }

    #[test]
    fn startup_rejects_a_record_that_claims_a_path_outside_its_owned_slot() {
        let temp = tempfile::tempdir().unwrap();
        let managed_root = temp.path().join("managed");
        fs::create_dir(&managed_root).unwrap();
        let store = TaskStore::memory().unwrap();
        let worktree_id = Uuid::new_v4().to_string();
        store
            .create_worktree(ManagedWorktree {
                worktree_id: worktree_id.clone(),
                task_id: Some("thread-1".to_string()),
                repository_git_dir: temp.path().join("repository/.git").display().to_string(),
                worktree_path: temp.path().join("not-owned").display().to_string(),
                state: ManagedWorktreeState::Ready,
                checkout_anchor: None,
                created_at_ms: 100,
                updated_at_ms: 100,
            })
            .unwrap();

        let result = ManagedWorktrees::new(
            Arc::new(RootedFs::new(temp.path()).unwrap()),
            store,
            managed_root,
        );

        assert!(matches!(
            result,
            Err(ManagedWorktreeError::UnownedPath(path))
                if path == temp.path().join("not-owned").display().to_string()
        ));
    }

    #[test]
    fn automatic_names_are_readable_and_scoped() {
        assert_eq!(
            automatic_branch_name("Review PR #42", "12345678-aaaa-bbbb-cccc-123456789000"),
            "caffold/review-pr-42-12345678"
        );
        assert_eq!(
            automatic_branch_name("한글 작업", "12345678-aaaa-bbbb-cccc-123456789000"),
            "caffold/task-12345678"
        );
        let long = automatic_branch_name(
            "This name has a deliberately extraordinarily long first segment",
            "12345678-aaaa-bbbb-cccc-123456789000",
        );
        assert!(long.len() <= "caffold/".len() + 48 + 1 + 8);
        assert!(long.ends_with("-12345678"));
    }

    #[test]
    fn normalizes_dot_segments_in_owned_paths() {
        assert_eq!(
            normalize_absolute_path(Path::new("/managed/./one/../two")),
            PathBuf::from("/managed/two")
        );
    }

    fn initialize_repository(path: &Path) {
        git(path, &["init"]);
        git(path, &["config", "user.email", "test@example.com"]);
        git(path, &["config", "user.name", "Caffold Test"]);
        fs::write(path.join("README.md"), "initial\n").unwrap();
        git(path, &["add", "README.md"]);
        git(path, &["commit", "-m", "Initial"]);
    }

    fn protect_transfer_snapshot(source: &Path, worktree_id: &str) {
        git(
            source,
            &[
                "stash",
                "push",
                "--include-untracked",
                "-m",
                &format!("caffold-transfer:{worktree_id}"),
            ],
        );
        let snapshot = git_output(source, &["rev-parse", "--verify", "refs/stash"]);
        git(
            source,
            &[
                "update-ref",
                &format!("refs/caffold/transfers/{worktree_id}"),
                &snapshot,
            ],
        );
        git(source, &["stash", "drop", "stash@{0}"]);
    }

    fn git(path: &Path, args: &[&str]) {
        let output = Command::new("git")
            .arg("-C")
            .arg(path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn git_output(path: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .arg("-C")
            .arg(path)
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success());
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    fn git_is_available() -> bool {
        Command::new("git")
            .arg("--version")
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    }
}
