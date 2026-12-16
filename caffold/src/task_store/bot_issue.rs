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

const TABLE: &str = "bot_issues";

#[derive(Clone, Debug, PartialEq, Eq, FromGlueRow, ToGlueRow, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotIssue {
    pub issue_id: String,
    #[serde(skip)]
    pub bot_id: String,
    pub title: String,
    pub description: String,
    #[serde(rename = "row")]
    pub row_index: i64,
    #[serde(rename = "column")]
    pub column_index: i64,
    pub task_id: Option<String>,
    pub closed_at: Option<i64>,
    pub box_id: Option<String>,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("issue_id TEXT PRIMARY KEY")
        .add_column("bot_id TEXT NOT NULL")
        .add_column("title TEXT NOT NULL")
        .add_column("description TEXT NOT NULL")
        .add_column("row_index INTEGER NOT NULL")
        .add_column("column_index INTEGER NOT NULL")
        .add_column("task_id TEXT NULL")
        .add_column("closed_at INTEGER NULL")
        .add_column("box_id TEXT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[BotIssue],
) -> Result<()> {
    if !rows.is_empty() {
        table(TABLE).insert().values_from(rows)?.execute(glue)?;
    }
    Ok(())
}

pub(super) fn remove_bot<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(col("bot_id").eq(text(bot.to_owned())))
        .execute(glue)?;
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
    row: &BotIssue,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("issue_id").eq(text(row.issue_id.clone())))
        .set("box_id", row.box_id.clone().map_or_else(null, text))
        .set("title", text(row.title.clone()))
        .set("description", text(row.description.clone()))
        .set("row_index", value(Value::I64(row.row_index)))
        .set("column_index", value(Value::I64(row.column_index)))
        .set("task_id", row.task_id.clone().map_or_else(null, text))
        .set(
            "closed_at",
            row.closed_at.map_or_else(null, |at| value(Value::I64(at))),
        )
        .execute(glue)?;
    Ok(())
}

pub(super) fn get<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
) -> Result<Option<BotIssue>> {
    Ok(table(TABLE)
        .select()
        .filter(col("issue_id").eq(text(id.to_owned())))
        .execute(glue)
        .rows_as::<BotIssue>()?
        .pop())
}

pub(super) fn open<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
) -> Result<Vec<BotIssue>> {
    Ok(table(TABLE)
        .select()
        .filter(
            col("bot_id")
                .eq(text(bot.to_owned()))
                .and(col("closed_at").is_null()),
        )
        .order_by(vec![col("row_index").asc(), col("column_index").asc()])
        .execute(glue)
        .rows_as::<BotIssue>()?)
}

pub(super) fn ids<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
) -> Result<Vec<String>> {
    #[derive(FromGlueRow)]
    struct Id {
        issue_id: String,
    }
    Ok(table(TABLE)
        .select()
        .filter(col("bot_id").eq(text(bot.to_owned())))
        .project(vec![col("issue_id")])
        .execute(glue)
        .rows_as::<Id>()?
        .into_iter()
        .map(|r| r.issue_id)
        .collect())
}

pub(super) fn page<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
    before: Option<(i64, &str)>,
    limit: i64,
) -> Result<Vec<BotIssue>> {
    let mut filter = col("bot_id")
        .eq(text(bot.to_owned()))
        .and(col("closed_at").is_not_null());
    if let Some((at, id)) = before {
        let time = col("closed_at");
        let key = value(Value::I64(at));
        filter = filter.and(
            time.clone()
                .lt(key.clone())
                .or(time.eq(key).and(col("issue_id").lt(text(id.to_owned())))),
        );
    }
    Ok(table(TABLE)
        .select()
        .filter(filter)
        .order_by(vec![col("closed_at").desc(), col("issue_id").desc()])
        .limit(limit)
        .execute(glue)
        .rows_as::<BotIssue>()?)
}

pub(super) fn clear_box<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
    id: &str,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(
            col("bot_id")
                .eq(text(bot.to_owned()))
                .and(col("box_id").eq(text(id.to_owned()))),
        )
        .set("box_id", null())
        .execute(glue)?;
    Ok(())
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

pub(super) fn closed_task_ids<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
) -> Result<Vec<String>> {
    #[derive(FromGlueRow)]
    struct Id {
        task_id: String,
    }
    Ok(table(TABLE)
        .select()
        .filter(
            col("bot_id")
                .eq(text(bot.to_owned()))
                .and(col("closed_at").is_not_null())
                .and(col("task_id").is_not_null()),
        )
        .project(vec![col("task_id")])
        .execute(glue)
        .rows_as::<Id>()?
        .into_iter()
        .map(|r| r.task_id)
        .collect())
}
