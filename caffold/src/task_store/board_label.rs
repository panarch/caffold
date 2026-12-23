use super::Result;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::{
        data::Value,
        query_builder::{Execute, col, null, table, text, value},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

const TABLE: &str = "board_labels";

#[derive(Clone, Debug, PartialEq, Eq, FromGlueRow, ToGlueRow, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BoardLabel {
    pub label_id: String,
    #[serde(skip)]
    pub workspace_id: String,
    pub name: String,
    pub color: String,
    pub position: i64,
    pub section_id: Option<String>,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("label_id TEXT PRIMARY KEY")
        .add_column("workspace_id TEXT NOT NULL")
        .add_column("name TEXT NOT NULL")
        .add_column("color TEXT NOT NULL")
        .add_column("position INTEGER NOT NULL")
        .add_column("section_id TEXT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[BoardLabel],
) -> Result<()> {
    if !rows.is_empty() {
        table(TABLE).insert().values_from(rows)?.execute(glue)?;
    }
    Ok(())
}

pub(super) fn remove_workspace<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(col("workspace_id").eq(text(workspace.to_owned())))
        .execute(glue)?;
    Ok(())
}

pub(super) fn delete<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>, id: &str) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(col("label_id").eq(text(id.to_owned())))
        .execute(glue)?;
    Ok(())
}

pub(super) fn update<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    row: &BoardLabel,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("label_id").eq(text(row.label_id.clone())))
        .set("name", text(row.name.clone()))
        .set("color", text(row.color.clone()))
        .set("position", value(Value::I64(row.position)))
        .set("section_id", row.section_id.clone().map_or_else(null, text))
        .execute(glue)?;
    Ok(())
}

pub(super) fn list<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
) -> Result<Vec<BoardLabel>> {
    Ok(table(TABLE)
        .select()
        .filter(col("workspace_id").eq(text(workspace.to_owned())))
        .order_by(vec![col("position").asc(), col("label_id").asc()])
        .execute(glue)
        .rows_as::<BoardLabel>()?)
}
