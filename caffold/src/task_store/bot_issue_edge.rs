use super::Result;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::{
        query_builder::{Execute, ExprNode, col, null, table, text},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

const TABLE: &str = "bot_issue_edges";

#[derive(Clone, Debug, PartialEq, Eq, FromGlueRow, ToGlueRow, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotIssueEdge {
    pub source_issue_id: String,
    pub target_issue_id: String,
    pub label_id: Option<String>,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("source_issue_id TEXT NOT NULL")
        .add_column("target_issue_id TEXT NOT NULL")
        .add_column("label_id TEXT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[BotIssueEdge],
) -> Result<()> {
    if !rows.is_empty() {
        table(TABLE).insert().values_from(rows)?.execute(glue)?;
    }
    Ok(())
}

fn connected(ids: &[String]) -> ExprNode<'static> {
    col("source_issue_id")
        .in_list(ids.iter().cloned().map(text).collect::<Vec<_>>())
        .or(col("target_issue_id").in_list(ids.iter().cloned().map(text).collect::<Vec<_>>()))
}

pub(super) fn connected_rows<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    ids: &[String],
) -> Result<Vec<BotIssueEdge>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    Ok(table(TABLE)
        .select()
        .filter(connected(ids))
        .execute(glue)
        .rows_as::<BotIssueEdge>()?)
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

pub(super) fn clear_label<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("label_id").eq(text(id.to_owned())))
        .set("label_id", null())
        .execute(glue)?;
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
            col("source_issue_id")
                .eq(text(source.to_owned()))
                .and(col("target_issue_id").eq(text(target.to_owned()))),
        )
        .execute(glue)?;
    Ok(())
}
