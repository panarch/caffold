use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema, schema};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Keep every existing bot and subscription. There are no implicit schedules.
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

    if detect_redb_schema(path)? != DetectedSchemaVersion::V22 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    Ok(MigrationReport {
        migrated_tables: 2,
        unchanged_tables: 10,
        rewritten_rows: 0,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V21 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    schema::create_table(
        glue,
        schema::v22::SCHEDULES_TABLE,
        schema::v22::SCHEDULE_COLUMNS,
    )?;
    schema::create_table(glue, schema::v22::RUNS_TABLE, schema::v22::RUN_COLUMNS)?;
    schema_migration::record(glue, 22, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::tests::write_v21;
    use gluesql::prelude::Payload;

    #[test]
    fn upgrading_preserves_tasks_bots_and_subscriptions_without_scheduling_them() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("tasks.redb");
        write_v21(&path);
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute(
            "INSERT INTO managed_tasks (task_id,display_name,claimed_at)
             VALUES ('task','Work',NOW()), ('conversation','Bot',NOW())",
        )
        .unwrap();
        glue.execute("INSERT INTO managed_bots VALUES ('bot','conversation',0)")
            .unwrap();
        glue.execute("INSERT INTO bot_task_subscriptions VALUES ('bot','task')")
            .unwrap();
        let subscriptions = glue
            .execute("SELECT * FROM bot_task_subscriptions")
            .unwrap();
        let tasks = glue.execute("SELECT * FROM managed_tasks").unwrap();
        let bots = glue.execute("SELECT * FROM managed_bots").unwrap();
        drop(glue);

        migrate(&path).unwrap();

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(glue.execute("SELECT * FROM managed_tasks").unwrap(), tasks);
        assert_eq!(glue.execute("SELECT * FROM managed_bots").unwrap(), bots);
        assert_eq!(schema_migration::current_version(&mut glue).unwrap(), 22);
        assert_eq!(
            glue.execute("SELECT * FROM bot_task_subscriptions")
                .unwrap(),
            subscriptions
        );
        for table in ["bot_schedules", "bot_schedule_runs"] {
            assert!(
                matches!(&glue.execute(format!("SELECT * FROM {table}")).unwrap()[0],
            Payload::Select { rows, .. } if rows.is_empty())
            );
        }
        drop(glue);

        let before = std::fs::read(&path).unwrap();
        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
}
