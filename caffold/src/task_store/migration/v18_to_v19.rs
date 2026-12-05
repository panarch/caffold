use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema, schema};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Start recording body changes at each existing Note's current version.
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

    if detect_redb_schema(path)? != DetectedSchemaVersion::V19 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    Ok(MigrationReport {
        migrated_tables: 1,
        unchanged_tables: 7,
        rewritten_rows: 0,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V18 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    schema::create_table(
        glue,
        schema::v19::NOTE_CONTENT_CHANGES_TABLE,
        schema::v19::NOTE_CONTENT_CHANGE_COLUMN_DEFINITIONS,
    )?;
    schema_migration::record(glue, 19, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::tests::write_v18;

    #[test]
    fn existing_notes_keep_their_version_and_fields_without_inventing_changes() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("notes.redb");
        write_v18(&path);
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute("INSERT INTO notes (note_id, name, content, content_version, created_by_task_id, updated_by_task_id, created_at, updated_at)
            VALUES ('note', 'Decisions', '기록', 12, 'creator', 'editor', NOW(), NOW())").unwrap();
        let notes = glue.execute("SELECT * FROM notes").unwrap();
        drop(glue);

        migrate(&path).unwrap();
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(
            detect_schema(&mut glue).unwrap(),
            DetectedSchemaVersion::V19
        );
        assert_eq!(glue.execute("SELECT * FROM notes").unwrap(), notes);
        assert_eq!(schema_migration::current_version(&mut glue).unwrap(), 19);
        assert!(
            matches!(&glue.execute("SELECT * FROM note_content_changes").unwrap()[0],
            gluesql::prelude::Payload::Select { rows, .. } if rows.is_empty())
        );
        drop(glue);

        let before = std::fs::read(&path).unwrap();
        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
}
