use super::Result;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::{
        query_builder::{Execute, col, table, text},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

pub(super) const TABLE: &str = "bot_nodes";

#[derive(ToGlueRow)]
pub(crate) struct BotNode<'a> {
    pub node_id: &'a str,
    pub bot_id: &'a str,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("node_id TEXT PRIMARY KEY")
        .add_column("bot_id TEXT NOT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[BotNode<'_>],
) -> Result<()> {
    if !rows.is_empty() {
        table(TABLE).insert().values_from(rows)?.execute(glue)?;
    }
    Ok(())
}

pub(super) fn ids<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
) -> Result<Vec<String>> {
    #[derive(FromGlueRow)]
    struct Id {
        node_id: String,
    }

    Ok(table(TABLE)
        .select()
        .filter(col("bot_id").eq(text(bot.to_owned())))
        .project(vec![col("node_id")])
        .execute(glue)
        .rows_as::<Id>()?
        .into_iter()
        .map(|row| row.node_id)
        .collect())
}

pub(super) fn remove<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    ids: &[String],
) -> Result<()> {
    if !ids.is_empty() {
        table(TABLE)
            .delete()
            .filter(col("node_id").in_list(ids.iter().cloned().map(text).collect::<Vec<_>>()))
            .execute(glue)?;
    }
    Ok(())
}
