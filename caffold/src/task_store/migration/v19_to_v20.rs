use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema, schema};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Register bots separately, leaving every existing conversation a regular Task.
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

    if detect_redb_schema(path)? != DetectedSchemaVersion::V20 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    Ok(MigrationReport {
        migrated_tables: 1,
        unchanged_tables: 8,
        rewritten_rows: 0,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V19 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    schema::create_table(
        glue,
        schema::v20::MANAGED_BOTS_TABLE,
        schema::v20::MANAGED_BOT_COLUMN_DEFINITIONS,
    )?;
    schema_migration::record(glue, 20, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::tests::write_v19;
    use gluesql::prelude::Payload;

    #[test]
    fn existing_tasks_keep_their_settings_and_order_and_do_not_become_bots() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("tasks.redb");
        write_v19(&path);
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute("INSERT INTO managed_tasks (task_id,display_name,claimed_at,section_id,pin_position,speed,model) VALUES ('task','CLI',NOW(),'project',1,'default','test')").unwrap();
        let tasks = glue.execute("SELECT * FROM managed_tasks").unwrap();
        drop(glue);

        migrate(&path).unwrap();
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(
            detect_schema(&mut glue).unwrap(),
            DetectedSchemaVersion::V20
        );
        assert_eq!(glue.execute("SELECT * FROM managed_tasks").unwrap(), tasks);
        assert_eq!(schema_migration::current_version(&mut glue).unwrap(), 20);
        assert!(
            matches!(&glue.execute("SELECT * FROM managed_bots").unwrap()[0],
            Payload::Select { rows, .. } if rows.is_empty())
        );
        drop(glue);

        let before = std::fs::read(&path).unwrap();
        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[test]
    fn the_upgraded_store_rejects_incomplete_and_duplicate_bot_bindings() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("tasks.redb");
        write_v19(&path);
        migrate(&path).unwrap();
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());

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
        drop(glue);

        let mut reopened = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(
            reopened.execute("SELECT * FROM managed_bots").unwrap(),
            original
        );
    }
}
