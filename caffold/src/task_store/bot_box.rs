use super::Result;
use super::bot_node;
use gluesql::{
    FromGlueRow,
    core::{
        data::Value,
        query_builder::{Execute, col, table, text, value},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

const TABLE: &str = "bot_boxes";

#[derive(Clone, Debug, PartialEq, Eq, FromGlueRow, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotBox {
    pub box_id: String,
    #[serde(skip)]
    pub bot_id: String,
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
    rows: &[BotBox],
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

pub(super) fn remove_bot<S: GStore + GStoreMut + Planner>(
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
    row: &BotBox,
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
    bot: &str,
) -> Result<Vec<BotBox>> {
    Ok(table(TABLE)
        .select()
        .join(bot_node::TABLE)
        .on(col("box_id")
            .eq(col("node_id"))
            .and(col("bot_id").eq(text(bot.to_owned()))))
        .order_by(vec![col("position").asc(), col("box_id").asc()])
        .execute(glue)
        .rows_as::<BotBox>()?)
}
