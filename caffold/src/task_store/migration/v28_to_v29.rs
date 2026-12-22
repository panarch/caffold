use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, col, commit, rollback, table},
    prelude::{Glue, Payload, RedbStorage},
};
use std::path::Path;

use super::{
    DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema,
    schema::{self, v28, v29},
};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Preserve object identities and directed pairs, including off-canvas endpoints.
pub(super) fn migrate(path: &Path) -> Result<MigrationReport> {
    let storage = RedbStorage::new(path)?;
    let mut glue = Glue::new(storage);
    begin().execute(&mut glue)?;

    let rewritten_rows = match migrate_transaction(&mut glue) {
        Ok(n) => {
            commit().execute(&mut glue)?;
            n
        }
        Err(error) => {
            let _ = rollback().execute(&mut glue);
            return Err(error);
        }
    };

    drop(glue);

    if detect_redb_schema(path)? != DetectedSchemaVersion::V29 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    Ok(MigrationReport {
        migrated_tables: 5,
        unchanged_tables: 15,
        rewritten_rows,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<usize> {
    if detect_schema(glue)? != DetectedSchemaVersion::V28 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    schema::create_table(glue, v29::NODE_TABLE, v29::NODE_COLUMNS)?;
    let mut rewritten = 0;
    for (owner, key) in [
        (v28::ISSUE_TABLE, "issue_id"),
        (v28::LIST_TABLE, "list_id"),
        (v28::BOX_TABLE, "box_id"),
    ] {
        rewritten += inserted(
            table(v29::NODE_TABLE)
                .insert()
                .as_select(table(owner).select().project(vec![col(key), col("bot_id")]))
                .execute(glue)?,
        )?;
        table(owner)
            .alter_table()
            .drop_column("bot_id")
            .execute(glue)?;
    }

    schema::create_table(glue, v29::NODE_EDGE_TABLE, v29::NODE_EDGE_COLUMNS)?;
    rewritten += inserted(
        table(v29::NODE_EDGE_TABLE)
            .insert()
            .as_select(
                table(v28::ISSUE_EDGE_TABLE)
                    .select()
                    .project(vec![col("source_issue_id"), col("target_issue_id")]),
            )
            .execute(glue)?,
    )?;
    table(v28::ISSUE_EDGE_TABLE).drop_table().execute(glue)?;
    schema_migration::record(glue, 29, Utc::now().naive_utc())?;
    Ok(rewritten)
}

fn inserted(payload: Payload) -> Result<usize> {
    match payload {
        Payload::Insert(n) => Ok(n),
        _ => Err(TaskStoreError::UnexpectedPayload),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::{
        migrate_to_latest,
        tests::{write_v27, write_v28},
        v27_to_v28,
    };

    #[test]
    fn preserves_objects_and_every_directed_pair_without_repairing_old_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        write_v28(&path);
        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        db.execute("
            INSERT INTO bot_issues VALUES
            ('i','pm','Video','text',-1,2,'t',NULL,'b',NULL,NULL),
            ('j','pm','Review','',NULL,NULL,NULL,NULL,NULL,'l',-42),
            ('k','pm','Closed','',NULL,NULL,NULL,10,NULL,NULL,NULL),
            ('p','other','Separate','',1,2,NULL,NULL,NULL,NULL,NULL);
            INSERT INTO bot_boxes VALUES ('b','pm','Web','blue',-3),('empty','other','Empty','red',1);
            INSERT INTO bot_lists VALUES ('l','pm','Review','blue',1,1,2,-1,TRUE),('q','other','Empty','green',0,1,3,2,FALSE);
            INSERT INTO bot_label_sections VALUES ('s','pm','Stage',1);
            INSERT INTO bot_labels VALUES ('tag','pm','A','teal',0,'s'),('edge','pm','B','red',1,NULL);
            INSERT INTO bot_issue_labels VALUES ('i','tag');
            INSERT INTO bot_issue_edges VALUES ('i','j','edge'),('i','j',NULL),('j','i',NULL),('i','k',NULL),('j','missing',NULL);
            INSERT INTO bot_schedules VALUES ('run','pm','Review','prompt','20990101T000000Z',NULL,5,'j','prev')").unwrap();
        let links = "SELECT * FROM bot_issue_labels;
                   SELECT * FROM bot_labels ORDER BY label_id;
                   SELECT * FROM bot_label_sections;
                   SELECT * FROM bot_schedules;
                   SELECT * FROM schema_migrations WHERE version <= 28 ORDER BY version";
        let before = db.execute(links).unwrap();

        let saved = db.execute("
            SELECT issue_id, bot_id, title, description, row_index, column_index, task_id, closed_at, box_id, list_id, list_position FROM bot_issues ORDER BY issue_id;
            SELECT list_id, bot_id, name, color, row_index, column_index, row_span, position, join_left FROM bot_lists ORDER BY list_id;
            SELECT box_id, bot_id, name, color, position FROM bot_boxes ORDER BY box_id;
            SELECT source_issue_id AS src, target_issue_id AS dst FROM bot_issue_edges ORDER BY src, dst").unwrap();
        drop(db);

        let report = migrate(&path).unwrap();
        assert_eq!(report.rewritten_rows, 13);

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(schema_migration::current_version(&mut db).unwrap(), 29);
        assert_eq!(db.execute(links).unwrap(), before);
        assert_eq!(db.execute("
            SELECT issue_id, bot_id, title, description, row_index, column_index, task_id, closed_at, box_id, list_id, list_position FROM bot_issues JOIN bot_nodes ON issue_id=node_id ORDER BY issue_id;
            SELECT list_id, bot_id, name, color, row_index, column_index, row_span, position, join_left FROM bot_lists JOIN bot_nodes ON list_id=node_id ORDER BY list_id;
            SELECT box_id, bot_id, name, color, position FROM bot_boxes JOIN bot_nodes ON box_id=node_id ORDER BY box_id;
            SELECT source_node_id AS src, target_node_id AS dst FROM bot_node_edges ORDER BY src, dst").unwrap(),saved);
        let Payload::Select { rows, .. } = db
            .execute("SELECT * FROM bot_nodes")
            .unwrap()
            .pop()
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rows.len(), 8);
    }

    #[test]
    fn a_failed_node_insert_preserves_the_original_store_and_history() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v28.redb");
        write_v28(&path);
        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        db.execute(
            "INSERT INTO bot_boxes VALUES ('same','a','Box','blue',0);
                    INSERT INTO bot_lists VALUES ('same','a','List','blue',0,0,2,0,FALSE)",
        )
        .unwrap();
        drop(db);
        let before = std::fs::read(&path).unwrap();
        let permissions = std::fs::metadata(&path).unwrap().permissions();

        assert!(migrate_to_latest(&path).is_err());

        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(std::fs::metadata(&path).unwrap().permissions(), permissions);
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V28
        );
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn accepts_only_v28() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("other.redb");
        write_v27(&path);
        assert!(migrate(&path).is_err());
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V27
        );

        v27_to_v28::migrate(&path).unwrap();
        migrate(&path).unwrap();
        assert!(migrate(&path).is_err());
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V29
        );
    }
}
