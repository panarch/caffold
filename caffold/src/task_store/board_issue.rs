use super::board_node;
use super::{Result, TaskStoreError};
use gluesql::{
    FromGlueRow,
    core::{
        data::Value,
        executor::Payload,
        query_builder::{Execute, col, null, table, text, value},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};
use std::collections::HashSet;

#[cfg(test)]
pub(crate) use tests::take_issue_updates;

const TABLE: &str = "board_issues";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct BoardIssue<Position = i64> {
    pub issue_id: String,
    pub workspace_id: String,
    pub title: String,
    pub description: String,
    pub task_id: Option<String>,
    pub bot_id: Option<String>,
    pub placement: IssuePlacement<Position>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum IssuePlacement<Position = i64> {
    Card {
        row: i32,
        column: i32,
        box_id: Option<String>,
    },
    List {
        list_id: String,
        position: Position,
    },
    Closed {
        at: i64,
    },
}

impl IssuePlacement {
    pub(crate) fn box_id(&self) -> Option<&str> {
        match self {
            Self::Card { box_id, .. } => box_id.as_deref(),
            _ => None,
        }
    }

    pub(crate) fn closed_at(&self) -> Option<i64> {
        match self {
            Self::Closed { at } => Some(*at),
            _ => None,
        }
    }
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("issue_id TEXT PRIMARY KEY")
        .add_column("title TEXT NOT NULL")
        .add_column("description TEXT NOT NULL")
        .add_column("row_index INTEGER NULL")
        .add_column("column_index INTEGER NULL")
        .add_column("task_id TEXT NULL")
        .add_column("closed_at INTEGER NULL")
        .add_column("list_id TEXT NULL")
        .add_column("list_position INTEGER NULL")
        .add_column("bot_id TEXT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[BoardIssue],
) -> Result<()> {
    if !rows.is_empty() {
        let values = rows
            .iter()
            .map(|row| {
                let r = BoardIssueRow::from(row);
                vec![
                    text(r.issue_id),
                    text(r.title),
                    text(r.description),
                    r.row_index.map_or_else(null, |n| value(Value::I64(n))),
                    r.column_index.map_or_else(null, |n| value(Value::I64(n))),
                    r.task_id.map_or_else(null, text),
                    r.closed_at.map_or_else(null, |n| value(Value::I64(n))),
                    r.list_id.map_or_else(null, text),
                    r.list_position.map_or_else(null, |n| value(Value::I64(n))),
                    r.bot_id.map_or_else(null, text),
                ]
            })
            .collect();
        table(TABLE).insert().values(values).execute(glue)?;
    }
    Ok(())
}

pub(super) fn remove_workspace<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    ids: &[String],
) -> Result<()> {
    if !ids.is_empty() {
        table(TABLE)
            .delete()
            .filter(col("issue_id").in_list(ids.iter().cloned().map(text).collect::<Vec<_>>()))
            .execute(glue)?;
    }
    Ok(())
}

pub(super) fn delete<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>, id: &str) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(col("issue_id").eq(text(id.to_owned())))
        .execute(glue)?;
    Ok(())
}

pub(super) fn update<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    issue: &BoardIssue,
) -> Result<()> {
    let row = BoardIssueRow::from(issue);
    let updated = table(TABLE)
        .update()
        .filter(col("issue_id").eq(text(row.issue_id)))
        .set("list_id", row.list_id.map_or_else(null, text))
        .set(
            "list_position",
            row.list_position
                .map_or_else(null, |v| value(Value::I64(v))),
        )
        .set("title", text(row.title))
        .set("description", text(row.description))
        .set(
            "row_index",
            row.row_index.map_or_else(null, |v| value(Value::I64(v))),
        )
        .set(
            "column_index",
            row.column_index.map_or_else(null, |v| value(Value::I64(v))),
        )
        .set("task_id", row.task_id.map_or_else(null, text))
        .set("bot_id", row.bot_id.map_or_else(null, text))
        .set(
            "closed_at",
            row.closed_at.map_or_else(null, |at| value(Value::I64(at))),
        )
        .execute(glue)?;
    expect_single_update(updated)?;

    #[cfg(test)]
    tests::record_update(&issue.issue_id);
    Ok(())
}

pub(super) fn set_position<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    list: &str,
    position: i64,
) -> Result<()> {
    let updated = table(TABLE)
        .update()
        .filter(
            col("issue_id")
                .eq(text(id.to_owned()))
                .and(col("list_id").eq(text(list.to_owned()))),
        )
        .set("list_position", value(Value::I64(position)))
        .execute(glue)?;
    expect_single_update(updated)?;

    #[cfg(test)]
    tests::record_update(id);
    Ok(())
}

fn expect_single_update(payload: Payload) -> Result<()> {
    match payload {
        Payload::Update(1) => Ok(()),
        _ => Err(TaskStoreError::UnexpectedPayload),
    }
}

pub(super) fn get<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
) -> Result<Option<BoardIssue>> {
    table(TABLE)
        .select()
        .join(board_node::TABLE)
        .on(col("issue_id").eq(col("node_id")))
        .filter(col("issue_id").eq(text(id.to_owned())))
        .execute(glue)
        .rows_as::<BoardIssueRow>()?
        .pop()
        .map(BoardIssue::try_from)
        .transpose()
}

pub(super) fn by_ids<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
    ids: &[String],
) -> Result<Vec<BoardIssue>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    table(TABLE)
        .select()
        .join(board_node::TABLE)
        .on(col("issue_id")
            .eq(col("node_id"))
            .and(col("workspace_id").eq(text(workspace.to_owned()))))
        .filter(col("issue_id").in_list(ids.iter().cloned().map(text).collect::<Vec<_>>()))
        .execute(glue)
        .rows_as::<BoardIssueRow>()?
        .into_iter()
        .map(BoardIssue::try_from)
        .collect()
}

pub(super) fn open<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
) -> Result<Vec<BoardIssue>> {
    table(TABLE)
        .select()
        .join(board_node::TABLE)
        .on(col("issue_id")
            .eq(col("node_id"))
            .and(col("workspace_id").eq(text(workspace.to_owned()))))
        .filter(col("closed_at").is_null())
        .execute(glue)
        .rows_as::<BoardIssueRow>()?
        .into_iter()
        .map(BoardIssue::try_from)
        .collect()
}

pub(super) fn list_positions<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
    lists: &HashSet<&str>,
) -> Result<Vec<(String, i64)>> {
    #[derive(FromGlueRow)]
    struct Member {
        list_id: String,
        list_position: i64,
    }

    if lists.is_empty() {
        return Ok(Vec::new());
    }

    let ids = lists
        .iter()
        .map(|id| text((*id).to_owned()))
        .collect::<Vec<_>>();
    let rows = table(TABLE)
        .select()
        .join(board_node::TABLE)
        .on(col("issue_id")
            .eq(col("node_id"))
            .and(col("workspace_id").eq(text(workspace.to_owned()))))
        .filter(col("closed_at").is_null().and(col("list_id").in_list(ids)))
        .project(vec![col("list_id"), col("list_position")])
        .order_by(vec![col("list_position").asc()])
        .execute(glue)
        .rows_as::<Member>()?;

    Ok(rows
        .into_iter()
        .map(|r| (r.list_id, r.list_position))
        .collect())
}

// Issue IDs are time-ordered, so each workspace's issues stay in creation order
// wherever they move on the board.
pub(super) fn open_for_task<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    task: &str,
) -> Result<Vec<BoardIssue>> {
    table(TABLE)
        .select()
        .join(board_node::TABLE)
        .on(col("issue_id").eq(col("node_id")))
        .filter(
            col("task_id")
                .eq(text(task.to_owned()))
                .and(col("closed_at").is_null()),
        )
        .order_by(vec![col("workspace_id").asc(), col("issue_id").asc()])
        .execute(glue)
        .rows_as::<BoardIssueRow>()?
        .into_iter()
        .map(BoardIssue::try_from)
        .collect()
}

pub(super) fn page<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
    before: Option<(i64, &str)>,
    limit: i64,
) -> Result<Vec<BoardIssue>> {
    let mut filter = col("closed_at").is_not_null();
    if let Some((at, id)) = before {
        let time = col("closed_at");
        let key = value(Value::I64(at));
        filter = filter.and(
            time.clone()
                .lt(key.clone())
                .or(time.eq(key).and(col("issue_id").lt(text(id.to_owned())))),
        );
    }
    table(TABLE)
        .select()
        .join(board_node::TABLE)
        .on(col("issue_id")
            .eq(col("node_id"))
            .and(col("workspace_id").eq(text(workspace.to_owned()))))
        .filter(filter)
        .order_by(vec![col("closed_at").desc(), col("issue_id").desc()])
        .limit(limit)
        .execute(glue)
        .rows_as::<BoardIssueRow>()?
        .into_iter()
        .map(BoardIssue::try_from)
        .collect()
}

pub(super) fn clear_task<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    task: &str,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("task_id").eq(text(task.to_owned())))
        .set("task_id", null())
        .execute(glue)?;
    Ok(())
}

pub(super) fn clear_bot<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("bot_id").eq(text(bot.to_owned())))
        .set("bot_id", null())
        .execute(glue)?;
    Ok(())
}

pub(super) fn closed_task_ids<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
) -> Result<Vec<String>> {
    #[derive(FromGlueRow)]
    struct Id {
        task_id: String,
    }

    Ok(table(TABLE)
        .select()
        .join(board_node::TABLE)
        .on(col("issue_id")
            .eq(col("node_id"))
            .and(col("workspace_id").eq(text(workspace.to_owned()))))
        .filter(
            col("closed_at")
                .is_not_null()
                .and(col("task_id").is_not_null()),
        )
        .project(vec![col("task_id")])
        .execute(glue)
        .rows_as::<Id>()?
        .into_iter()
        .map(|r| r.task_id)
        .collect())
}

#[derive(FromGlueRow)]
struct BoardIssueRow {
    issue_id: String,
    workspace_id: String,
    title: String,
    description: String,
    row_index: Option<i64>,
    column_index: Option<i64>,
    task_id: Option<String>,
    bot_id: Option<String>,
    closed_at: Option<i64>,
    box_id: Option<String>,
    list_id: Option<String>,
    list_position: Option<i64>,
}

impl TryFrom<BoardIssueRow> for BoardIssue {
    type Error = TaskStoreError;

    fn try_from(row: BoardIssueRow) -> Result<Self> {
        let placement = match (
            row.closed_at,
            row.row_index,
            row.column_index,
            row.box_id,
            row.list_id,
            row.list_position,
        ) {
            (None, Some(r), Some(c), box_id, None, None) => IssuePlacement::Card {
                row: i32::try_from(r).map_err(|_| invalid_placement())?,
                column: i32::try_from(c).map_err(|_| invalid_placement())?,
                box_id,
            },
            (None, None, None, None, Some(list_id), Some(position)) => {
                IssuePlacement::List { list_id, position }
            }
            (Some(at), None, None, None, None, None) => IssuePlacement::Closed { at },
            _ => return Err(invalid_placement()),
        };

        Ok(Self {
            issue_id: row.issue_id,
            workspace_id: row.workspace_id,
            title: row.title,
            description: row.description,
            task_id: row.task_id,
            bot_id: row.bot_id,
            placement,
        })
    }
}

impl From<&BoardIssue> for BoardIssueRow {
    fn from(issue: &BoardIssue) -> Self {
        let mut row = Self {
            issue_id: issue.issue_id.clone(),
            workspace_id: issue.workspace_id.clone(),
            title: issue.title.clone(),
            description: issue.description.clone(),
            task_id: issue.task_id.clone(),
            bot_id: issue.bot_id.clone(),
            row_index: None,
            column_index: None,
            box_id: None,
            list_id: None,
            list_position: None,
            closed_at: None,
        };

        match &issue.placement {
            IssuePlacement::Card {
                row: r,
                column,
                box_id,
            } => {
                row.row_index = Some(i64::from(*r));
                row.column_index = Some(i64::from(*column));
                row.box_id = box_id.clone();
            }
            IssuePlacement::List { list_id, position } => {
                row.list_id = Some(list_id.clone());
                row.list_position = Some(*position);
            }
            IssuePlacement::Closed { at } => row.closed_at = Some(*at),
        }

        row
    }
}

fn invalid_placement() -> TaskStoreError {
    TaskStoreError::InvalidRow("board_issues placement")
}

#[cfg(test)]
mod tests {
    use super::*;
    use gluesql::prelude::MemoryStorage;
    use std::cell::RefCell;

    fn memory() -> Glue<MemoryStorage> {
        let mut glue = Glue::new(MemoryStorage::default());
        create_table(&mut glue).unwrap();
        crate::task_store::board_node::create_table(&mut glue).unwrap();
        glue.execute("INSERT INTO board_nodes (node_id,workspace_id) VALUES ('i','b'),('a','workspace'),('b','workspace'),('c','workspace'),('d','workspace'),('e','other')").unwrap();
        glue
    }

    #[test]
    fn a_shift_only_updates_a_member_of_the_expected_list() {
        let mut glue = memory();
        let mut issue = BoardIssue {
            issue_id: "i".into(),
            workspace_id: "b".into(),
            title: "Test".into(),
            description: String::new(),
            task_id: Some("t".into()),
            bot_id: Some("m".into()),
            placement: IssuePlacement::Card {
                row: i32::MIN,
                column: i32::MAX,
                box_id: Some("box".into()),
            },
        };

        board_node::set_box(&mut glue, "i", issue.placement.box_id()).unwrap();
        insert(&mut glue, std::slice::from_ref(&issue)).unwrap();
        assert!(matches!(
            set_position(&mut glue, "i", "l", 1),
            Err(TaskStoreError::UnexpectedPayload)
        ));
        assert_eq!(get(&mut glue, "i").unwrap().unwrap(), issue);

        issue.placement = IssuePlacement::List {
            list_id: "l".into(),
            position: 0,
        };
        board_node::set_box(&mut glue, "i", None).unwrap();
        update(&mut glue, &issue).unwrap();
        assert!(matches!(
            set_position(&mut glue, "i", "other", 1),
            Err(TaskStoreError::UnexpectedPayload)
        ));
        assert_eq!(get(&mut glue, "i").unwrap().unwrap(), issue);

        set_position(&mut glue, "i", "l", -1).unwrap();
        assert_eq!(
            get(&mut glue, "i").unwrap().unwrap().placement,
            IssuePlacement::List {
                list_id: "l".into(),
                position: -1
            }
        );

        issue.placement = IssuePlacement::Closed { at: 10 };
        update(&mut glue, &issue).unwrap();
        assert!(matches!(
            set_position(&mut glue, "i", "l", 2),
            Err(TaskStoreError::UnexpectedPayload)
        ));
        assert_eq!(get(&mut glue, "i").unwrap().unwrap(), issue);
    }

    #[test]
    fn list_positions_read_only_the_requested_lists_of_one_bot_in_signed_order() {
        let mut glue = memory();
        glue.execute(
            "INSERT INTO board_issues VALUES
              ('a','A','',NULL,NULL,NULL,NULL,'one',9,NULL),
              ('b','B','',NULL,NULL,NULL,NULL,'one',-2,NULL),
              ('c','C','',NULL,NULL,NULL,NULL,'two',0,NULL),
              ('d','D','',NULL,NULL,NULL,NULL,'other',1,NULL),
              ('e','E','',NULL,NULL,NULL,NULL,'one',2,NULL)",
        )
        .unwrap();

        let positions =
            list_positions(&mut glue, "workspace", &HashSet::from(["one", "two"])).unwrap();

        assert_eq!(
            positions,
            [("one".into(), -2), ("two".into(), 0), ("one".into(), 9)]
        );
    }

    #[test]
    fn rejects_out_of_range_card_coordinates_before_returning_an_issue() {
        let mut glue = memory();
        glue.execute(
            "INSERT INTO board_issues VALUES ('i','Card','',2147483648,0,NULL,NULL,NULL,NULL,NULL)",
        )
        .unwrap();
        assert!(matches!(
            get(&mut glue, "i"),
            Err(TaskStoreError::InvalidRow("board_issues placement"))
        ));

        glue.execute("UPDATE board_issues SET row_index = 0, column_index = -2147483649")
            .unwrap();
        assert!(matches!(
            open(&mut glue, "b"),
            Err(TaskStoreError::InvalidRow("board_issues placement"))
        ));
    }

    #[test]
    fn rejects_incomplete_or_mixed_list_placement() {
        let mut glue = memory();
        glue.execute(
            "INSERT INTO board_issues VALUES ('i','Member','',NULL,NULL,NULL,NULL,'l',NULL,NULL)",
        )
        .unwrap();
        assert!(matches!(
            get(&mut glue, "i"),
            Err(TaskStoreError::InvalidRow("board_issues placement"))
        ));

        glue.execute(
            "UPDATE board_issues SET list_position = 0; UPDATE board_nodes SET box_id = 'box'",
        )
        .unwrap();
        assert!(matches!(
            open(&mut glue, "b"),
            Err(TaskStoreError::InvalidRow("board_issues placement"))
        ));

        glue.execute("UPDATE board_nodes SET box_id = NULL; UPDATE board_issues SET row_index = 0, column_index = 0")
            .unwrap();
        assert!(matches!(
            open(&mut glue, "b"),
            Err(TaskStoreError::InvalidRow("board_issues placement"))
        ));
    }

    #[test]
    fn rejects_a_closed_issue_that_kept_its_cell() {
        let mut glue = memory();
        glue.execute(
            "INSERT INTO board_issues VALUES ('i','Closed','',1,2,NULL,10,NULL,NULL,NULL)",
        )
        .unwrap();

        assert!(matches!(
            page(&mut glue, "b", None, 20),
            Err(TaskStoreError::InvalidRow("board_issues placement"))
        ));
    }

    // Both UPDATE paths write list_position. Record only confirmed writes on
    // this test thread, including writes a transaction later rolls back.
    thread_local! {
        static ISSUE_UPDATES: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    }

    pub(super) fn record_update(id: &str) {
        ISSUE_UPDATES.with_borrow_mut(|ids| ids.push(id.to_owned()));
    }

    pub(crate) fn take_issue_updates() -> Vec<String> {
        ISSUE_UPDATES.with(RefCell::take)
    }
}
