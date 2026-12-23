//! The staged database is the only input. The app moves folders after publication.

use chrono::Utc;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::query_builder::{Execute, begin, commit, rollback, table},
    prelude::{Glue, Payload, RedbStorage, SelectResultExt},
};
use std::path::Path;
use uuid::Uuid;

use super::{
    DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema,
    schema::{self, v30, v31},
};
use crate::task_store::{Result, TaskStoreError, schema_migration};

const REPLACEMENT: &str = "managed_bots_v31";

pub(super) fn migrate(path: &Path) -> Result<MigrationReport> {
    let mut db = Glue::new(RedbStorage::new(path)?);
    begin().execute(&mut db)?;
    let rewritten_rows = match copy(&mut db) {
        Ok(count) => count,
        Err(error) => {
            let _ = rollback().execute(&mut db);
            return Err(error);
        }
    };

    // Finish redb's checksums for the copied rows before renaming the table.
    commit().execute(&mut db)?;
    begin().execute(&mut db)?;
    if let Err(error) = publish(&mut db) {
        let _ = rollback().execute(&mut db);
        return Err(error);
    }
    commit().execute(&mut db)?;
    drop(db);

    if detect_redb_schema(path)? != DetectedSchemaVersion::V31 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    Ok(MigrationReport {
        migrated_tables: 10,
        unchanged_tables: 11,
        rewritten_rows,
    })
}

#[derive(FromGlueRow)]
struct Bot {
    bot_id: String,
    task_id: String,
    display_name: String,
}

#[derive(ToGlueRow)]
struct Workspace {
    workspace_id: String,
    name: String,
    position: i64,
}

#[derive(ToGlueRow)]
struct Member {
    bot_id: String,
    task_id: String,
    workspace_id: String,
    position: i64,
}

fn copy(db: &mut Glue<RedbStorage>) -> Result<usize> {
    if detect_schema(db)? != DetectedSchemaVersion::V30 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    schema::create_table(db, v31::WORKSPACES, v31::WORKSPACE_COLUMNS)?;
    schema::create_table(db, REPLACEMENT, v31::MANAGED_BOT_COLUMN_DEFINITIONS)?;
    schema::create_table(db, v31::NODE_TABLE, v31::NODE_COLUMNS)?;
    schema::create_table(db, v31::LABEL_TABLE, v31::LABEL_COLUMNS)?;
    schema::create_table(db, v31::LABEL_SECTION_TABLE, v31::LABEL_SECTION_COLUMNS)?;

    let bots = db
        .execute(
            "SELECT b.bot_id, b.task_id, t.display_name FROM managed_bots b
             LEFT JOIN managed_tasks t ON t.task_id = b.task_id
             ORDER BY b.position, b.bot_id",
        )
        .rows_as::<Bot>()?;

    let mut workspaces = Vec::with_capacity(bots.len());
    let mut members = Vec::with_capacity(bots.len());
    for (index, bot) in bots.into_iter().enumerate() {
        let workspace_id = Uuid::now_v7().to_string();
        let position = i64::try_from(index)
            .ok()
            .and_then(|n| n.checked_mul(1024))
            .ok_or(TaskStoreError::InvalidRow("workspace position"))?;

        workspaces.push(Workspace {
            workspace_id: workspace_id.clone(),
            name: bot.display_name,
            position,
        });
        members.push(Member {
            bot_id: bot.bot_id,
            task_id: bot.task_id,
            workspace_id,
            position: 0,
        });
    }

    if !members.is_empty() {
        table(v31::WORKSPACES)
            .insert()
            .values_from(&workspaces)?
            .execute(db)?;
        table(REPLACEMENT)
            .insert()
            .values_from(&members)?
            .execute(db)?;
    }

    // A missing owner must fail the NOT NULL constraint, never drop a board row.
    let copied = db.execute(
        "INSERT INTO board_nodes
             SELECT n.node_id, b.workspace_id, n.box_id
             FROM bot_nodes n
             LEFT JOIN managed_bots_v31 b ON n.bot_id = b.bot_id;

         INSERT INTO board_labels
             SELECT l.label_id, b.workspace_id, l.name, l.color, l.position, l.section_id
             FROM bot_labels l
             LEFT JOIN managed_bots_v31 b ON l.bot_id = b.bot_id;

         INSERT INTO board_label_sections
             SELECT s.section_id, b.workspace_id, s.name, s.position
             FROM bot_label_sections s
             LEFT JOIN managed_bots_v31 b ON s.bot_id = b.bot_id",
    )?;
    copied.into_iter().try_fold(
        members.len() + workspaces.len(),
        |count, payload| match payload {
            Payload::Insert(n) => Ok(count + n),
            _ => Err(TaskStoreError::IncompleteSchema),
        },
    )
}

fn publish(db: &mut Glue<RedbStorage>) -> Result<()> {
    for name in [
        "managed_bots",
        v30::NODE_TABLE,
        v30::LABEL_TABLE,
        v30::LABEL_SECTION_TABLE,
    ] {
        table(name).drop_table().execute(db)?;
    }

    for (from, to) in [
        (REPLACEMENT, "managed_bots"),
        (v30::ISSUE_TABLE, v31::ISSUE_TABLE),
        (v30::LIST_TABLE, v31::LIST_TABLE),
        (v30::BOX_TABLE, v31::BOX_TABLE),
        (v30::ISSUE_LABEL_TABLE, v31::ISSUE_LABEL_TABLE),
        (v30::NODE_EDGE_TABLE, v31::NODE_EDGE_TABLE),
    ] {
        table(from).alter_table().rename_table(to).execute(db)?;
    }

    schema_migration::record(db, 31, Utc::now().naive_utc())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::{
        migrate_to_latest,
        tests::{write_v29, write_v30},
    };

    #[test]
    fn migrates_owners_once_and_preserves_links() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("tasks.redb");
        write_v30(&path);

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        db.execute(
            "INSERT INTO managed_tasks (task_id,display_name,cwd) VALUES
                 ('first','Same','/bots/a'),
                 ('second','Same','/bots/b'),
                 ('task','Task','/task');
             INSERT INTO managed_bots VALUES ('b','second',0),
                 ('a','first',0);
             INSERT INTO bot_nodes VALUES ('i','a','box'),
                 ('box','a',NULL),
                 ('l','a',NULL),
                 ('j','b',NULL),
                 ('closed','a',NULL);
             INSERT INTO bot_issues VALUES ('i','Card','desc',1,2,'task',NULL,NULL,NULL),
                 ('j','Card','desc',1,2,NULL,NULL,NULL,NULL),
                 ('closed','Done','done',NULL,NULL,NULL,123,NULL,NULL);
             INSERT INTO bot_boxes VALUES ('box','Web','blue',-3);
             INSERT INTO bot_lists VALUES ('l','Review','blue',1,1,2,-1,TRUE);
             INSERT INTO bot_labels VALUES ('tag','a','A','teal',0,'section');
             INSERT INTO bot_label_sections VALUES ('section','a','My group',0);
             INSERT INTO bot_issue_labels VALUES ('i','tag');
             INSERT INTO bot_node_edges VALUES ('box','l');
             INSERT INTO bot_schedules VALUES
                 ('old','a','Review','initial','20980101T000000Z',NULL,NULL,'i',NULL),
                 ('run','a','Review','prompt','20990101T000000Z',NULL,5,'i','old');
             INSERT INTO bot_schedule_runs VALUES ('one','old',1,2,'accepted',NULL);
             INSERT INTO bot_task_subscriptions VALUES ('a','task');
             INSERT INTO notes (note_id,name,content,content_version) VALUES ('guide','Guide','Keep',1)",
        )
        .unwrap();

        let board = "SELECT * FROM bot_issues ORDER BY issue_id;
            SELECT * FROM bot_boxes; SELECT * FROM bot_lists;
            SELECT * FROM bot_node_edges; SELECT * FROM bot_issue_labels";
        let shared = "SELECT * FROM managed_tasks ORDER BY task_id;
            SELECT * FROM bot_schedules ORDER BY schedule_id;
            SELECT * FROM bot_schedule_runs; SELECT * FROM bot_task_subscriptions;
            SELECT * FROM notes";
        let before = db.execute(board).unwrap();
        let unchanged = db.execute(shared).unwrap();
        let members = db
            .execute("SELECT bot_id, task_id FROM managed_bots ORDER BY bot_id")
            .unwrap();
        drop(db);

        migrate_to_latest(&path).unwrap();
        migrate_to_latest(&path).unwrap();

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(db.execute(board.replace("bot_", "board_")).unwrap(), before);
        assert_eq!(db.execute(shared).unwrap(), unchanged);

        #[derive(FromGlueRow)]
        struct Row {
            workspace_id: String,
            name: String,
            position: i64,
        }

        let rows = db
            .execute("SELECT * FROM managed_workspaces ORDER BY position")
            .rows_as::<Row>()
            .unwrap();
        assert_eq!(
            db.execute("SELECT bot_id, task_id FROM managed_bots WHERE position=0 ORDER BY bot_id")
                .unwrap(),
            members
        );
        assert_eq!(rows.len(), 2);
        assert_ne!(rows[0].workspace_id, rows[1].workspace_id);

        for (i, row) in rows.into_iter().enumerate() {
            let w = row.workspace_id;
            assert_eq!(Uuid::parse_str(&w).unwrap().get_version_num(), 7);
            assert_eq!(row.name, "Same");
            assert_eq!(row.position, 1024 * i as i64);

            let (bot, node) = if i == 0 { ("a", "i") } else { ("b", "j") };
            for (table, field, id) in [
                ("managed_bots", "bot_id", bot),
                ("board_nodes", "node_id", node),
                ("board_labels", "label_id", "tag"),
                ("board_label_sections", "section_id", "section"),
            ]
            .into_iter()
            .take(if i == 0 { 4 } else { 2 })
            {
                assert_eq!(
                    db.execute(format!(
                        "SELECT workspace_id FROM {table} WHERE {field}='{id}'"
                    ))
                    .unwrap(),
                    db.execute(format!("SELECT '{w}' AS workspace_id")).unwrap()
                );
            }
        }
    }

    #[test]
    fn multi_page_bot_mapping_is_intact_after_close() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("large.redb");
        write_v30(&path);

        let ids = (0..128).map(|i| (Uuid::now_v7(), i)).collect::<Vec<_>>();
        let tasks = ids
            .iter()
            .map(|(_, i)| format!("('task-{i}','Bot {i}','/old/{i}')"))
            .collect::<Vec<_>>()
            .join(",");
        let bots = ids
            .iter()
            .map(|(bot, i)| format!("('{bot}','task-{i}',{i})"))
            .collect::<Vec<_>>()
            .join(",");

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        db.execute(format!(
            "INSERT INTO managed_tasks (task_id,display_name,cwd) VALUES {tasks};
             INSERT INTO managed_bots VALUES {bots}"
        ))
        .unwrap();
        drop(db);

        migrate_to_latest(&path).unwrap();

        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        let members = db
            .execute(
                "SELECT b.bot_id, b.task_id, w.name AS display_name
                 FROM managed_bots b
                 JOIN managed_workspaces w ON w.workspace_id = b.workspace_id
                 ORDER BY w.position",
            )
            .rows_as::<Bot>()
            .unwrap();

        assert_eq!(members.len(), ids.len());
        for (member, (id, index)) in members.into_iter().zip(ids) {
            assert_eq!(member.bot_id, id.to_string());
            assert_eq!(member.task_id, format!("task-{index}"));
            assert_eq!(member.display_name, format!("Bot {index}"));
        }
    }

    #[test]
    fn rejects_wrong_version_and_missing_mapping() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("wrong.redb");
        write_v29(&path);
        assert!(migrate(&path).is_err());
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V29
        );

        let path = tmp.path().join("orphan.redb");
        write_v30(&path);
        let mut db = Glue::new(RedbStorage::new(&path).unwrap());
        db.execute("INSERT INTO bot_nodes VALUES ('n','missing',NULL)")
            .unwrap();
        drop(db);

        assert!(migrate_to_latest(&path).is_err());
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V30
        );
    }
}
