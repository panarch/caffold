use chrono::Utc;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::query_builder::{Execute, begin, commit, rollback, table},
    prelude::{Glue, RedbStorage, SelectResultExt},
};
use std::path::Path;

use super::{
    DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema,
    schema::{self, v24, v25},
};
use crate::task_store::{Result, TaskStoreError, schema_migration};

const REPLACEMENT: &str = "bot_issues_v25";

pub(super) fn migrate(path: &Path) -> Result<MigrationReport> {
    let mut glue = Glue::new(RedbStorage::new(path)?);

    begin().execute(&mut glue)?;
    let rewritten_rows = match prepare(&mut glue) {
        Ok(n) => {
            commit().execute(&mut glue)?;
            n
        }
        Err(e) => {
            let _ = rollback().execute(&mut glue);
            return Err(e);
        }
    };

    begin().execute(&mut glue)?;
    if let Err(error) = publish(&mut glue) {
        let _ = rollback().execute(&mut glue);
        return Err(error);
    }
    commit().execute(&mut glue)?;
    drop(glue);

    if detect_redb_schema(path)? != DetectedSchemaVersion::V25 {
        return Err(TaskStoreError::IncompleteSchema);
    }
    Ok(MigrationReport {
        migrated_tables: 2,
        unchanged_tables: 16,
        rewritten_rows,
    })
}

#[derive(FromGlueRow)]
struct OldIssue {
    issue_id: String,
    bot_id: String,
    title: String,
    description: String,
    row_index: i64,
    column_index: i64,
    task_id: Option<String>,
    closed_at: Option<i64>,
    box_id: Option<String>,
}

#[derive(FromGlueRow, ToGlueRow)]
struct Issue {
    issue_id: String,
    bot_id: String,
    title: String,
    description: String,
    row_index: Option<i64>,
    column_index: Option<i64>,
    task_id: Option<String>,
    closed_at: Option<i64>,
    box_id: Option<String>,
    list_id: Option<String>,
    list_position: Option<i64>,
}

fn prepare(glue: &mut Glue<RedbStorage>) -> Result<usize> {
    if detect_schema(glue)? != DetectedSchemaVersion::V24 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    let rows = table(v24::ISSUE_TABLE)
        .select()
        .execute(glue)
        .rows_as::<OldIssue>()?
        .into_iter()
        .map(|old| {
            let open = old.closed_at.is_none();
            Issue {
                issue_id: old.issue_id,
                bot_id: old.bot_id,
                title: old.title,
                description: old.description,
                row_index: open.then_some(old.row_index),
                column_index: open.then_some(old.column_index),
                task_id: old.task_id,
                closed_at: old.closed_at,
                box_id: old.box_id.filter(|_| open),
                list_id: None,
                list_position: None,
            }
        })
        .collect::<Vec<_>>();

    schema::create_table(glue, v25::LIST_TABLE, v25::LIST_COLUMNS)?;
    schema::create_table(glue, REPLACEMENT, v25::ISSUE_COLUMNS)?;
    if !rows.is_empty() {
        table(REPLACEMENT)
            .insert()
            .values_from(&rows)?
            .execute(glue)?;
    }
    Ok(rows.len())
}

fn publish(glue: &mut Glue<RedbStorage>) -> Result<()> {
    table(v24::ISSUE_TABLE).drop_table().execute(glue)?;
    table(REPLACEMENT)
        .alter_table()
        .rename_table(v25::ISSUE_TABLE)
        .execute(glue)?;
    schema_migration::record(glue, 25, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::tests::write_v24;

    #[test]
    fn preserves_open_placement_and_links_but_retires_closed_coordinates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.redb");
        write_v24(&path);
        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        db.execute(
            "INSERT INTO bot_boxes VALUES ('box','bot','Review','amber',0);
             INSERT INTO bot_issues VALUES
                ('a','bot','Open','Body',-1,0,'task',NULL,'box'),
                ('b','bot','Closed','Keep',-1,0,'task',42,'box'),
                ('c','bot','Free','',2,1,NULL,NULL,NULL);
             INSERT INTO bot_labels VALUES ('l','bot','QA','green',-1);
             INSERT INTO bot_issue_labels VALUES ('b','l');
             INSERT INTO bot_issue_edges VALUES ('a','b','l'),('b','a',NULL);
             INSERT INTO bot_schedules VALUES ('s','bot','Review','prompt','start',NULL,42,'b')",
        )
        .unwrap();

        let untouched = "SELECT * FROM bot_issue_labels;
                         SELECT * FROM bot_issue_edges;
                         SELECT * FROM bot_labels;
                         SELECT * FROM bot_boxes;
                         SELECT * FROM bot_schedules;
                         SELECT * FROM schema_migrations WHERE version <= 24 ORDER BY version";
        let before = db.execute(untouched).unwrap();
        drop(db);

        migrate(&path).unwrap();

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(db.execute(untouched).unwrap(), before);

        let rows = db
            .execute("SELECT * FROM bot_issues ORDER BY issue_id")
            .rows_as::<Issue>()
            .unwrap();
        assert_eq!(rows.len(), 3);

        let a = &rows[0];
        assert_eq!(
            (
                a.issue_id.as_str(),
                a.row_index,
                a.column_index,
                a.box_id.as_deref()
            ),
            ("a", Some(-1), Some(0), Some("box"))
        );
        assert_eq!(
            (a.title.as_str(), a.description.as_str(), a.closed_at),
            ("Open", "Body", None)
        );

        let b = &rows[1];
        assert_eq!(
            (
                b.issue_id.as_str(),
                b.description.as_str(),
                b.task_id.as_deref(),
                b.closed_at
            ),
            ("b", "Keep", Some("task"), Some(42))
        );
        assert_eq!(
            (b.row_index, b.column_index, &b.box_id),
            (None, None, &None)
        );

        assert_eq!(
            (rows[2].row_index, rows[2].column_index, &rows[2].box_id),
            (Some(2), Some(1), &None)
        );
        assert!(
            rows.iter()
                .all(|r| r.list_id.is_none() && r.list_position.is_none() && r.bot_id == "bot")
        );

        drop(db);
        assert!(matches!(
            migrate(&path),
            Err(TaskStoreError::IncompleteSchema)
        ));
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V25
        );
    }
}
