use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback, table},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema, schema};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Keep existing promises and receipts. No schedule belongs to an issue yet.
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

    if detect_redb_schema(path)? != DetectedSchemaVersion::V23 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    Ok(MigrationReport {
        migrated_tables: 5,
        unchanged_tables: 11,
        rewritten_rows: 0,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V22 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    table(schema::v22::SCHEDULES_TABLE)
        .alter_table()
        .add_column("issue_id TEXT NULL")
        .execute(glue)?;
    schema::create_table(glue, schema::v23::ISSUE_TABLE, schema::v23::ISSUE_COLUMNS)?;
    schema::create_table(glue, schema::v23::LABEL_TABLE, schema::v23::LABEL_COLUMNS)?;
    schema::create_table(
        glue,
        schema::v23::ISSUE_LABEL_TABLE,
        schema::v23::ISSUE_LABEL_COLUMNS,
    )?;
    schema::create_table(
        glue,
        schema::v23::ISSUE_EDGE_TABLE,
        schema::v23::ISSUE_EDGE_COLUMNS,
    )?;
    schema_migration::record(glue, 23, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::{bot_schedule, migration::tests::write_v22};

    #[test]
    fn old_promises_reopen_without_links() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        write_v22(&path);
        Glue::new(RedbStorage::new(&path).unwrap()).execute(
            "INSERT INTO bot_schedules VALUES ('a','b','name','prompt','start',NULL,42),('z','b','ended','body','start',NULL,NULL)"
        ).unwrap();
        migrate(&path).unwrap();
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        let row = bot_schedule::get(&mut glue, "a").unwrap().unwrap();
        assert_eq!(
            (row.next_run_at, row.issue_id, row.prompt.as_str()),
            (Some(42), None, "prompt")
        );
        let ended = bot_schedule::get(&mut glue, "z").unwrap().unwrap();
        assert_eq!((ended.next_run_at, ended.issue_id), (None, None));
        drop(glue);
        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V23
        );
    }
}
