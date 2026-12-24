//! Submission receipts, ordered by attempt time and a stable tie-breaker.
use super::Result;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::{
        data::Value,
        query_builder::{Execute, ExprNode, col, table, text, value},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

const TABLE: &str = "bot_schedule_runs";

#[derive(Debug, FromGlueRow, ToGlueRow)]
pub(crate) struct BotScheduleRun {
    pub run_id: String,
    pub schedule_id: String,
    pub scheduled_at: i64,
    pub attempted_at: i64,
    pub result: String,
    pub reason: Option<String>,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("run_id TEXT PRIMARY KEY")
        .add_column("schedule_id TEXT NOT NULL")
        .add_column("scheduled_at INTEGER NOT NULL")
        .add_column("attempted_at INTEGER NOT NULL")
        .add_column("result TEXT NOT NULL")
        .add_column("reason TEXT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    row: &BotScheduleRun,
) -> Result<()> {
    table(TABLE)
        .insert()
        .values_from(std::slice::from_ref(row))?
        .execute(glue)?;
    Ok(())
}

pub(super) fn page<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    ids: &[String],
    before: Option<(i64, &str)>,
    limit: i64,
) -> Result<Vec<BotScheduleRun>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut filter = owned(ids);
    if let Some((at, id)) = before {
        let time = col("attempted_at");
        let key = value(Value::I64(at));
        filter = filter.and(
            time.clone()
                .lt(key.clone())
                .or(time.eq(key).and(col("run_id").lt(text(id.to_owned())))),
        );
    }
    Ok(table(TABLE)
        .select()
        .filter(filter)
        .order_by(vec![col("attempted_at").desc(), col("run_id").desc()])
        .limit(limit)
        .execute(glue)
        .rows_as::<BotScheduleRun>()?)
}

/// Attempts in `[from, to)`, oldest first.
pub(super) fn between<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    from: i64,
    to: i64,
) -> Result<Vec<BotScheduleRun>> {
    let time = col("attempted_at");
    Ok(table(TABLE)
        .select()
        .filter(
            time.clone()
                .gte(value(Value::I64(from)))
                .and(time.lt(value(Value::I64(to)))),
        )
        .order_by(vec![col("attempted_at").asc(), col("run_id").asc()])
        .execute(glue)
        .rows_as::<BotScheduleRun>()?)
}

pub(super) fn remove<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    ids: &[String],
) -> Result<()> {
    if !ids.is_empty() {
        table(TABLE).delete().filter(owned(ids)).execute(glue)?;
    }
    Ok(())
}

fn owned(ids: &[String]) -> ExprNode<'static> {
    col("schedule_id").in_list(ids.iter().cloned().map(text).collect::<Vec<_>>())
}
