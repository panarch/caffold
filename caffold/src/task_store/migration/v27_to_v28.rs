use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback, table},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema, schema};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Older schedules carry no evidence of a replacement. Leave all links null.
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

    if detect_redb_schema(path)? != DetectedSchemaVersion::V28 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    Ok(MigrationReport {
        migrated_tables: 1,
        unchanged_tables: 18,
        rewritten_rows: 0,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V27 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    table(schema::v27::SCHEDULES_TABLE)
        .alter_table()
        .add_column("previous_schedule_id TEXT NULL")
        .execute(glue)?;

    schema_migration::record(glue, 28, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::tests::{write_v26, write_v27};
    use gluesql::{FromGlueRow, prelude::SelectResultExt};

    #[test]
    fn matching_schedules_keep_their_data_without_inferring_a_link() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.redb");
        write_v27(&path);

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute(
            "INSERT INTO bot_schedules VALUES
               ('a', 'bot', 'Daily', 'first',  '20990101T000000Z', NULL, NULL, 'issue'),
               ('b', 'bot', 'Daily', 'second', '20990101T000000Z', NULL, 5,    'issue');
             INSERT INTO bot_schedule_runs VALUES ('run', 'a', 1, 2, 'accepted', NULL)",
        )
        .unwrap();

        let original_data = "
            SELECT schedule_id, bot_id, name, prompt, dtstart, rrule, next_run_at, issue_id
            FROM bot_schedules ORDER BY schedule_id;

            SELECT * FROM bot_schedule_runs;
            SELECT * FROM schema_migrations WHERE version <= 27 ORDER BY version";
        let before = glue.execute(original_data).unwrap();
        drop(glue);

        migrate(&path).unwrap();

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(schema_migration::current_version(&mut glue).unwrap(), 28);
        assert_eq!(glue.execute(original_data).unwrap(), before);

        let links = glue
            .execute("SELECT previous_schedule_id FROM bot_schedules")
            .rows_as::<ScheduleLink>()
            .unwrap();

        assert_eq!(links.len(), 2);
        assert!(links.iter().all(|link| link.previous_schedule_id.is_none()));
    }

    #[test]
    fn rejects_older_and_already_migrated_stores_without_changing_their_version() {
        let dir = tempfile::tempdir().unwrap();
        let older = dir.path().join("older.redb");
        let current = dir.path().join("current.redb");

        write_v26(&older);
        write_v27(&current);
        migrate(&current).unwrap();

        for (path, expected) in [
            (older, DetectedSchemaVersion::V26),
            (current, DetectedSchemaVersion::V28),
        ] {
            assert!(matches!(
                migrate(&path),
                Err(TaskStoreError::IncompleteSchema)
            ));
            assert_eq!(detect_redb_schema(&path).unwrap(), expected);
        }
    }

    #[derive(FromGlueRow)]
    struct ScheduleLink {
        previous_schedule_id: Option<String>,
    }
}
