use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback, table},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{
    DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema, schema::v31,
};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// No stored column names the bot responsible for an issue. Leave all issues unassigned.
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

    if detect_redb_schema(path)? != DetectedSchemaVersion::V32 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    Ok(MigrationReport {
        migrated_tables: 1,
        unchanged_tables: 20,
        rewritten_rows: 0,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V31 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    table(v31::ISSUE_TABLE)
        .alter_table()
        .add_column("bot_id TEXT NULL")
        .execute(glue)?;

    schema_migration::record(glue, 32, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::{
        migrate_to_latest,
        tests::{write_v30, write_v31},
    };
    use gluesql::{FromGlueRow, prelude::SelectResultExt};
    use std::fs;

    #[test]
    fn existing_issues_keep_their_data_and_start_unassigned() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        write_v31(&path);

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute(
            "INSERT INTO managed_workspaces VALUES ('w','Office',0);
             INSERT INTO managed_bots VALUES ('pm','conversation','w',0);
             INSERT INTO board_nodes VALUES
                 ('card','w','box'), ('member','w',NULL), ('closed','w',NULL);
             INSERT INTO board_issues VALUES
                 ('card','Plan','**text**',-1,2,'task',NULL,NULL,NULL),
                 ('member','Queued','',NULL,NULL,NULL,NULL,'l',-42),
                 ('closed','Done','',NULL,NULL,'task',10,NULL,NULL);
             INSERT INTO bot_schedules VALUES
                 ('run','pm','Review','prompt','20990101T000000Z',NULL,5,'card',NULL)",
        )
        .unwrap();

        let original_data = "
            SELECT issue_id, title, description, row_index, column_index, task_id,
                closed_at, list_id, list_position
            FROM board_issues ORDER BY issue_id;

            SELECT * FROM managed_bots;
            SELECT * FROM board_nodes ORDER BY node_id;
            SELECT * FROM bot_schedules;
            SELECT * FROM schema_migrations WHERE version <= 31 ORDER BY version";
        let before = glue.execute(original_data).unwrap();
        drop(glue);

        migrate(&path).unwrap();

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(schema_migration::current_version(&mut glue).unwrap(), 32);
        assert_eq!(glue.execute(original_data).unwrap(), before);

        let issues = glue
            .execute("SELECT bot_id FROM board_issues")
            .rows_as::<Assignment>()
            .unwrap();
        assert_eq!(issues.len(), 3);
        assert!(issues.iter().all(|issue| issue.bot_id.is_none()));
    }

    #[test]
    fn multi_page_issues_are_intact_after_close() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("large.redb");
        write_v31(&path);

        let body = "Review ".repeat(300);
        let ids = (0..256)
            .map(|i| format!("issue-{i:03}"))
            .collect::<Vec<_>>();
        let nodes = ids
            .iter()
            .map(|id| format!("('{id}','w',NULL)"))
            .collect::<Vec<_>>()
            .join(",");
        let issues = ids
            .iter()
            .enumerate()
            .map(|(row, id)| format!("('{id}','{id}','{body}',{row},0,NULL,NULL,NULL,NULL)"))
            .collect::<Vec<_>>()
            .join(",");

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute(format!(
            "INSERT INTO managed_workspaces VALUES ('w','Office',0);
             INSERT INTO board_nodes VALUES {nodes};
             INSERT INTO board_issues VALUES {issues}"
        ))
        .unwrap();
        drop(glue);

        migrate(&path).unwrap();

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        let migrated = glue
            .execute("SELECT title, description, bot_id FROM board_issues ORDER BY issue_id")
            .rows_as::<LargeIssue>()
            .unwrap();
        assert_eq!(migrated.len(), ids.len());
        for (issue, id) in migrated.into_iter().zip(ids) {
            assert_eq!(issue.title, id);
            assert_eq!(issue.description, body);
            assert_eq!(issue.bot_id, None);
        }
    }

    #[test]
    fn rejects_older_and_already_migrated_stores_without_changing_their_version() {
        let dir = tempfile::tempdir().unwrap();
        let older = dir.path().join("older.redb");
        let current = dir.path().join("current.redb");

        write_v30(&older);
        write_v31(&current);
        migrate(&current).unwrap();

        for (path, expected) in [
            (older, DetectedSchemaVersion::V30),
            (current, DetectedSchemaVersion::V32),
        ] {
            assert!(matches!(
                migrate(&path),
                Err(TaskStoreError::IncompleteSchema)
            ));
            assert_eq!(detect_redb_schema(&path).unwrap(), expected);
        }
    }

    #[test]
    fn a_failed_history_write_leaves_the_original_store_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        write_v31(&path);

        // Fail only the v32 history insert, after the column has been added.
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute("CREATE INDEX reject_v32 ON schema_migrations (1 / (32 - version))")
            .unwrap();
        drop(glue);
        let before = fs::read(&path).unwrap();

        let error = migrate_to_latest(&path).unwrap_err();
        assert!(error.to_string().contains("divisor"), "{error}");
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V31
        );
    }

    #[derive(FromGlueRow)]
    struct Assignment {
        bot_id: Option<String>,
    }

    #[derive(FromGlueRow)]
    struct LargeIssue {
        title: String,
        description: String,
        bot_id: Option<String>,
    }
}
