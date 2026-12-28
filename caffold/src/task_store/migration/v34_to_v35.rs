use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback, table},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{
    DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema,
    schema::v35::{PREVIEW_COLUMNS, PREVIEWS},
};
use crate::task_store::{Result, TaskStoreError, schema_migration};

pub(super) fn migrate(path: &Path) -> Result<MigrationReport> {
    let mut glue = Glue::new(RedbStorage::new(path)?);
    begin().execute(&mut glue)?;

    if let Err(error) = add_previews(&mut glue) {
        let _ = rollback().execute(&mut glue);
        return Err(error);
    }
    commit().execute(&mut glue)?;
    drop(glue);

    if detect_redb_schema(path)? != DetectedSchemaVersion::V35 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    Ok(MigrationReport {
        migrated_tables: 1,
        unchanged_tables: 22,
        rewritten_rows: 0,
    })
}

fn add_previews(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V34 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    let mut statement = table(PREVIEWS).create_table();
    for column in PREVIEW_COLUMNS {
        statement = statement.add_column(*column);
    }
    statement.execute(glue)?;

    schema_migration::record(glue, 35, Utc::now().naive_utc())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::tests::{write_v33, write_v34};

    #[test]
    fn preserves_rows_and_adds_only_an_empty_catalog() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tasks.redb");
        write_v34(&path);

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        db.execute(
            "INSERT INTO managed_bots (bot_id, task_id, workspace_id, position)
             VALUES ('bot', 'task', 'w', 0)",
        )
        .unwrap();
        let bots = db.execute("SELECT * FROM managed_bots").unwrap();
        drop(db);

        migrate(&path).unwrap();

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(bots, db.execute("SELECT * FROM managed_bots").unwrap());
        assert_eq!(
            db.execute("SELECT * FROM previews").unwrap(),
            db.execute("SELECT * FROM previews WHERE 1=0").unwrap()
        );
    }

    #[test]
    fn rejects_a_different_input_without_changing_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tasks.redb");
        write_v33(&path);

        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V33
        );
    }
}
