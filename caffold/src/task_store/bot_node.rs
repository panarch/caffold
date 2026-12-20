use super::Result;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::{
        query_builder::{Execute, col, null, table, text},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

pub(super) const TABLE: &str = "bot_nodes";

#[derive(ToGlueRow)]
pub(crate) struct BotNode<'a> {
    pub node_id: &'a str,
    pub bot_id: &'a str,
    pub box_id: Option<&'a str>,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("node_id TEXT PRIMARY KEY")
        .add_column("bot_id TEXT NOT NULL")
        .add_column("box_id TEXT NULL")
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

pub(super) fn set_box<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    parent: Option<&str>,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("node_id").eq(text(id.to_owned())))
        .set("box_id", parent.map_or_else(null, |id| text(id.to_owned())))
        .execute(glue)?;
    Ok(())
}

pub(super) fn move_children<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
    from: &str,
    to: Option<&str>,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(
            col("bot_id")
                .eq(text(bot.to_owned()))
                .and(col("box_id").eq(text(from.to_owned()))),
        )
        .set("box_id", to.map_or_else(null, |id| text(id.to_owned())))
        .execute(glue)?;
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
