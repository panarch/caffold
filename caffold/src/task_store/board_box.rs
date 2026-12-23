use super::Result;
use super::board_node;
use gluesql::{
    FromGlueRow,
    core::{
        data::Value,
        query_builder::{Execute, col, table, text, value},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

const TABLE: &str = "board_boxes";

#[derive(Clone, Debug, PartialEq, Eq, FromGlueRow, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BoardBox {
    pub box_id: String,
    pub parent_box_id: Option<String>,
    #[serde(skip)]
    pub workspace_id: String,
    pub name: String,
    pub color: String,
    pub position: i64,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("box_id TEXT PRIMARY KEY")
        .add_column("name TEXT NOT NULL")
        .add_column("color TEXT NOT NULL")
        .add_column("position INTEGER NOT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[BoardBox],
) -> Result<()> {
    if !rows.is_empty() {
        let values = rows
            .iter()
            .map(|row| {
                vec![
                    text(row.box_id.clone()),
                    text(row.name.clone()),
                    text(row.color.clone()),
                    value(Value::I64(row.position)),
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
            .filter(col("box_id").in_list(ids.iter().cloned().map(text).collect::<Vec<_>>()))
            .execute(glue)?;
    }
    Ok(())
}

pub(super) fn delete<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>, id: &str) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(col("box_id").eq(text(id.to_owned())))
        .execute(glue)?;
    Ok(())
}

pub(super) fn update<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    row: &BoardBox,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("box_id").eq(text(row.box_id.clone())))
        .set("name", text(row.name.clone()))
        .set("color", text(row.color.clone()))
        .set("position", value(Value::I64(row.position)))
        .execute(glue)?;
    Ok(())
}

pub(super) fn list<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
) -> Result<Vec<BoardBox>> {
    Ok(table(TABLE)
        .select()
        .join(board_node::TABLE)
        .on(col("board_boxes.box_id")
            .eq(col("node_id"))
            .and(col("workspace_id").eq(text(workspace.to_owned()))))
        .project(vec![
            col("board_boxes.box_id").alias_as("box_id"),
            col("board_nodes.box_id").alias_as("parent_box_id"),
            col("workspace_id").alias_as("workspace_id"),
            col("name").alias_as("name"),
            col("color").alias_as("color"),
            col("position").alias_as("position"),
        ])
        .order_by(vec![col("position").asc(), col("board_boxes.box_id").asc()])
        .execute(glue)
        .rows_as::<BoardBox>()?)
}
