use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback, table},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema, schema};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Rename Caffold Task identifiers while preserving every stored row.
pub(super) fn migrate(path: &Path) -> Result<MigrationReport> {
    let storage = RedbStorage::new(path)?;
    let mut glue = Glue::new(storage);
    begin().execute(&mut glue)?;

    match migrate_transaction(&mut glue) {
        Ok(()) => {
            commit().execute(&mut glue)?;
        }
        Err(error) => {
            let _ = rollback().execute(&mut glue);
            return Err(error);
        }
    }
    drop(glue);

    if detect_redb_schema(path)? != DetectedSchemaVersion::V18 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    Ok(MigrationReport {
        migrated_tables: 3,
        unchanged_tables: 4,
        rewritten_rows: 0,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V17 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    let threads = schema::v17::MANAGED_THREADS_TABLE;
    table(threads)
        .alter_table()
        .rename_column("thread_id", "task_id")
        .execute(glue)?;
    table(threads)
        .alter_table()
        .rename_table(schema::v18::MANAGED_TASKS_TABLE)
        .execute(glue)?;
    table(schema::v17::MANAGED_WORKTREES_TABLE)
        .alter_table()
        .rename_column("thread_id", "task_id")
        .execute(glue)?;
    table(schema::v17::NOTES_TABLE)
        .alter_table()
        .rename_column("created_by_thread_id", "created_by_task_id")
        .execute(glue)?;
    table(schema::v17::NOTES_TABLE)
        .alter_table()
        .rename_column("updated_by_thread_id", "updated_by_task_id")
        .execute(glue)?;
    schema_migration::record(glue, 18, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::tests::write_v17;
    use gluesql::prelude::{Payload, Value};

    fn rows(glue: &mut Glue<RedbStorage>, query: &str) -> Vec<Vec<Value>> {
        let Some(Payload::Select { rows, .. }) = glue.execute(query).unwrap().pop() else {
            panic!("expected rows for {query}");
        };
        rows
    }

    #[test]
    fn renamed_tables_and_columns_keep_task_ids_and_all_row_values() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("tasks.redb");
        write_v17(&path);
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute(
            "INSERT INTO managed_threads (thread_id, claimed_at, display_name, archived_at)
             VALUES ('active', NOW(), 'Active', NULL), ('archived', NOW(), 'Archived', NOW());
             INSERT INTO managed_worktrees
                 (worktree_id, thread_id, repository_git_dir, worktree_path, state, created_at, updated_at)
             VALUES ('owned', 'active', '/repo', '/owned', 'ready', NOW(), NOW()),
                    ('detached', NULL, '/repo', '/detached', 'ready', NOW(), NOW());
             INSERT INTO notes
                 (note_id, name, content, content_version, created_by_thread_id, updated_by_thread_id, created_at, updated_at)
             VALUES ('note', 'Decisions', 'Kept text', 12, 'deleted-task', 'archived', NOW(), NOW())",
        ).unwrap();
        let tasks = rows(
            &mut glue,
            "SELECT * FROM managed_threads ORDER BY thread_id",
        );
        let worktrees = rows(
            &mut glue,
            "SELECT * FROM managed_worktrees ORDER BY worktree_id",
        );
        let notes = rows(&mut glue, "SELECT * FROM notes");
        drop(glue);

        assert_eq!(
            migrate(&path).unwrap(),
            MigrationReport {
                migrated_tables: 3,
                unchanged_tables: 4,
                rewritten_rows: 0,
            }
        );

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        let version = detect_schema(&mut glue).unwrap();
        assert_eq!(version, DetectedSchemaVersion::V18);
        assert_eq!(
            rows(&mut glue, "SELECT * FROM managed_tasks ORDER BY task_id"),
            tasks
        );
        assert_eq!(
            rows(
                &mut glue,
                "SELECT * FROM managed_worktrees ORDER BY worktree_id"
            ),
            worktrees
        );
        assert_eq!(rows(&mut glue, "SELECT * FROM notes"), notes);
    }

    #[test]
    fn refuses_an_already_migrated_store_without_writes() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("tasks.redb");
        write_v17(&path);
        migrate(&path).unwrap();
        let before = std::fs::read(&path).unwrap();

        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
}
