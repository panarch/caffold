use super::Result;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::{
        query_builder::{Execute, ExprNode, col, table, text},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

const TABLE: &str = "board_node_edges";

#[derive(Clone, Debug, PartialEq, Eq, Hash, FromGlueRow, ToGlueRow, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BoardNodeEdge {
    pub source_node_id: String,
    pub target_node_id: String,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("source_node_id TEXT NOT NULL")
        .add_column("target_node_id TEXT NOT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[BoardNodeEdge],
) -> Result<()> {
    if !rows.is_empty() {
        table(TABLE).insert().values_from(rows)?.execute(glue)?;
    }
    Ok(())
}

fn connected(ids: &[String]) -> ExprNode<'static> {
    col("source_node_id")
        .in_list(ids.iter().cloned().map(text).collect::<Vec<_>>())
        .or(col("target_node_id").in_list(ids.iter().cloned().map(text).collect::<Vec<_>>()))
}

pub(super) fn connected_rows<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    ids: &[String],
) -> Result<Vec<BoardNodeEdge>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    Ok(table(TABLE)
        .select()
        .filter(connected(ids))
        .execute(glue)
        .rows_as::<BoardNodeEdge>()?)
}

pub(super) fn remove<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    ids: &[String],
) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    table(TABLE).delete().filter(connected(ids)).execute(glue)?;
    Ok(())
}

pub(super) fn delete<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    source: &str,
    target: &str,
) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(
            col("source_node_id")
                .eq(text(source.to_owned()))
                .and(col("target_node_id").eq(text(target.to_owned()))),
        )
        .execute(glue)?;
    Ok(())
}
