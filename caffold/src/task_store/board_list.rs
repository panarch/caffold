use super::board_node;
use super::{Result, TaskStoreError};
use gluesql::{
    FromGlueRow,
    core::{
        data::Value,
        query_builder::{Execute, col, table, text, value},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

const TABLE: &str = "board_lists";

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BoardList {
    pub list_id: String,
    pub parent_box_id: Option<String>,
    #[serde(skip)]
    pub workspace_id: String,
    pub name: String,
    pub color: String,
    #[serde(flatten)]
    pub bounds: ListBounds,
    pub position: i64,
    pub join_left: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListBounds {
    row: i32,
    column: i32,
    row_span: i64,
}

impl ListBounds {
    pub(crate) fn new(row: i32, column: i32, row_span: i64) -> Option<Self> {
        // Compare before adding. Even the exclusive end of a valid list may exceed i32::MAX.
        let available = i64::from(i32::MAX) - i64::from(row) + 1;
        (2..=available).contains(&row_span).then_some(Self {
            row,
            column,
            row_span,
        })
    }

    pub(crate) fn row(self) -> i32 {
        self.row
    }

    pub(crate) fn column(self) -> i32 {
        self.column
    }

    pub(crate) fn row_span(self) -> i64 {
        self.row_span
    }
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("list_id TEXT PRIMARY KEY")
        .add_column("name TEXT NOT NULL")
        .add_column("color TEXT NOT NULL")
        .add_column("row_index INTEGER NOT NULL")
        .add_column("column_index INTEGER NOT NULL")
        .add_column("row_span INTEGER NOT NULL")
        .add_column("position INTEGER NOT NULL")
        .add_column("join_left BOOLEAN NOT NULL DEFAULT FALSE")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[BoardList],
) -> Result<()> {
    if !rows.is_empty() {
        let values = rows
            .iter()
            .map(|row| {
                let r = BoardListRow::from(row);
                vec![
                    text(r.list_id),
                    text(r.name),
                    text(r.color),
                    value(Value::I64(r.row_index)),
                    value(Value::I64(r.column_index)),
                    value(Value::I64(r.row_span)),
                    value(Value::I64(r.position)),
                    value(Value::Bool(r.join_left)),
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
            .filter(col("list_id").in_list(ids.iter().cloned().map(text).collect::<Vec<_>>()))
            .execute(glue)?;
    }
    Ok(())
}

pub(super) fn delete<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>, id: &str) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(col("list_id").eq(text(id.to_owned())))
        .execute(glue)?;
    Ok(())
}

pub(super) fn update<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    list: &BoardList,
) -> Result<()> {
    let row = BoardListRow::from(list);
    table(TABLE)
        .update()
        .filter(col("list_id").eq(text(row.list_id)))
        .set("name", text(row.name))
        .set("color", text(row.color))
        .set("row_index", value(Value::I64(row.row_index)))
        .set("column_index", value(Value::I64(row.column_index)))
        .set("row_span", value(Value::I64(row.row_span)))
        .set("position", value(Value::I64(row.position)))
        .set("join_left", value(Value::Bool(row.join_left)))
        .execute(glue)?;
    Ok(())
}

pub(super) fn list<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
) -> Result<Vec<BoardList>> {
    table(TABLE)
        .select()
        .join(board_node::TABLE)
        .on(col("list_id")
            .eq(col("node_id"))
            .and(col("workspace_id").eq(text(workspace.to_owned()))))
        .order_by(vec![col("position").asc(), col("list_id").asc()])
        .execute(glue)
        .rows_as::<BoardListRow>()?
        .into_iter()
        .map(BoardList::try_from)
        .collect()
}

#[derive(FromGlueRow)]
struct BoardListRow {
    list_id: String,
    box_id: Option<String>,
    workspace_id: String,
    name: String,
    color: String,
    row_index: i64,
    column_index: i64,
    row_span: i64,
    position: i64,
    join_left: bool,
}

impl From<&BoardList> for BoardListRow {
    fn from(list: &BoardList) -> Self {
        Self {
            list_id: list.list_id.clone(),
            box_id: list.parent_box_id.clone(),
            workspace_id: list.workspace_id.clone(),
            name: list.name.clone(),
            color: list.color.clone(),
            row_index: i64::from(list.bounds.row),
            column_index: i64::from(list.bounds.column),
            row_span: list.bounds.row_span,
            position: list.position,
            join_left: list.join_left,
        }
    }
}

impl TryFrom<BoardListRow> for BoardList {
    type Error = TaskStoreError;

    fn try_from(row: BoardListRow) -> Result<Self> {
        let invalid = || TaskStoreError::InvalidRow("board_lists bounds");
        let top = i32::try_from(row.row_index).map_err(|_| invalid())?;
        let column = i32::try_from(row.column_index).map_err(|_| invalid())?;
        let bounds = ListBounds::new(top, column, row.row_span).ok_or_else(invalid)?;

        Ok(Self {
            list_id: row.list_id,
            parent_box_id: row.box_id,
            workspace_id: row.workspace_id,
            name: row.name,
            color: row.color,
            bounds,
            position: row.position,
            join_left: row.join_left,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gluesql::prelude::MemoryStorage;

    #[test]
    fn stored_lists_must_fit_the_signed_grid_including_their_last_cell() {
        let mut glue = Glue::new(MemoryStorage::default());
        create_table(&mut glue).unwrap();
        crate::task_store::board_node::create_table(&mut glue).unwrap();
        glue.execute("INSERT INTO board_nodes VALUES ('l','b',NULL)")
            .unwrap();

        glue.execute(
            "INSERT INTO board_lists VALUES ('l', 'QA', 'gray', -2147483648, 2147483647, 4294967296, 0, FALSE)"
        ).unwrap();
        let lists = list(&mut glue, "b").unwrap();
        assert_eq!(lists[0].bounds.row(), i32::MIN);
        assert_eq!(lists[0].bounds.column(), i32::MAX);
        assert_eq!(lists[0].bounds.row_span(), 4294967296);

        glue.execute("UPDATE board_lists SET row_span = 4294967297")
            .unwrap();
        assert!(matches!(
            list(&mut glue, "b"),
            Err(TaskStoreError::InvalidRow("board_lists bounds"))
        ));

        glue.execute("UPDATE board_lists SET row_span = 1").unwrap();
        assert!(matches!(
            list(&mut glue, "b"),
            Err(TaskStoreError::InvalidRow("board_lists bounds"))
        ));

        glue.execute("UPDATE board_lists SET row_span = 2, column_index = 2147483648")
            .unwrap();
        assert!(matches!(
            list(&mut glue, "b"),
            Err(TaskStoreError::InvalidRow("board_lists bounds"))
        ));
    }
}
