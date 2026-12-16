use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback, table},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema, schema};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Existing lists remain independent until their Bot opts in.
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

    if detect_redb_schema(path)? != DetectedSchemaVersion::V26 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    Ok(MigrationReport {
        migrated_tables: 1,
        unchanged_tables: 17,
        rewritten_rows: 0,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V25 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    table(schema::v25::LIST_TABLE)
        .alter_table()
        .add_column("join_left BOOLEAN NOT NULL DEFAULT FALSE")
        .execute(glue)?;
    schema_migration::record(glue, 26, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::tests::write_v25;
    use gluesql::prelude::{Payload, Value};

    #[test]
    fn existing_neighbors_stay_separate_and_keep_their_contents() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("lists.redb");
        write_v25(&path);
        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        db.execute(
            "INSERT INTO bot_lists VALUES
                ('a','bot','Ready','gray',-2,0,2,3),
                ('b','bot','Review','blue',-2,1,2,1),
                ('c','other','Empty','amber',-2,0,2,0);
             INSERT INTO bot_issues VALUES
                ('i','bot','Build','Body',NULL,NULL,'task',NULL,NULL,'a',0),
                ('j','bot','Ship','',NULL,NULL,NULL,NULL,NULL,'a',1);
             INSERT INTO bot_labels VALUES ('l','bot','QA','green',-1);
             INSERT INTO bot_boxes VALUES ('x','bot','Work','gray',0);
             INSERT INTO bot_issue_labels VALUES ('i','l');
             INSERT INTO bot_issue_edges VALUES ('i','j','l');
             INSERT INTO bot_schedules VALUES ('s','bot','Review','prompt','start',NULL,42,'i')",
        )
        .unwrap();

        let original = "SELECT list_id,bot_id,name,color,row_index,column_index,row_span,position
                            FROM bot_lists ORDER BY list_id;
                        SELECT * FROM bot_issues ORDER BY issue_id;
                        SELECT * FROM bot_labels;
                        SELECT * FROM bot_boxes;
                        SELECT * FROM bot_issue_labels;
                        SELECT * FROM bot_issue_edges;
                        SELECT * FROM bot_schedules;
                        SELECT * FROM schema_migrations WHERE version <= 25 ORDER BY version";
        let before = db.execute(original).unwrap();
        drop(db);

        migrate(&path).unwrap();

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(db.execute(original).unwrap(), before);
        let flags = db
            .execute("SELECT join_left FROM bot_lists ORDER BY list_id")
            .unwrap();
        let [Payload::Select { rows, .. }] = flags.as_slice() else {
            panic!("expected list flags");
        };
        assert_eq!(rows, &vec![vec![Value::Bool(false)]; 3]);
        drop(db);
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V26
        );
    }

    #[test]
    fn repeating_the_transition_cannot_clear_a_saved_preference() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("lists.redb");
        write_v25(&path);
        migrate(&path).unwrap();
        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        db.execute("INSERT INTO bot_lists VALUES ('l','b','Next','gray',0,1,2,0,TRUE)")
            .unwrap();
        let saved = "SELECT * FROM bot_lists; SELECT * FROM schema_migrations ORDER BY version";
        let before = db.execute(saved).unwrap();
        drop(db);

        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(db.execute(saved).unwrap(), before);
    }
}
