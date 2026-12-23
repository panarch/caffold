//! Each ID keeps the original promise. Timing and issue links advance independently.
use super::Result;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::{
        data::Value,
        executor::Payload,
        query_builder::{Execute, col, null, table, text, value},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

const TABLE: &str = "bot_schedules";

#[derive(Debug, Clone, PartialEq, Eq, FromGlueRow, ToGlueRow)]
pub(crate) struct BotSchedule {
    pub schedule_id: String,
    pub bot_id: String,
    pub name: String,
    pub prompt: String,
    pub dtstart: String,
    pub rrule: Option<String>,
    pub next_run_at: Option<i64>,
    pub issue_id: Option<String>,
    pub previous_schedule_id: Option<String>,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("schedule_id TEXT PRIMARY KEY")
        .add_column("bot_id TEXT NOT NULL")
        .add_column("name TEXT NOT NULL")
        .add_column("prompt TEXT NOT NULL")
        .add_column("dtstart TEXT NOT NULL")
        .add_column("rrule TEXT NULL")
        .add_column("next_run_at INTEGER NULL")
        .add_column("issue_id TEXT NULL")
        .add_column("previous_schedule_id TEXT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    row: &BotSchedule,
) -> Result<()> {
    table(TABLE)
        .insert()
        .values_from(std::slice::from_ref(row))?
        .execute(glue)?;
    Ok(())
}

pub(super) fn get<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
) -> Result<Option<BotSchedule>> {
    Ok(table(TABLE)
        .select()
        .filter(col("schedule_id").eq(text(id.to_owned())))
        .execute(glue)
        .rows_as::<BotSchedule>()?
        .pop())
}

// Project just the adjacent ID. Both ends must belong to the requested bot.
pub(super) fn neighbors<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    row: &BotSchedule,
) -> Result<(Option<String>, Option<String>)> {
    let previous = match &row.previous_schedule_id {
        Some(id) => neighbor(glue, &row.bot_id, id, "schedule_id")?,
        None => None,
    };

    let next = neighbor(glue, &row.bot_id, &row.schedule_id, "previous_schedule_id")?;

    Ok((previous, next))
}

fn neighbor<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
    id: &str,
    key: &str,
) -> Result<Option<String>> {
    Ok(table(TABLE)
        .select()
        .filter(
            col("bot_id")
                .eq(text(bot.to_owned()))
                .and(col(key).eq(text(id.to_owned()))),
        )
        .project(vec![col("schedule_id")])
        .execute(glue)
        .rows_as::<Id>()?
        .pop()
        .map(|row| row.schedule_id))
}

#[derive(FromGlueRow)]
struct Id {
    schedule_id: String,
}

pub(super) fn current<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
) -> Result<Vec<BotSchedule>> {
    Ok(table(TABLE)
        .select()
        .filter(
            col("bot_id")
                .eq(text(bot.to_owned()))
                .and(col("next_run_at").is_not_null()),
        )
        .order_by(vec![col("next_run_at").asc(), col("schedule_id").asc()])
        .execute(glue)
        .rows_as::<BotSchedule>()?)
}

pub(super) fn due<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    now: i64,
) -> Result<Vec<BotSchedule>> {
    Ok(table(TABLE)
        .select()
        .filter(
            col("next_run_at")
                .is_not_null()
                .and(col("next_run_at").lte(value(Value::I64(now)))),
        )
        .order_by(vec![col("next_run_at").asc(), col("schedule_id").asc()])
        .execute(glue)
        .rows_as::<BotSchedule>()?)
}

pub(super) fn advance<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    expected: i64,
    next: Option<i64>,
) -> Result<bool> {
    let updated = table(TABLE)
        .update()
        .filter(
            col("schedule_id")
                .eq(text(id.to_owned()))
                .and(col("next_run_at").eq(value(Value::I64(expected)))),
        )
        .set(
            "next_run_at",
            next.map_or_else(null, |ms| value(Value::I64(ms))),
        )
        .execute(glue)?;
    Ok(matches!(updated, Payload::Update(1)))
}

pub(super) fn ids<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
) -> Result<Vec<String>> {
    Ok(table(TABLE)
        .select()
        .filter(col("bot_id").eq(text(bot.to_owned())))
        .project(vec![col("schedule_id")])
        .execute(glue)
        .rows_as::<Id>()?
        .into_iter()
        .map(|row| row.schedule_id)
        .collect())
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

pub(super) fn link<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    schedule: &str,
    issue: Option<&str>,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(
            col("schedule_id")
                .eq(text(schedule.to_owned()))
                .and(col("next_run_at").is_not_null()),
        )
        .set(
            "issue_id",
            issue.map_or_else(null, |id| text(id.to_owned())),
        )
        .execute(glue)?;
    Ok(())
}

pub(super) fn transfer<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    to: &str,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("schedule_id").eq(text(id.to_owned())))
        .set("bot_id", text(to.to_owned()))
        .execute(glue)?;
    Ok(())
}

pub(super) fn unlink_bot<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(
            col("bot_id")
                .eq(text(bot.to_owned()))
                .and(col("issue_id").is_not_null()),
        )
        .set("issue_id", null())
        .execute(glue)?;
    Ok(())
}

pub(super) fn clear_issue<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("issue_id").eq(text(id.to_owned())))
        .set("issue_id", null())
        .execute(glue)?;
    Ok(())
}
