mod schema;
mod storage_format;
mod v10_to_v11;
mod v11_to_v12;
mod v12_to_v13;
mod v13_to_v14;
mod v14_to_v15;
mod v15_to_v16;
mod v16_to_v17;
mod v17_to_v18;
mod v18_to_v19;
mod v19_to_v20;
mod v20_to_v21;
mod v21_to_v22;
mod v22_to_v23;
mod v23_to_v24;
mod v24_to_v25;
mod v5_to_v6;
mod v6_to_v7;
mod v7_to_v8;
mod v8_to_v9;
mod v9_to_v10;

use chrono::{NaiveDateTime, Utc};
use gluesql::{
    core::{
        query_builder::{Execute, begin, commit, rollback},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, RedbStorage},
};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};
use uuid::Uuid;

use super::{
    Result, TaskStoreError, bot_schedule, bot_schedule_run, bot_task_subscription, managed_bot,
    managed_section, managed_task, managed_worktree, note, note_content_change, note_directory,
    push_installation, push_vapid_key, schema_migration,
};

const LATEST_SCHEMA_VERSION: i64 = 25;
const OLDEST_SUPPORTED_SCHEMA_VERSION: i64 = 5;
const LEGACY_ARCHIVED_THREADS_TABLE: &str = "archived_threads";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct MigrationReport {
    pub migrated_tables: usize,
    pub unchanged_tables: usize,
    pub rewritten_rows: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DetectedSchemaVersion {
    Fresh,
    V5,
    V6,
    V7,
    V8,
    V9,
    V10,
    V11,
    V12,
    V13,
    V14,
    V15,
    V16,
    V17,
    V18,
    V19,
    V20,
    V21,
    V22,
    V23,
    V24,
    V25,
    UnsupportedOlder(i64),
    UnsupportedNewer(i64),
}

/// Upgrades an existing database to the latest schema.
///
/// Every supported schema is migrated in a disposable staged copy that
/// replaces the source only after final validation. Older GlueSQL formats
/// must be converted on the copy before the application schema can be read.
pub(crate) fn migrate_to_latest(path: &Path) -> Result<()> {
    if !path.exists() {
        return Err(TaskStoreError::MigrationPathMissing(
            path.display().to_string(),
        ));
    }
    if !path.is_file() {
        return Err(TaskStoreError::MigrationPathNotFile(
            path.display().to_string(),
        ));
    }

    let detected = match detect_redb_schema(path) {
        Err(error) if storage_format::migration_required(&error) => {
            return storage_format::migrate(path);
        }
        result => result?,
    };
    match detected {
        DetectedSchemaVersion::Fresh | DetectedSchemaVersion::V25 => Ok(()),
        DetectedSchemaVersion::V5 => prepare_v5(path),
        DetectedSchemaVersion::V6 => prepare_v6(path),
        DetectedSchemaVersion::V7 => prepare_v7(path),
        DetectedSchemaVersion::V8 => prepare_v8(path),
        DetectedSchemaVersion::V9 => prepare_v9(path),
        DetectedSchemaVersion::V10 => prepare_v10(path),
        DetectedSchemaVersion::V11 => prepare_v11(path),
        DetectedSchemaVersion::V12 => prepare_v12(path),
        DetectedSchemaVersion::V13 => prepare_v13(path),
        DetectedSchemaVersion::V14 => prepare_v14(path),
        DetectedSchemaVersion::V15 => prepare_v15(path),
        DetectedSchemaVersion::V16 => prepare_v16(path),
        DetectedSchemaVersion::V17 => prepare_v17(path),
        DetectedSchemaVersion::V18 => prepare_v18(path),
        DetectedSchemaVersion::V19 => prepare_v19(path),
        DetectedSchemaVersion::V20 => prepare_v20(path),
        DetectedSchemaVersion::V21 => prepare_v21(path),
        DetectedSchemaVersion::V22 => prepare_v22(path),
        DetectedSchemaVersion::V23 => prepare_v23(path),
        DetectedSchemaVersion::V24 => prepare_v24(path),
        DetectedSchemaVersion::UnsupportedOlder(found) => {
            Err(TaskStoreError::UnsupportedOlderSchemaVersion {
                found,
                path: path.display().to_string(),
            })
        }
        DetectedSchemaVersion::UnsupportedNewer(version) => {
            Err(TaskStoreError::UnsupportedNewerSchemaVersion {
                found: version,
                supported: LATEST_SCHEMA_VERSION,
            })
        }
    }
}

fn prepare_v5(path: &Path) -> Result<()> {
    prepare_v5_with_validation(path, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v5_with_validation<F>(path: &Path, validate_staged: F) -> Result<()>
where
    F: FnOnce(&Path) -> Result<()>,
{
    prepare_supported_with_validation(path, DetectedSchemaVersion::V5, validate_staged)
}

fn prepare_v6(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V6, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v7(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V7, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v8(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V8, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v9(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V9, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v10(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V10, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v11(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V11, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v12(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V12, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v13(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V13, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v14(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V14, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v15(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V15, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v16(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V16, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v17(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V17, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v18(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V18, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v19(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V19, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v20(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V20, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v21(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V21, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v22(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V22, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v23(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V23, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_v24(path: &Path) -> Result<()> {
    prepare_supported_with_validation(path, DetectedSchemaVersion::V24, |staged_path| {
        if detect_redb_schema(staged_path)? != DetectedSchemaVersion::V25 {
            return Err(TaskStoreError::IncompleteSchema);
        }
        Ok(())
    })
}

fn prepare_supported_with_validation<F>(
    path: &Path,
    detected: DetectedSchemaVersion,
    validate_staged: F,
) -> Result<()>
where
    F: FnOnce(&Path) -> Result<()>,
{
    let staged = StagedDatabase::new(path);
    std::fs::copy(path, staged.path())?;
    migrate_staged_schema(&staged, detected)?;
    validate_staged(staged.path())?;
    staged.publish(path)
}

fn migrate_staged_schema(staged: &StagedDatabase, detected: DetectedSchemaVersion) -> Result<()> {
    match detected {
        DetectedSchemaVersion::V5 => {
            v5_to_v6::migrate(staged.path())?;
            v6_to_v7::migrate(staged.path())?;
            v7_to_v8::migrate(staged.path())?;
            v8_to_v9::migrate(staged.path())?;
            v9_to_v10::migrate(staged.path())?;
            v10_to_v11::migrate(staged.path())?;
            v11_to_v12::migrate(staged.path())?;
            v12_to_v13::migrate(staged.path())?;
            v13_to_v14::migrate(staged.path())?;
            v14_to_v15::migrate(staged.path())?;
            v15_to_v16::migrate(staged.path())?;
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V6 => {
            v6_to_v7::migrate(staged.path())?;
            v7_to_v8::migrate(staged.path())?;
            v8_to_v9::migrate(staged.path())?;
            v9_to_v10::migrate(staged.path())?;
            v10_to_v11::migrate(staged.path())?;
            v11_to_v12::migrate(staged.path())?;
            v12_to_v13::migrate(staged.path())?;
            v13_to_v14::migrate(staged.path())?;
            v14_to_v15::migrate(staged.path())?;
            v15_to_v16::migrate(staged.path())?;
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V7 => {
            v7_to_v8::migrate(staged.path())?;
            v8_to_v9::migrate(staged.path())?;
            v9_to_v10::migrate(staged.path())?;
            v10_to_v11::migrate(staged.path())?;
            v11_to_v12::migrate(staged.path())?;
            v12_to_v13::migrate(staged.path())?;
            v13_to_v14::migrate(staged.path())?;
            v14_to_v15::migrate(staged.path())?;
            v15_to_v16::migrate(staged.path())?;
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V8 => {
            v8_to_v9::migrate(staged.path())?;
            v9_to_v10::migrate(staged.path())?;
            v10_to_v11::migrate(staged.path())?;
            v11_to_v12::migrate(staged.path())?;
            v12_to_v13::migrate(staged.path())?;
            v13_to_v14::migrate(staged.path())?;
            v14_to_v15::migrate(staged.path())?;
            v15_to_v16::migrate(staged.path())?;
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V9 => {
            v9_to_v10::migrate(staged.path())?;
            v10_to_v11::migrate(staged.path())?;
            v11_to_v12::migrate(staged.path())?;
            v12_to_v13::migrate(staged.path())?;
            v13_to_v14::migrate(staged.path())?;
            v14_to_v15::migrate(staged.path())?;
            v15_to_v16::migrate(staged.path())?;
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V10 => {
            v10_to_v11::migrate(staged.path())?;
            v11_to_v12::migrate(staged.path())?;
            v12_to_v13::migrate(staged.path())?;
            v13_to_v14::migrate(staged.path())?;
            v14_to_v15::migrate(staged.path())?;
            v15_to_v16::migrate(staged.path())?;
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V11 => {
            v11_to_v12::migrate(staged.path())?;
            v12_to_v13::migrate(staged.path())?;
            v13_to_v14::migrate(staged.path())?;
            v14_to_v15::migrate(staged.path())?;
            v15_to_v16::migrate(staged.path())?;
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V12 => {
            v12_to_v13::migrate(staged.path())?;
            v13_to_v14::migrate(staged.path())?;
            v14_to_v15::migrate(staged.path())?;
            v15_to_v16::migrate(staged.path())?;
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V13 => {
            v13_to_v14::migrate(staged.path())?;
            v14_to_v15::migrate(staged.path())?;
            v15_to_v16::migrate(staged.path())?;
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V14 => {
            v14_to_v15::migrate(staged.path())?;
            v15_to_v16::migrate(staged.path())?;
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V15 => {
            v15_to_v16::migrate(staged.path())?;
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V16 => {
            v16_to_v17::migrate(staged.path())?;
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V17 => {
            v17_to_v18::migrate(staged.path())?;
        }
        DetectedSchemaVersion::V24 => return v24_to_v25::migrate(staged.path()).map(|_| ()),
        DetectedSchemaVersion::V23 => {
            v23_to_v24::migrate(staged.path())?;
            return v24_to_v25::migrate(staged.path()).map(|_| ());
        }
        DetectedSchemaVersion::V22 => {}
        DetectedSchemaVersion::V21 => {}
        DetectedSchemaVersion::V18 => {}
        DetectedSchemaVersion::V19 | DetectedSchemaVersion::V20 => {}
        _ => return Err(TaskStoreError::IncompleteSchema),
    }
    if !matches!(
        detected,
        DetectedSchemaVersion::V21 | DetectedSchemaVersion::V22
    ) {
        if !matches!(
            detected,
            DetectedSchemaVersion::V19 | DetectedSchemaVersion::V20
        ) {
            v18_to_v19::migrate(staged.path())?;
        }
        if detected != DetectedSchemaVersion::V20 {
            v19_to_v20::migrate(staged.path())?;
        }
        v20_to_v21::migrate(staged.path())?;
    }
    if detected != DetectedSchemaVersion::V22 {
        v21_to_v22::migrate(staged.path())?;
    }
    v22_to_v23::migrate(staged.path())?;
    v23_to_v24::migrate(staged.path())?;
    v24_to_v25::migrate(staged.path())?;
    Ok(())
}

struct StagedDatabase {
    path: PathBuf,
    published: bool,
}

impl StagedDatabase {
    fn new(target: &Path) -> Self {
        let filename = target
            .file_name()
            .and_then(|filename| filename.to_str())
            .unwrap_or("caffold.redb");
        let path = target.with_file_name(format!(".{filename}.migration-{}", Uuid::new_v4()));
        Self {
            path,
            published: false,
        }
    }

    fn path(&self) -> &Path {
        &self.path
    }

    fn publish(mut self, target: &Path) -> Result<()> {
        let permissions = std::fs::metadata(target)?.permissions();
        std::fs::set_permissions(&self.path, permissions)?;
        std::fs::rename(&self.path, target)?;
        self.published = true;
        Ok(())
    }
}

impl Drop for StagedDatabase {
    fn drop(&mut self) {
        if !self.published {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

pub(super) fn initialize_memory<S>(glue: &mut Glue<S>) -> Result<()>
where
    S: GStore + GStoreMut + Planner,
{
    create_latest_schema(glue, Utc::now().naive_utc())
}

pub(super) fn initialize_redb(glue: &mut Glue<RedbStorage>, path: &Path) -> Result<()> {
    begin().execute(glue)?;
    let result = match detect_schema(glue) {
        Ok(DetectedSchemaVersion::Fresh) => create_latest_schema(glue, Utc::now().naive_utc()),
        Ok(DetectedSchemaVersion::V25) => Ok(()),
        Ok(DetectedSchemaVersion::V24) => Err(TaskStoreError::MigrationRequired(24)),
        Ok(DetectedSchemaVersion::V23) => Err(TaskStoreError::MigrationRequired(23)),
        Ok(DetectedSchemaVersion::V22) => Err(TaskStoreError::MigrationRequired(22)),
        Ok(DetectedSchemaVersion::V21) => Err(TaskStoreError::MigrationRequired(21)),
        Ok(DetectedSchemaVersion::V20) => Err(TaskStoreError::MigrationRequired(20)),
        Ok(DetectedSchemaVersion::V19) => Err(TaskStoreError::MigrationRequired(19)),
        Ok(DetectedSchemaVersion::V18) => Err(TaskStoreError::MigrationRequired(18)),
        Ok(DetectedSchemaVersion::V17) => Err(TaskStoreError::MigrationRequired(17)),
        Ok(DetectedSchemaVersion::V16) => Err(TaskStoreError::MigrationRequired(16)),
        Ok(DetectedSchemaVersion::V15) => Err(TaskStoreError::MigrationRequired(15)),
        Ok(DetectedSchemaVersion::V14) => Err(TaskStoreError::MigrationRequired(14)),
        Ok(DetectedSchemaVersion::V13) => Err(TaskStoreError::MigrationRequired(13)),
        Ok(DetectedSchemaVersion::V12) => Err(TaskStoreError::MigrationRequired(12)),
        Ok(DetectedSchemaVersion::V11) => Err(TaskStoreError::MigrationRequired(11)),
        Ok(DetectedSchemaVersion::V10) => Err(TaskStoreError::MigrationRequired(10)),
        Ok(DetectedSchemaVersion::V9) => Err(TaskStoreError::MigrationRequired(9)),
        Ok(DetectedSchemaVersion::V8) => Err(TaskStoreError::MigrationRequired(8)),
        Ok(DetectedSchemaVersion::V7) => Err(TaskStoreError::MigrationRequired(7)),
        Ok(DetectedSchemaVersion::V6) => Err(TaskStoreError::MigrationRequired(6)),
        Ok(DetectedSchemaVersion::V5) => Err(TaskStoreError::MigrationRequired(5)),
        Ok(DetectedSchemaVersion::UnsupportedOlder(found)) => {
            Err(TaskStoreError::UnsupportedOlderSchemaVersion {
                found,
                path: path.display().to_string(),
            })
        }
        Ok(DetectedSchemaVersion::UnsupportedNewer(version)) => {
            Err(TaskStoreError::UnsupportedNewerSchemaVersion {
                found: version,
                supported: LATEST_SCHEMA_VERSION,
            })
        }
        Err(error) => Err(error),
    };

    match result {
        Ok(()) => {
            commit().execute(glue)?;
            Ok(())
        }
        Err(error) => {
            let _ = rollback().execute(glue);
            Err(error)
        }
    }
}

pub(super) fn create_latest_schema<S>(glue: &mut Glue<S>, applied_at: NaiveDateTime) -> Result<()>
where
    S: GStore + GStoreMut + Planner,
{
    managed_task::create_table(glue)?;
    managed_bot::create_table(glue)?;
    bot_task_subscription::create_table(glue)?;
    super::bot_box::create_table(glue)?;
    super::bot_list::create_table(glue)?;
    super::bot_issue::create_table(glue)?;
    super::bot_label::create_table(glue)?;
    super::bot_issue_label::create_table(glue)?;
    super::bot_issue_edge::create_table(glue)?;
    bot_schedule::create_table(glue)?;
    bot_schedule_run::create_table(glue)?;
    managed_section::create_table(glue)?;
    managed_worktree::create_table(glue)?;
    push_installation::create_table(glue)?;
    push_vapid_key::create_table(glue)?;
    note_directory::create_table(glue)?;
    note::create_table(glue)?;
    note_content_change::create_table(glue)?;
    schema_migration::create_table(glue)?;
    for version in 1..=LATEST_SCHEMA_VERSION {
        schema_migration::record(glue, version, applied_at)?;
    }
    Ok(())
}

fn detect_redb_schema(path: &Path) -> Result<DetectedSchemaVersion> {
    let storage = RedbStorage::new(path)?;
    let mut glue = Glue::new(storage);
    begin().execute(&mut glue)?;
    let detected = detect_schema(&mut glue);
    let rollback_result = rollback().execute(&mut glue);
    match (detected, rollback_result) {
        (Ok(version), Ok(_)) => Ok(version),
        (Err(error), _) => Err(error),
        (Ok(_), Err(error)) => Err(error.into()),
    }
}

fn detect_schema<S>(glue: &mut Glue<S>) -> Result<DetectedSchemaVersion>
where
    S: GStore + GStoreMut + Planner,
{
    let table_names = glue
        .storage
        .fetch_all_schemas()?
        .into_iter()
        .map(|schema| schema.table_name)
        .collect::<BTreeSet<_>>();
    let known_names = BTreeSet::from([
        schema::v5::MANAGED_THREADS_TABLE.to_string(),
        schema::v18::MANAGED_TASKS_TABLE.to_string(),
        schema::v5::MANAGED_WORKTREES_TABLE.to_string(),
        schema::v5::PUSH_INSTALLATIONS_TABLE.to_string(),
        schema::v5::PUSH_VAPID_KEYS_TABLE.to_string(),
        schema::v8::MANAGED_SECTIONS_TABLE.to_string(),
        schema::v11::NOTE_DIRECTORIES_TABLE.to_string(),
        schema::v11::NOTES_TABLE.to_string(),
        schema::v19::NOTE_CONTENT_CHANGES_TABLE.to_string(),
        schema::v20::MANAGED_BOTS_TABLE.to_string(),
        schema::v24::BOX_TABLE.to_string(),
        schema::v25::LIST_TABLE.to_string(),
        schema::v23::ISSUE_TABLE.to_string(),
        schema::v23::LABEL_TABLE.to_string(),
        schema::v23::ISSUE_LABEL_TABLE.to_string(),
        schema::v23::ISSUE_EDGE_TABLE.to_string(),
        schema::v22::SCHEDULES_TABLE.to_string(),
        schema::v22::RUNS_TABLE.to_string(),
        schema::v21::SUBSCRIPTIONS_TABLE.to_string(),
        LEGACY_ARCHIVED_THREADS_TABLE.to_string(),
        schema_migration::TABLE_NAME.to_string(),
    ]);
    if let Some(unexpected) = table_names.difference(&known_names).next() {
        return Err(TaskStoreError::UnexpectedSchemaTable(unexpected.clone()));
    }

    let has_managed = table_names.contains(schema::v5::MANAGED_THREADS_TABLE);
    let has_tasks = table_names.contains(schema::v18::MANAGED_TASKS_TABLE);
    let has_worktrees = table_names.contains(schema::v5::MANAGED_WORKTREES_TABLE);
    let has_push_installations = table_names.contains(schema::v5::PUSH_INSTALLATIONS_TABLE);
    let has_push_vapid_keys = table_names.contains(schema::v5::PUSH_VAPID_KEYS_TABLE);
    let has_managed_sections = table_names.contains(schema::v8::MANAGED_SECTIONS_TABLE);
    let has_notes_tree = table_names.contains(schema::v11::NOTE_DIRECTORIES_TABLE)
        || table_names.contains(schema::v11::NOTES_TABLE);
    let has_legacy_archived = table_names.contains(LEGACY_ARCHIVED_THREADS_TABLE);
    let has_migrations = table_names.contains(schema_migration::TABLE_NAME);

    if !has_migrations {
        if has_tasks
            || table_names.contains(schema::v24::BOX_TABLE)
            || table_names.contains(schema::v25::LIST_TABLE)
            || table_names.contains(schema::v23::ISSUE_TABLE)
            || table_names.contains(schema::v23::LABEL_TABLE)
            || table_names.contains(schema::v23::ISSUE_LABEL_TABLE)
            || table_names.contains(schema::v23::ISSUE_EDGE_TABLE)
            || table_names.contains(schema::v22::SCHEDULES_TABLE)
            || table_names.contains(schema::v22::RUNS_TABLE)
            || table_names.contains(schema::v21::SUBSCRIPTIONS_TABLE)
            || table_names.contains(schema::v20::MANAGED_BOTS_TABLE)
            || table_names.contains(schema::v19::NOTE_CONTENT_CHANGES_TABLE)
        {
            return Err(TaskStoreError::IncompleteSchema);
        }
        return match (
            has_managed,
            has_worktrees,
            has_push_installations,
            has_push_vapid_keys,
            has_managed_sections,
            has_notes_tree,
            has_legacy_archived,
        ) {
            (false, false, false, false, false, false, false) => Ok(DetectedSchemaVersion::Fresh),
            (true, false, false, false, false, false, _) => {
                Ok(DetectedSchemaVersion::UnsupportedOlder(0))
            }
            _ => Err(TaskStoreError::IncompleteSchema),
        };
    }

    if has_managed == has_tasks || has_legacy_archived {
        return Err(TaskStoreError::IncompleteSchema);
    }
    schema_migration::validate_table(glue)?;
    let version = schema_migration::current_version(glue)?;
    match version {
        version if version < OLDEST_SUPPORTED_SCHEMA_VERSION => {
            Ok(DetectedSchemaVersion::UnsupportedOlder(version))
        }
        5 => {
            schema::v5::validate(glue)?;
            Ok(DetectedSchemaVersion::V5)
        }
        6 => {
            schema::v6::validate(glue)?;
            Ok(DetectedSchemaVersion::V6)
        }
        7 => {
            schema::v7::validate(glue)?;
            Ok(DetectedSchemaVersion::V7)
        }
        8 => {
            schema::v8::validate(glue)?;
            Ok(DetectedSchemaVersion::V8)
        }
        9 => {
            schema::v9::validate(glue)?;
            Ok(DetectedSchemaVersion::V9)
        }
        10 => {
            schema::v10::validate(glue)?;
            Ok(DetectedSchemaVersion::V10)
        }
        11 => {
            schema::v11::validate(glue)?;
            Ok(DetectedSchemaVersion::V11)
        }
        12 => {
            schema::v12::validate(glue)?;
            Ok(DetectedSchemaVersion::V12)
        }
        13 => {
            schema::v13::validate(glue)?;
            Ok(DetectedSchemaVersion::V13)
        }
        14 => {
            schema::v14::validate(glue)?;
            Ok(DetectedSchemaVersion::V14)
        }
        15 => {
            schema::v15::validate(glue)?;
            Ok(DetectedSchemaVersion::V15)
        }
        16 => {
            schema::v16::validate(glue)?;
            Ok(DetectedSchemaVersion::V16)
        }
        17 => {
            schema::v17::validate(glue)?;
            Ok(DetectedSchemaVersion::V17)
        }
        18 => {
            schema::v18::validate(glue)?;
            Ok(DetectedSchemaVersion::V18)
        }
        19 => {
            schema::v19::validate(glue)?;
            Ok(DetectedSchemaVersion::V19)
        }
        20 => {
            schema::v20::validate(glue)?;
            Ok(DetectedSchemaVersion::V20)
        }
        21 => {
            schema::v21::validate(glue)?;
            Ok(DetectedSchemaVersion::V21)
        }
        22 => {
            schema::v22::validate(glue)?;
            Ok(DetectedSchemaVersion::V22)
        }
        23 => {
            schema::v23::validate(glue)?;
            Ok(DetectedSchemaVersion::V23)
        }
        24 => {
            schema::v24::validate(glue)?;
            Ok(DetectedSchemaVersion::V24)
        }
        LATEST_SCHEMA_VERSION => {
            schema::v25::validate(glue)?;
            Ok(DetectedSchemaVersion::V25)
        }
        version => Ok(DetectedSchemaVersion::UnsupportedNewer(version)),
    }
}

#[cfg(test)]
mod tests {
    use chrono::NaiveDateTime;
    use gluesql::{
        core::query_builder::{Execute, col, null, table, text},
        prelude::MemoryStorage,
    };

    use super::*;
    use crate::task_store::TaskStore;

    fn timestamp(milliseconds: i64) -> NaiveDateTime {
        chrono::DateTime::from_timestamp_millis(milliseconds)
            .unwrap()
            .naive_utc()
    }

    fn write_v5(path: &Path) {
        let mut glue = Glue::new(RedbStorage::new(path).unwrap());
        schema::v5::create(&mut glue, timestamp(1)).unwrap();
    }

    fn write_v6(path: &Path) {
        write_v5(path);
        v5_to_v6::migrate(path).unwrap();
    }

    pub(super) fn write_v7(path: &Path) {
        write_v6(path);
        v6_to_v7::migrate(path).unwrap();
    }

    pub(super) fn write_v8(path: &Path) {
        write_v7(path);
        v7_to_v8::migrate(path).unwrap();
    }

    pub(super) fn write_v9(path: &Path) {
        write_v8(path);
        v8_to_v9::migrate(path).unwrap();
    }

    pub(super) fn write_v10(path: &Path) {
        write_v9(path);
        v9_to_v10::migrate(path).unwrap();
    }

    pub(super) fn write_v11(path: &Path) {
        write_v10(path);
        v10_to_v11::migrate(path).unwrap();
    }

    pub(super) fn write_v12(path: &Path) {
        write_v11(path);
        v11_to_v12::migrate(path).unwrap();
    }

    pub(super) fn write_v13(path: &Path) {
        write_v12(path);
        v12_to_v13::migrate(path).unwrap();
    }

    pub(super) fn write_v14(path: &Path) {
        write_v13(path);
        v13_to_v14::migrate(path).unwrap();
    }

    pub(super) fn write_v15(path: &Path) {
        write_v14(path);
        v14_to_v15::migrate(path).unwrap();
    }

    pub(super) fn write_v16(path: &Path) {
        write_v15(path);
        v15_to_v16::migrate(path).unwrap();
    }

    pub(super) fn write_v17(path: &Path) {
        write_v16(path);
        v16_to_v17::migrate(path).unwrap();
    }

    pub(super) fn write_v18(path: &Path) {
        write_v17(path);
        v17_to_v18::migrate(path).unwrap();
    }

    pub(super) fn write_v19(path: &Path) {
        write_v18(path);
        v18_to_v19::migrate(path).unwrap();
    }

    pub(super) fn write_v20(path: &Path) {
        write_v19(path);
        v19_to_v20::migrate(path).unwrap();
    }

    pub(super) fn write_v21(path: &Path) {
        write_v20(path);
        v20_to_v21::migrate(path).unwrap();
    }

    pub(super) fn write_v22(path: &Path) {
        write_v21(path);
        v21_to_v22::migrate(path).unwrap();
    }

    pub(super) fn write_v23(path: &Path) {
        write_v22(path);
        v22_to_v23::migrate(path).unwrap();
    }

    pub(super) fn write_v24(path: &Path) {
        write_v23(path);
        v23_to_v24::migrate(path).unwrap();
    }

    #[test]
    fn fresh_stores_initialize_directly_as_v25() {
        let mut memory = Glue::new(MemoryStorage::default());
        initialize_memory(&mut memory).unwrap();
        assert_eq!(
            detect_schema(&mut memory).unwrap(),
            DetectedSchemaVersion::V25
        );

        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("fresh.redb");
        drop(RedbStorage::new(&path).unwrap());
        migrate_to_latest(&path).unwrap();
        drop(TaskStore::redb(&path).unwrap());
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V25
        );
    }

    #[test]
    fn fresh_bot_rows_require_distinct_conversation_and_bot_ids() {
        let mut glue = Glue::new(MemoryStorage::default());
        initialize_memory(&mut glue).unwrap();
        assert!(
            glue.execute("INSERT INTO managed_bots (bot_id, position) VALUES ('missing', 1)")
                .is_err()
        );
        glue.execute("INSERT INTO managed_bots VALUES ('bot', 'conversation', 0)")
            .unwrap();
        let original = glue.execute("SELECT * FROM managed_bots").unwrap();
        assert!(
            glue.execute("INSERT INTO managed_bots VALUES ('bot', 'other', 1)")
                .is_err()
        );
        assert_eq!(
            glue.execute("SELECT * FROM managed_bots").unwrap(),
            original
        );
        assert!(
            glue.execute("INSERT INTO managed_bots VALUES ('other', 'conversation', 1)")
                .is_err()
        );
        assert_eq!(
            glue.execute("SELECT * FROM managed_bots").unwrap(),
            original
        );
    }

    #[test]
    fn every_supported_schema_path_converges_on_v25() {
        type SchemaWriter = (&'static str, fn(&Path));

        let temp = tempfile::tempdir().unwrap();
        let writers: [SchemaWriter; 20] = [
            ("v5", write_v5),
            ("v6", write_v6),
            ("v7", write_v7),
            ("v8", write_v8),
            ("v9", write_v9),
            ("v10", write_v10),
            ("v11", write_v11),
            ("v12", write_v12),
            ("v13", write_v13),
            ("v14", write_v14),
            ("v15", write_v15),
            ("v16", write_v16),
            ("v17", write_v17),
            ("v18", write_v18),
            ("v19", write_v19),
            ("v20", write_v20),
            ("v21", write_v21),
            ("v22", write_v22),
            ("v23", write_v23),
            ("v24", write_v24),
        ];
        for (name, write) in writers {
            let path = temp.path().join(format!("{name}.redb"));
            write(&path);
            migrate_to_latest(&path).unwrap();
            assert_eq!(
                detect_redb_schema(&path).unwrap(),
                DetectedSchemaVersion::V25
            );
            migrate_to_latest(&path).unwrap();
        }
    }

    #[test]
    fn a_supported_older_store_opens_only_after_migration() {
        type SchemaWriter = (i64, fn(&Path));

        let temp = tempfile::tempdir().unwrap();
        let writers: [SchemaWriter; 20] = [
            (5, write_v5),
            (6, write_v6),
            (7, write_v7),
            (8, write_v8),
            (9, write_v9),
            (10, write_v10),
            (11, write_v11),
            (12, write_v12),
            (13, write_v13),
            (14, write_v14),
            (15, write_v15),
            (16, write_v16),
            (17, write_v17),
            (18, write_v18),
            (19, write_v19),
            (20, write_v20),
            (21, write_v21),
            (22, write_v22),
            (23, write_v23),
            (24, write_v24),
        ];
        for (version, write) in writers {
            let path = temp.path().join(format!("v{version}.redb"));
            write(&path);
            let before = std::fs::read(&path).unwrap();

            assert!(matches!(
                TaskStore::redb(&path),
                Err(TaskStoreError::MigrationRequired(found)) if found == version
            ));
            assert_eq!(std::fs::read(&path).unwrap(), before);
        }
    }

    #[test]
    fn schemas_older_than_v5_are_refused_without_staging_or_touching_the_source() {
        type OlderSchema = (i64, &'static [&'static str]);

        let temp = tempfile::tempdir().unwrap();
        let schemas: [OlderSchema; 6] = [
            (0, &["managed_threads"]),
            (0, &["managed_threads", LEGACY_ARCHIVED_THREADS_TABLE]),
            (1, &["managed_threads"]),
            (2, &["managed_threads"]),
            (3, &["managed_threads"]),
            (4, &["managed_threads"]),
        ];
        for (index, (version, table_names)) in schemas.into_iter().enumerate() {
            let directory = temp.path().join(index.to_string());
            std::fs::create_dir(&directory).unwrap();
            let path = directory.join("caffold.redb");
            {
                let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
                for table_name in table_names {
                    table(table_name)
                        .create_table()
                        .add_column("thread_id TEXT PRIMARY KEY")
                        .execute(&mut glue)
                        .unwrap();
                }
                if version > 0 {
                    schema_migration::create_table(&mut glue).unwrap();
                    for recorded in 1..=version {
                        schema_migration::record(&mut glue, recorded, timestamp(recorded)).unwrap();
                    }
                }
            }
            let before = std::fs::read(&path).unwrap();
            let expected_path = path.display().to_string();

            assert!(matches!(
                migrate_to_latest(&path),
                Err(TaskStoreError::UnsupportedOlderSchemaVersion { found, path: reported })
                    if found == version && reported == expected_path
            ));
            assert!(matches!(
                TaskStore::redb(&path),
                Err(TaskStoreError::UnsupportedOlderSchemaVersion { found, path: reported })
                    if found == version && reported == expected_path
            ));
            assert_eq!(std::fs::read(&path).unwrap(), before);
            assert_eq!(
                std::fs::read_dir(&directory)
                    .unwrap()
                    .map(|entry| entry.unwrap().file_name())
                    .collect::<Vec<_>>(),
                vec![path.file_name().unwrap()]
            );
        }
    }

    #[test]
    fn supported_final_validation_failures_preserve_source_and_remove_staged_database() {
        type SupportedSchema = (&'static str, fn(&Path), DetectedSchemaVersion);
        let schemas: [SupportedSchema; 20] = [
            ("v5", write_v5, DetectedSchemaVersion::V5),
            ("v6", write_v6, DetectedSchemaVersion::V6),
            ("v7", write_v7, DetectedSchemaVersion::V7),
            ("v8", write_v8, DetectedSchemaVersion::V8),
            ("v9", write_v9, DetectedSchemaVersion::V9),
            ("v10", write_v10, DetectedSchemaVersion::V10),
            ("v11", write_v11, DetectedSchemaVersion::V11),
            ("v12", write_v12, DetectedSchemaVersion::V12),
            ("v13", write_v13, DetectedSchemaVersion::V13),
            ("v14", write_v14, DetectedSchemaVersion::V14),
            ("v15", write_v15, DetectedSchemaVersion::V15),
            ("v16", write_v16, DetectedSchemaVersion::V16),
            ("v17", write_v17, DetectedSchemaVersion::V17),
            ("v18", write_v18, DetectedSchemaVersion::V18),
            ("v19", write_v19, DetectedSchemaVersion::V19),
            ("v20", write_v20, DetectedSchemaVersion::V20),
            ("v21", write_v21, DetectedSchemaVersion::V21),
            ("v22", write_v22, DetectedSchemaVersion::V22),
            ("v23", write_v23, DetectedSchemaVersion::V23),
            ("v24", write_v24, DetectedSchemaVersion::V24),
        ];
        for (name, write, detected) in schemas {
            let temp = tempfile::tempdir().unwrap();
            let path = temp.path().join(format!("{name}.redb"));
            write(&path);
            let before = std::fs::read(&path).unwrap();

            assert!(matches!(
                prepare_supported_with_validation(&path, detected, |staged_path| {
                    assert_eq!(
                        detect_redb_schema(staged_path).unwrap(),
                        DetectedSchemaVersion::V25
                    );
                    Err(TaskStoreError::IncompleteSchema)
                }),
                Err(TaskStoreError::IncompleteSchema)
            ));

            assert_eq!(detect_redb_schema(&path).unwrap(), detected);
            assert_eq!(std::fs::read(&path).unwrap(), before);
            let filenames = std::fs::read_dir(temp.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<Vec<_>>();
            assert_eq!(filenames, vec![path.file_name().unwrap()]);
        }
    }

    #[test]
    fn v6_intermediate_failure_preserves_source_and_removes_staged_database() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("v6.redb");
        write_v6(&path);
        {
            let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
            table(schema::v6::MANAGED_SECTIONS_TABLE)
                .insert()
                .columns(vec!["section_id", "logical_path"])
                .values(vec![vec![text("section"), text("Workspace/section")]])
                .execute(&mut glue)
                .unwrap();
            table(schema::v6::MANAGED_SECTIONS_TABLE)
                .update()
                .filter(col("section_id").eq(text("section")))
                .set("logical_path", null())
                .execute(&mut glue)
                .unwrap();
        }
        let before = std::fs::read(&path).unwrap();

        assert!(migrate_to_latest(&path).is_err());

        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V6
        );
        assert_eq!(std::fs::read(&path).unwrap(), before);
        let filenames = std::fs::read_dir(temp.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect::<Vec<_>>();
        assert_eq!(filenames, vec![path.file_name().unwrap()]);
    }

    #[test]
    fn rejects_a_partial_task_table_rename_without_publishing_it() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("partial.redb");
        write_v17(&path);
        {
            let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
            table("managed_tasks")
                .create_table()
                .add_column("task_id TEXT PRIMARY KEY")
                .execute(&mut glue)
                .unwrap();
        }
        let before = std::fs::read(&path).unwrap();

        assert!(matches!(
            migrate_to_latest(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_history_table_alone_is_not_a_fresh_database() {
        let mut glue = Glue::new(MemoryStorage::default());
        note_content_change::create_table(&mut glue).unwrap();
        assert!(matches!(
            detect_schema(&mut glue),
            Err(TaskStoreError::IncompleteSchema)
        ));
    }

    #[test]
    fn newer_invalid_and_missing_inputs_are_rejected() {
        let temp = tempfile::tempdir().unwrap();

        let newer = temp.path().join("newer.redb");
        {
            let mut glue = Glue::new(RedbStorage::new(&newer).unwrap());
            create_latest_schema(&mut glue, timestamp(1)).unwrap();
            schema_migration::record(&mut glue, LATEST_SCHEMA_VERSION + 1, timestamp(2)).unwrap();
        }
        assert!(matches!(
            migrate_to_latest(&newer),
            Err(TaskStoreError::UnsupportedNewerSchemaVersion {
                found,
                supported: LATEST_SCHEMA_VERSION,
            }) if found == LATEST_SCHEMA_VERSION + 1
        ));

        let unexpected = temp.path().join("unexpected.redb");
        {
            let mut glue = Glue::new(RedbStorage::new(&unexpected).unwrap());
            create_latest_schema(&mut glue, timestamp(1)).unwrap();
            table("unrelated")
                .create_table()
                .add_column("id INTEGER")
                .execute(&mut glue)
                .unwrap();
        }
        assert!(matches!(
            migrate_to_latest(&unexpected),
            Err(TaskStoreError::UnexpectedSchemaTable(table)) if table == "unrelated"
        ));

        let missing = temp.path().join("missing.redb");
        assert!(matches!(
            migrate_to_latest(&missing),
            Err(TaskStoreError::MigrationPathMissing(_))
        ));
        assert!(matches!(
            migrate_to_latest(temp.path()),
            Err(TaskStoreError::MigrationPathNotFile(_))
        ));
    }
}
