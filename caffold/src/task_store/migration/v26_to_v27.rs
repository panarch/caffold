use chrono::Utc;
use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback, table},
    prelude::{Glue, RedbStorage},
};
use std::path::Path;

use super::{DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema, schema};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Every existing label starts outside a section and keeps its position.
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

    if detect_redb_schema(path)? != DetectedSchemaVersion::V27 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    Ok(MigrationReport {
        migrated_tables: 2,
        unchanged_tables: 17,
        rewritten_rows: 0,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<()> {
    if detect_schema(glue)? != DetectedSchemaVersion::V26 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    table(schema::v26::LABEL_TABLE)
        .alter_table()
        .add_column("section_id TEXT NULL")
        .execute(glue)?;
    schema::create_table(
        glue,
        schema::v27::LABEL_SECTION_TABLE,
        schema::v27::LABEL_SECTION_COLUMNS,
    )?;
    schema_migration::record(glue, 27, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::tests::write_v26;
    use gluesql::prelude::{Payload, Value};

    #[test]
    fn cannot_repeat_the_migration_on_a_current_board() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        write_v26(&path);
        migrate(&path).unwrap();

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute("INSERT INTO bot_label_sections VALUES ('scope','bot','위임 범위',0)")
            .unwrap();
        let original =
            "SELECT * FROM bot_label_sections; SELECT * FROM schema_migrations ORDER BY version";
        let before = glue.execute(original).unwrap();
        drop(glue);

        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(schema_migration::current_version(&mut glue).unwrap(), 27);
        assert_eq!(glue.execute(original).unwrap(), before);
    }

    #[test]
    fn migration_leaves_every_label_unclassified_with_its_order_and_uses() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        write_v26(&path);

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());

        // 23 labels whose positions repeat, so the ID breaks the ties.
        let labels = (0..23)
            .map(|i| {
                let color = ["amber", "blue", "pink"][i % 3];
                format!(
                    "('label-{i:02}','bot','Label {i}','{color}',{})",
                    22 - i / 2
                )
            })
            .collect::<Vec<_>>();
        glue.execute(format!(
            "INSERT INTO bot_labels VALUES {}",
            labels.join(",")
        ))
        .unwrap();
        glue.execute("INSERT INTO bot_labels VALUES ('foreign','other','Other','gray',0)")
            .unwrap();

        glue.execute(
            "INSERT INTO bot_lists VALUES ('list','bot','Open','gray',0,1,2,0,TRUE);
             INSERT INTO bot_issues VALUES
                ('a','bot','First','',NULL,NULL,NULL,NULL,NULL,'list',0),
                ('b','bot','Second','',NULL,NULL,NULL,42,NULL,NULL,NULL)",
        )
        .unwrap();
        glue.execute("INSERT INTO bot_issue_labels VALUES ('a','label-03'),('a','label-20'),('b','label-07')")
            .unwrap();
        glue.execute("INSERT INTO bot_issue_edges VALUES ('a','b','label-11')")
            .unwrap();

        let history = glue
            .execute("SELECT * FROM schema_migrations ORDER BY version")
            .unwrap();
        let order = "SELECT label_id, bot_id, name, color, position FROM bot_labels ORDER BY position, label_id";
        let before = glue.execute(order).unwrap();
        let related = "SELECT * FROM bot_issue_labels ORDER BY issue_id, label_id;
                       SELECT * FROM bot_issue_edges;
                       SELECT * FROM bot_issues ORDER BY issue_id;
                       SELECT * FROM bot_lists";
        let links = glue.execute(related).unwrap();
        drop(glue);

        migrate(&path).unwrap();

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(schema_migration::current_version(&mut glue).unwrap(), 27);
        assert_eq!(
            glue.execute("SELECT * FROM schema_migrations WHERE version < 27 ORDER BY version")
                .unwrap(),
            history
        );
        assert_eq!(glue.execute(order).unwrap(), before);

        let sections = glue.execute("SELECT * FROM bot_label_sections").unwrap();
        assert!(matches!(&sections[..], [Payload::Select { rows, .. }] if rows.is_empty()));

        let assignments = glue.execute("SELECT section_id FROM bot_labels").unwrap();
        let [Payload::Select { rows, .. }] = &assignments[..] else {
            panic!("expected label assignments");
        };
        assert_eq!(rows, &vec![vec![Value::Null]; 24]);

        assert_eq!(glue.execute(related).unwrap(), links);
    }
}
