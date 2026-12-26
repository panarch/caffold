use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback, table},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{
    DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema, schema::v33,
};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Existing bots have no previous voice selection.
pub(super) fn migrate(path: &Path) -> Result<MigrationReport> {
    let mut glue = Glue::new(RedbStorage::new(path)?);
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

    if detect_redb_schema(path)? != DetectedSchemaVersion::V33 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    Ok(MigrationReport {
        migrated_tables: 2,
        unchanged_tables: 20,
        rewritten_rows: 0,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V32 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    for column in [
        "last_voice_provider TEXT NULL",
        "last_voice_model TEXT NULL",
        "last_voice_name TEXT NULL",
    ] {
        table("managed_bots")
            .alter_table()
            .add_column(column)
            .execute(glue)?;
    }
    let mut calls = table(v33::CALLS_TABLE).create_table();
    for &column in v33::CALL_COLUMNS {
        calls = calls.add_column(column);
    }
    calls.execute(glue)?;
    schema_migration::record(glue, 33, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::tests::{write_v31, write_v32};

    #[test]
    fn existing_bots_keep_identity_and_order_without_a_voice() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bots.redb");
        write_v32(&path);

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        db.execute("INSERT INTO managed_bots VALUES ('a','t','w',42)")
            .unwrap();
        let query = "SELECT bot_id,task_id,workspace_id,position FROM managed_bots";
        let rows = db.execute(query).unwrap();
        let history = "SELECT * FROM schema_migrations WHERE version <= 32 ORDER BY version";
        let before = db.execute(history).unwrap();

        drop(db);

        migrate(&path).unwrap();

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(db.execute(history).unwrap(), before);

        let without_voice = format!(
            "{query} WHERE last_voice_provider IS NULL
                AND last_voice_model IS NULL
                AND last_voice_name IS NULL"
        );
        assert_eq!(db.execute(without_voice).unwrap(), rows);
        assert_eq!(schema_migration::current_version(&mut db).unwrap(), 33);

        drop(db);
        assert!(migrate(&path).is_err());
    }

    #[test]
    fn refuses_wrong_input_without_changing_the_version() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("old.redb");
        write_v31(&path);
        assert!(migrate(&path).is_err());
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V31
        );
    }
}
