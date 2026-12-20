use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, col, commit, rollback, table},
    prelude::{Glue, Payload, RedbStorage},
};
use std::path::Path;

use super::{
    DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema,
    schema::{self, v29, v30},
};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Copy direct membership without applying editing rules to stored boards.
pub(super) fn migrate(path: &Path) -> Result<MigrationReport> {
    let mut glue = Glue::new(RedbStorage::new(path)?);

    // Commit the copied rows on the staged database so redb finalizes their
    // checksums before the table is renamed (redb #1126).
    begin().execute(&mut glue)?;
    let rewritten_rows = match prepare(&mut glue) {
        Ok(n) => {
            commit().execute(&mut glue)?;
            n
        }
        Err(error) => {
            let _ = rollback().execute(&mut glue);
            return Err(error);
        }
    };

    begin().execute(&mut glue)?;
    if let Err(error) = publish(&mut glue) {
        let _ = rollback().execute(&mut glue);
        return Err(error);
    }
    commit().execute(&mut glue)?;
    drop(glue);

    if detect_redb_schema(path)? != DetectedSchemaVersion::V30 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    Ok(MigrationReport {
        migrated_tables: 2,
        unchanged_tables: 18,
        rewritten_rows,
    })
}

const REPLACEMENT: &str = "bot_nodes_v30";

fn prepare(glue: &mut Glue<RedbStorage>) -> Result<usize> {
    if detect_schema(glue)? != DetectedSchemaVersion::V29 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    schema::create_table(glue, REPLACEMENT, v30::NODE_COLUMNS)?;
    let result = table(REPLACEMENT)
        .insert()
        .as_select(
            table(v29::NODE_TABLE)
                .select()
                .left_join(v29::ISSUE_TABLE)
                .on(col("node_id").eq(col("issue_id")))
                .project(vec![col("node_id"), col("bot_id"), col("box_id")]),
        )
        .execute(glue)?;
    let Payload::Insert(rewritten) = result else {
        return Err(TaskStoreError::UnexpectedPayload);
    };
    Ok(rewritten)
}

fn publish(glue: &mut Glue<RedbStorage>) -> Result<()> {
    table(v29::NODE_TABLE).drop_table().execute(glue)?;
    table(REPLACEMENT)
        .alter_table()
        .rename_table(v30::NODE_TABLE)
        .execute(glue)?;
    table(v29::ISSUE_TABLE)
        .alter_table()
        .drop_column("box_id")
        .execute(glue)?;
    schema_migration::record(glue, 30, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::{
        migrate_to_latest,
        tests::{write_v28, write_v29},
    };
    use std::fs;

    #[test]
    fn only_issue_membership_moves_even_for_missing_boxes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        write_v29(&path);
        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        db.execute("
            INSERT INTO bot_nodes VALUES ('i','pm'),('j','pm'),('k','pm'),('p','other'),
                ('b','pm'),('empty','other'),('l','pm');
            INSERT INTO bot_issues VALUES
                ('i','Video','text',-1,2,'t',NULL,'b',NULL,NULL),
                ('j','Review','',NULL,NULL,NULL,NULL,NULL,'l',-42),
                ('k','Closed','',NULL,NULL,NULL,10,NULL,NULL,NULL),
                ('p','Separate','',1,2,NULL,NULL,'missing',NULL,NULL);
            INSERT INTO bot_boxes VALUES ('b','Web','blue',-3),('empty','Empty','red',1);
            INSERT INTO bot_lists VALUES ('l','Review','blue',1,1,2,-1,TRUE);
            INSERT INTO bot_labels VALUES ('tag','pm','A','teal',0,NULL);
            INSERT INTO bot_issue_labels VALUES ('i','tag');
            INSERT INTO bot_node_edges VALUES ('b','l'), ('k','j');
            INSERT INTO bot_schedules VALUES ('run','pm','Review','prompt','20990101T000000Z',NULL,5,'j','prev')").unwrap();
        let preserved = "SELECT issue_id,title,description,row_index,column_index,task_id,closed_at,list_id,list_position FROM bot_issues ORDER BY issue_id;
            SELECT * FROM bot_boxes ORDER BY box_id;
            SELECT * FROM bot_lists;
            SELECT * FROM bot_issue_labels;
            SELECT * FROM bot_node_edges ORDER BY source_node_id;
            SELECT * FROM bot_schedules;
            SELECT * FROM schema_migrations WHERE version <= 29 ORDER BY version";
        let before = db.execute(preserved).unwrap();
        let owners = db
            .execute("SELECT node_id,bot_id FROM bot_nodes ORDER BY node_id")
            .unwrap();
        let membership = db.execute("SELECT issue_id AS node_id, box_id FROM bot_issues WHERE box_id IS NOT NULL ORDER BY issue_id").unwrap();
        drop(db);

        migrate_to_latest(&path).unwrap();
        migrate_to_latest(&path).unwrap();
        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(detect_schema(&mut db).unwrap(), DetectedSchemaVersion::V30);
        assert_eq!(db.execute(preserved).unwrap(), before);
        assert_eq!(
            db.execute("SELECT node_id,bot_id FROM bot_nodes ORDER BY node_id")
                .unwrap(),
            owners
        );
        assert_eq!(
            db.execute(
                "SELECT node_id,box_id FROM bot_nodes WHERE box_id IS NOT NULL ORDER BY node_id"
            )
            .unwrap(),
            membership
        );
        assert!(db.execute("SELECT box_id FROM bot_issues").is_err());
    }

    #[test]
    fn refuses_other_versions_before_writing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("old.redb");
        write_v28(&path);
        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V28
        );
    }

    #[test]
    fn failed_history_write_discards_the_staged_copy_and_allows_retry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        write_v29(&path);
        let mut db = Glue::new(RedbStorage::new(&path).unwrap());

        // Fail only the v30 history insert, after the copy has committed.
        db.execute(
            "INSERT INTO bot_nodes VALUES ('issue', 'pm');
             INSERT INTO bot_issues VALUES
                 ('issue', 'Title', '', 0, 0, NULL, NULL, 'box', NULL, NULL);
             CREATE INDEX reject_v30 ON schema_migrations (1 / (30 - version))",
        )
        .unwrap();
        drop(db);
        let before = fs::read(&path).unwrap();

        let error = migrate_to_latest(&path).unwrap_err();
        assert!(error.to_string().contains("divisor"), "{error}");
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(detect_schema(&mut db).unwrap(), DetectedSchemaVersion::V29);
        let membership = db
            .execute("SELECT issue_id AS node_id, box_id FROM bot_issues")
            .unwrap();

        db.execute("DROP INDEX schema_migrations.reject_v30")
            .unwrap();
        drop(db);

        migrate_to_latest(&path).unwrap();

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(detect_schema(&mut db).unwrap(), DetectedSchemaVersion::V30);
        assert_eq!(
            db.execute("SELECT node_id, box_id FROM bot_nodes").unwrap(),
            membership
        );
    }
}
