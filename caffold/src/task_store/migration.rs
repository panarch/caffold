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
mod v25_to_v26;
mod v26_to_v27;
mod v27_to_v28;
mod v28_to_v29;
mod v29_to_v30;
mod v30_to_v31;
mod v31_to_v32;
mod v32_to_v33;
mod v33_to_v34;
mod v34_to_v35;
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
    Result, TaskStoreError, board_box, board_issue, board_issue_label, board_label,
    board_label_section, board_list, board_node, board_node_edge, bot_schedule, bot_schedule_run,
    bot_task_subscription, managed_bot, managed_section, managed_task, managed_workspace,
    managed_worktree, note, note_content_change, note_directory, push_installation, push_vapid_key,
    schema_migration,
};

const LATEST_SCHEMA_VERSION: i64 = 35;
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
    V26,
    V27,
    V28,
    V29,
    V30,
    V31,
    V32,
    V33,
    V34,
    V35,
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
        DetectedSchemaVersion::Fresh | DetectedSchemaVersion::V35 => Ok(()),
        DetectedSchemaVersion::V5
        | DetectedSchemaVersion::V6
        | DetectedSchemaVersion::V7
        | DetectedSchemaVersion::V8
        | DetectedSchemaVersion::V9
        | DetectedSchemaVersion::V10
        | DetectedSchemaVersion::V11
        | DetectedSchemaVersion::V12
        | DetectedSchemaVersion::V13
        | DetectedSchemaVersion::V14
        | DetectedSchemaVersion::V15
        | DetectedSchemaVersion::V16
        | DetectedSchemaVersion::V17
        | DetectedSchemaVersion::V18
        | DetectedSchemaVersion::V19
        | DetectedSchemaVersion::V20
        | DetectedSchemaVersion::V21
        | DetectedSchemaVersion::V22
        | DetectedSchemaVersion::V23
        | DetectedSchemaVersion::V24
        | DetectedSchemaVersion::V25
        | DetectedSchemaVersion::V26
        | DetectedSchemaVersion::V27
        | DetectedSchemaVersion::V28
        | DetectedSchemaVersion::V29
        | DetectedSchemaVersion::V30
        | DetectedSchemaVersion::V31
        | DetectedSchemaVersion::V32
        | DetectedSchemaVersion::V33
        | DetectedSchemaVersion::V34 => {
            prepare_supported_with_validation(path, detected, |staged| {
                if detect_redb_schema(staged)? != DetectedSchemaVersion::V35 {
                    return Err(TaskStoreError::IncompleteSchema);
                }
                Ok(())
            })
        }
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
    if detected != DetectedSchemaVersion::V34 {
        if detected != DetectedSchemaVersion::V33 {
            migrate_to_v33(staged, detected)?;
        }
        v33_to_v34::migrate(staged.path())?;
    }
    v34_to_v35::migrate(staged.path())?;
    Ok(())
}

fn migrate_to_v33(staged: &StagedDatabase, detected: DetectedSchemaVersion) -> Result<()> {
    if detected != DetectedSchemaVersion::V32 {
        if detected != DetectedSchemaVersion::V31 {
            if detected != DetectedSchemaVersion::V30 {
                if detected != DetectedSchemaVersion::V29 {
                    migrate_to_v29(staged, detected)?;
                }
                v29_to_v30::migrate(staged.path())?;
            }
            v30_to_v31::migrate(staged.path())?;
        }
        v31_to_v32::migrate(staged.path())?;
    }
    v32_to_v33::migrate(staged.path())?;
    Ok(())
}

fn migrate_to_v29(staged: &StagedDatabase, detected: DetectedSchemaVersion) -> Result<()> {
    if detected != DetectedSchemaVersion::V28 {
        if detected != DetectedSchemaVersion::V27 {
            if detected != DetectedSchemaVersion::V26 {
                if detected != DetectedSchemaVersion::V25 {
                    migrate_to_v25(staged, detected)?;
                }
                v25_to_v26::migrate(staged.path())?;
            }

            v26_to_v27::migrate(staged.path())?;
        }

        v27_to_v28::migrate(staged.path())?;
    }
    v28_to_v29::migrate(staged.path())?;
    Ok(())
}

fn migrate_to_v25(staged: &StagedDatabase, detected: DetectedSchemaVersion) -> Result<()> {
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
        Ok(DetectedSchemaVersion::V35) => Ok(()),
        Ok(DetectedSchemaVersion::V34) => Err(TaskStoreError::MigrationRequired(34)),
        Ok(DetectedSchemaVersion::V33) => Err(TaskStoreError::MigrationRequired(33)),
        Ok(DetectedSchemaVersion::V32) => Err(TaskStoreError::MigrationRequired(32)),
        Ok(DetectedSchemaVersion::V31) => Err(TaskStoreError::MigrationRequired(31)),
        Ok(DetectedSchemaVersion::V30) => Err(TaskStoreError::MigrationRequired(30)),
        Ok(DetectedSchemaVersion::V29) => Err(TaskStoreError::MigrationRequired(29)),
        Ok(DetectedSchemaVersion::V28) => Err(TaskStoreError::MigrationRequired(28)),
        Ok(DetectedSchemaVersion::V27) => Err(TaskStoreError::MigrationRequired(27)),
        Ok(DetectedSchemaVersion::V26) => Err(TaskStoreError::MigrationRequired(26)),
        Ok(DetectedSchemaVersion::V25) => Err(TaskStoreError::MigrationRequired(25)),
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
    managed_workspace::create_table(glue)?;
    managed_bot::create_table(glue)?;
    super::bot_call::create_table(glue)?;
    super::preview::create_table(glue)?;
    bot_task_subscription::create_table(glue)?;

    board_box::create_table(glue)?;
    board_list::create_table(glue)?;
    board_issue::create_table(glue)?;
    board_label::create_table(glue)?;
    board_label_section::create_table(glue)?;
    board_issue_label::create_table(glue)?;
    board_node::create_table(glue)?;
    board_node_edge::create_table(glue)?;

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
        schema::v33::CALLS_TABLE.to_string(),
        schema::v35::PREVIEWS.to_string(),
        schema::v24::BOX_TABLE.to_string(),
        schema::v25::LIST_TABLE.to_string(),
        schema::v23::ISSUE_TABLE.to_string(),
        schema::v23::LABEL_TABLE.to_string(),
        schema::v27::LABEL_SECTION_TABLE.to_string(),
        schema::v23::ISSUE_LABEL_TABLE.to_string(),
        schema::v23::ISSUE_EDGE_TABLE.to_string(),
        schema::v29::NODE_TABLE.to_string(),
        schema::v31::WORKSPACES.to_string(),
        schema::v31::BOX_TABLE.to_string(),
        schema::v31::LIST_TABLE.to_string(),
        schema::v31::ISSUE_TABLE.to_string(),
        schema::v31::LABEL_TABLE.to_string(),
        schema::v31::LABEL_SECTION_TABLE.to_string(),
        schema::v31::ISSUE_LABEL_TABLE.to_string(),
        schema::v31::NODE_TABLE.to_string(),
        schema::v31::NODE_EDGE_TABLE.to_string(),
        schema::v29::NODE_EDGE_TABLE.to_string(),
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
            || table_names.contains(schema::v35::PREVIEWS)
            || table_names.contains(schema::v33::CALLS_TABLE)
            || table_names.contains(schema::v31::WORKSPACES)
            || table_names.contains(schema::v31::BOX_TABLE)
            || table_names.contains(schema::v31::LIST_TABLE)
            || table_names.contains(schema::v31::ISSUE_TABLE)
            || table_names.contains(schema::v31::LABEL_TABLE)
            || table_names.contains(schema::v31::LABEL_SECTION_TABLE)
            || table_names.contains(schema::v31::ISSUE_LABEL_TABLE)
            || table_names.contains(schema::v31::NODE_TABLE)
            || table_names.contains(schema::v31::NODE_EDGE_TABLE)
            || table_names.contains(schema::v24::BOX_TABLE)
            || table_names.contains(schema::v25::LIST_TABLE)
            || table_names.contains(schema::v23::ISSUE_TABLE)
            || table_names.contains(schema::v23::LABEL_TABLE)
            || table_names.contains(schema::v27::LABEL_SECTION_TABLE)
            || table_names.contains(schema::v23::ISSUE_LABEL_TABLE)
            || table_names.contains(schema::v23::ISSUE_EDGE_TABLE)
            || table_names.contains(schema::v29::NODE_TABLE)
            || table_names.contains(schema::v29::NODE_EDGE_TABLE)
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
        25 => {
            schema::v25::validate(glue)?;
            Ok(DetectedSchemaVersion::V25)
        }
        26 => {
            schema::v26::validate(glue)?;
            Ok(DetectedSchemaVersion::V26)
        }
        27 => {
            schema::v27::validate(glue)?;
            Ok(DetectedSchemaVersion::V27)
        }
        28 => {
            schema::v28::validate(glue)?;
            Ok(DetectedSchemaVersion::V28)
        }
        29 => {
            schema::v29::validate(glue)?;
            Ok(DetectedSchemaVersion::V29)
        }
        30 => {
            schema::v30::validate(glue)?;
            Ok(DetectedSchemaVersion::V30)
        }
        31 => {
            schema::v31::validate(glue)?;
            Ok(DetectedSchemaVersion::V31)
        }
        32 => {
            schema::v32::validate(glue)?;
            Ok(DetectedSchemaVersion::V32)
        }
        33 => {
            schema::v33::validate(glue)?;
            Ok(DetectedSchemaVersion::V33)
        }
        34 => {
            schema::v34::validate(glue)?;
            Ok(DetectedSchemaVersion::V34)
        }
        LATEST_SCHEMA_VERSION => {
            schema::v35::validate(glue)?;
            Ok(DetectedSchemaVersion::V35)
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
    use crate::task_store::{BotSchedule, TaskStore};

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

    pub(super) fn write_v25(path: &Path) {
        write_v24(path);
        v24_to_v25::migrate(path).unwrap();
    }

    pub(super) fn write_v26(path: &Path) {
        write_v25(path);
        v25_to_v26::migrate(path).unwrap();
    }

    pub(super) fn write_v27(path: &Path) {
        write_v26(path);
        v26_to_v27::migrate(path).unwrap();
    }

    pub(super) fn write_v28(path: &Path) {
        write_v27(path);
        v27_to_v28::migrate(path).unwrap();
    }

    pub(super) fn write_v29(path: &Path) {
        write_v28(path);
        v28_to_v29::migrate(path).unwrap();
    }

    pub(super) fn write_v30(path: &Path) {
        write_v29(path);
        v29_to_v30::migrate(path).unwrap();
    }

    pub(super) fn write_v31(path: &Path) {
        write_v30(path);
        v30_to_v31::migrate(path).unwrap();
    }

    pub(super) fn write_v32(path: &Path) {
        write_v31(path);
        v31_to_v32::migrate(path).unwrap();
    }

    pub(super) fn write_v33(path: &Path) {
        write_v32(path);
        v32_to_v33::migrate(path).unwrap();
    }

    pub(super) fn write_v34(path: &Path) {
        write_v33(path);
        v33_to_v34::migrate(path).unwrap();
    }

    #[test]
    fn fresh_stores_initialize_directly_as_v35() {
        let mut memory = Glue::new(MemoryStorage::default());
        initialize_memory(&mut memory).unwrap();
        assert_eq!(
            detect_schema(&mut memory).unwrap(),
            DetectedSchemaVersion::V35
        );

        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("fresh.redb");
        drop(RedbStorage::new(&path).unwrap());
        migrate_to_latest(&path).unwrap();
        drop(TaskStore::redb(&path).unwrap());
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V35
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

        glue.execute("INSERT INTO managed_bots (bot_id,task_id,workspace_id,position) VALUES ('bot', 'conversation', 'w', 0)")
            .unwrap();
        let original = glue.execute("SELECT * FROM managed_bots").unwrap();
        assert!(
            glue.execute("INSERT INTO managed_bots (bot_id,task_id,workspace_id,position) VALUES ('bot', 'other', 'w', 1)")
                .is_err()
        );
        assert_eq!(
            glue.execute("SELECT * FROM managed_bots").unwrap(),
            original
        );

        assert!(
            glue.execute("INSERT INTO managed_bots (bot_id,task_id,workspace_id,position) VALUES ('other', 'conversation', 'w', 1)")
                .is_err()
        );
        assert_eq!(
            glue.execute("SELECT * FROM managed_bots").unwrap(),
            original
        );
    }

    #[test]
    fn every_supported_schema_path_converges_on_v35() {
        type SchemaWriter = (&'static str, fn(&Path));

        let temp = tempfile::tempdir().unwrap();
        let writers: [SchemaWriter; 30] = [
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
            ("v25", write_v25),
            ("v26", write_v26),
            ("v27", write_v27),
            ("v28", write_v28),
            ("v29", write_v29),
            ("v30", write_v30),
            ("v31", write_v31),
            ("v32", write_v32),
            ("v33", write_v33),
            ("v34", write_v34),
        ];

        for (name, write) in writers {
            let path = temp.path().join(format!("{name}.redb"));
            write(&path);
            migrate_to_latest(&path).unwrap();
            assert_eq!(
                detect_redb_schema(&path).unwrap(),
                DetectedSchemaVersion::V35
            );
            migrate_to_latest(&path).unwrap();
        }
    }

    #[test]
    fn first_replacement_after_migration_is_atomic_and_survives_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.redb");

        write_v27(&path);
        Glue::new(RedbStorage::new(&path).unwrap())
            .execute(
                "INSERT INTO bot_schedules VALUES
                 ('a', 'bot', 'Daily', 'old', '20990101T000000Z', NULL, 5, NULL)",
            )
            .unwrap();

        migrate_to_latest(&path).unwrap();

        let store = TaskStore::redb(&path).unwrap();
        let original = store.read(|t| t.schedule("a")).unwrap().unwrap();
        let next = BotSchedule {
            schedule_id: "b".into(),
            prompt: "new".into(),
            previous_schedule_id: Some("a".into()),
            ..original.clone()
        };

        // A duplicate insert forces rollback after both writes.
        let failed = store.transaction(|t| {
            assert!(t.advance_schedule("a", 5, None)?);
            t.insert_schedule(&next)?;
            t.insert_schedule(&next)
        });
        assert!(failed.is_err());

        store
            .transaction(|t| {
                assert_eq!(t.schedule("a")?, Some(original.clone()));
                assert_eq!(t.schedule_neighbors(&original)?, (None, None));

                assert!(t.advance_schedule("a", 5, None)?);
                t.insert_schedule(&next)
            })
            .unwrap();
        drop(store);

        let reopened = TaskStore::redb(&path).unwrap();
        reopened
            .read(|t| {
                let old = t.schedule("a")?.unwrap();
                assert_eq!(old.prompt, "old");
                assert_eq!(old.next_run_at, None);
                assert_eq!(t.schedule_neighbors(&old)?, (None, Some("b".into())));

                let new = t.schedule("b")?.unwrap();
                assert_eq!(new, next);
                assert_eq!(t.schedule_neighbors(&new)?, (Some("a".into()), None));

                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn a_supported_older_store_opens_only_after_migration() {
        type SchemaWriter = (i64, fn(&Path));

        let temp = tempfile::tempdir().unwrap();
        let writers: [SchemaWriter; 30] = [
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
            (25, write_v25),
            (26, write_v26),
            (27, write_v27),
            (28, write_v28),
            (29, write_v29),
            (30, write_v30),
            (31, write_v31),
            (32, write_v32),
            (33, write_v33),
            (34, write_v34),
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
        let schemas: [SupportedSchema; 30] = [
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
            ("v25", write_v25, DetectedSchemaVersion::V25),
            ("v26", write_v26, DetectedSchemaVersion::V26),
            ("v27", write_v27, DetectedSchemaVersion::V27),
            ("v28", write_v28, DetectedSchemaVersion::V28),
            ("v29", write_v29, DetectedSchemaVersion::V29),
            ("v30", write_v30, DetectedSchemaVersion::V30),
            ("v31", write_v31, DetectedSchemaVersion::V31),
            ("v32", write_v32, DetectedSchemaVersion::V32),
            ("v33", write_v33, DetectedSchemaVersion::V33),
            ("v34", write_v34, DetectedSchemaVersion::V34),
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
                        DetectedSchemaVersion::V35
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
