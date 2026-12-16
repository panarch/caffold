use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback, table},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema, schema};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// All open and closed issues start outside a box.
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

    if detect_redb_schema(path)? != DetectedSchemaVersion::V24 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    Ok(MigrationReport {
        migrated_tables: 2,
        unchanged_tables: 15,
        rewritten_rows: 0,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V23 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    table(schema::v23::ISSUE_TABLE)
        .alter_table()
        .add_column("box_id TEXT NULL")
        .execute(glue)?;
    schema::create_table(glue, schema::v24::BOX_TABLE, schema::v24::BOX_COLUMNS)?;
    schema_migration::record(glue, 24, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::{bot_box, bot_issue, bot_schedule, migration::tests::write_v23};

    #[test]
    fn cannot_repeat_the_migration_on_a_current_board() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        write_v23(&path);
        migrate(&path).unwrap();
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute("INSERT INTO bot_boxes VALUES ('box','bot','Review','amber',0)")
            .unwrap();
        drop(glue);

        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(schema_migration::current_version(&mut glue).unwrap(), 24);
        assert_eq!(bot_box::list(&mut glue, "bot").unwrap()[0].name, "Review");
    }

    #[test]
    fn migration_preserves_open_and_closed_issues_and_their_links() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        write_v23(&path);
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute("INSERT INTO bot_issues VALUES ('a','bot','First','Body',-1,0,'task',NULL),('b','bot','Second','',-1,0,NULL,42)").unwrap();
        glue.execute("INSERT INTO bot_labels VALUES ('l','bot','Next','amber',1)")
            .unwrap();
        glue.execute("INSERT INTO bot_issue_labels VALUES ('a','l')")
            .unwrap();
        glue.execute("INSERT INTO bot_issue_edges VALUES ('a','b','l')")
            .unwrap();
        glue.execute(
            "INSERT INTO bot_schedules VALUES ('s','bot','Review','prompt','start',NULL,42,'b')",
        )
        .unwrap();
        let history = glue
            .execute("SELECT * FROM schema_migrations ORDER BY version")
            .unwrap();
        let links = glue
            .execute("SELECT * FROM bot_issue_labels; SELECT * FROM bot_issue_edges")
            .unwrap();
        drop(glue);

        migrate(&path).unwrap();
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(schema_migration::current_version(&mut glue).unwrap(), 24);
        assert_eq!(
            glue.execute("SELECT * FROM schema_migrations WHERE version < 24 ORDER BY version")
                .unwrap(),
            history
        );
        assert!(bot_box::list(&mut glue, "bot").unwrap().is_empty());
        let a = bot_issue::get(&mut glue, "a").unwrap().unwrap();
        assert_eq!(
            (a.box_id, a.closed_at, a.row_index, a.column_index),
            (None, None, -1, 0)
        );
        assert_eq!(a.task_id.as_deref(), Some("task"));
        assert_eq!(a.description, "Body");
        let b = bot_issue::get(&mut glue, "b").unwrap().unwrap();
        assert_eq!(
            (b.box_id, b.closed_at, b.row_index, b.column_index),
            (None, Some(42), -1, 0)
        );
        assert_eq!(
            glue.execute("SELECT * FROM bot_issue_labels; SELECT * FROM bot_issue_edges")
                .unwrap(),
            links
        );
        assert_eq!(
            bot_schedule::get(&mut glue, "s")
                .unwrap()
                .unwrap()
                .issue_id
                .as_deref(),
            Some("b")
        );
        drop(glue);

        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V24
        );
    }
}
