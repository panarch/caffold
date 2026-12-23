use super::Result;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::{
        query_builder::{Execute, ExprNode, col, table, text},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

const TABLE: &str = "board_issue_labels";

#[derive(Clone, Debug, PartialEq, Eq, FromGlueRow, ToGlueRow, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BoardIssueLabel {
    pub issue_id: String,
    pub label_id: String,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("issue_id TEXT NOT NULL")
        .add_column("label_id TEXT NOT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[BoardIssueLabel],
) -> Result<()> {
    if !rows.is_empty() {
        table(TABLE).insert().values_from(rows)?.execute(glue)?;
    }
    Ok(())
}

fn connected(ids: &[String]) -> ExprNode<'static> {
    col("issue_id").in_list(ids.iter().cloned().map(text).collect::<Vec<_>>())
}

pub(super) fn connected_rows<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    ids: &[String],
) -> Result<Vec<BoardIssueLabel>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    Ok(table(TABLE)
        .select()
        .filter(connected(ids))
        .execute(glue)
        .rows_as::<BoardIssueLabel>()?)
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

pub(super) fn remove_label<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(col("label_id").eq(text(id.to_owned())))
        .execute(glue)?;
    Ok(())
}
