//! One row per accepted outgoing call. Speech lives in the transcript file.
use super::Result;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::{
        data::Value,
        query_builder::{Execute, col, table, text, value},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};
use serde::Serialize;

const TABLE: &str = "bot_calls";

#[derive(Debug, Clone, FromGlueRow, ToGlueRow, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotCall {
    pub call_id: String,
    pub bot_id: String,
    pub voice_provider: String,
    pub voice_model: String,
    pub voice_name: String,
    pub created_at: i64,
    pub connected_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub result: Option<String>,
    pub reason: Option<String>,
    pub summary: Option<String>,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("call_id TEXT PRIMARY KEY")
        .add_column("bot_id TEXT NOT NULL")
        .add_column("voice_provider TEXT NOT NULL")
        .add_column("voice_model TEXT NOT NULL")
        .add_column("voice_name TEXT NOT NULL")
        .add_column("created_at INTEGER NOT NULL")
        .add_column("connected_at INTEGER NULL")
        .add_column("ended_at INTEGER NULL")
        .add_column("result TEXT NULL")
        .add_column("reason TEXT NULL")
        .add_column("summary TEXT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    row: &BotCall,
) -> Result<()> {
    table(TABLE)
        .insert()
        .values_from(std::slice::from_ref(row))?
        .execute(glue)?;
    Ok(())
}

pub(super) fn by_id<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
) -> Result<Option<BotCall>> {
    Ok(table(TABLE)
        .select()
        .filter(col("call_id").eq(text(id.to_owned())))
        .execute(glue)
        .rows_as::<BotCall>()?
        .into_iter()
        .next())
}

pub(super) fn page<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: Option<&str>,
    before: Option<(i64, &str)>,
    limit: i64,
) -> Result<Vec<BotCall>> {
    let mut filter = value(Value::Bool(true));
    if let Some(id) = bot {
        filter = col("bot_id").eq(text(id.to_owned()));
    }
    if let Some((at, id)) = before {
        let time = col("created_at");
        let key = value(Value::I64(at));
        filter = filter.and(
            time.clone()
                .lt(key.clone())
                .or(time.eq(key).and(col("call_id").lt(text(id.to_owned())))),
        );
    }

    Ok(table(TABLE)
        .select()
        .filter(filter)
        .order_by(vec![col("created_at").desc(), col("call_id").desc()])
        .limit(limit)
        .execute(glue)
        .rows_as::<BotCall>()?)
}

/// Local midnights are supplied by the caller. The range can span a clock change.
pub(super) fn between<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    from: i64,
    to: i64,
) -> Result<Vec<BotCall>> {
    let time = col("created_at");
    Ok(table(TABLE)
        .select()
        .filter(
            time.clone()
                .gte(value(Value::I64(from)))
                .and(time.lt(value(Value::I64(to)))),
        )
        .execute(glue)
        .rows_as::<BotCall>()?)
}

pub(super) fn connect<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    at: i64,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("call_id").eq(text(id.to_owned())))
        .set("connected_at", value(Value::I64(at)))
        .execute(glue)?;
    Ok(())
}

pub(super) fn finish<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    at: i64,
    result: &str,
    reason: Option<&str>,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("call_id").eq(text(id.to_owned())))
        .set("ended_at", value(Value::I64(at)))
        .set("result", text(result.to_owned()))
        .set(
            "reason",
            reason.map_or(value(Value::Null), |s| text(s.to_owned())),
        )
        .execute(glue)?;
    Ok(())
}

pub(super) fn summarize<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    summary: &str,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("call_id").eq(text(id.to_owned())))
        .set("summary", text(summary.to_owned()))
        .execute(glue)?;
    Ok(())
}

pub(super) fn remove<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>, id: &str) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(col("call_id").eq(text(id.to_owned())))
        .execute(glue)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::TaskStore;

    #[test]
    fn equal_timestamps_page_by_id_and_keep_other_bots_separate() {
        let store = TaskStore::memory().unwrap();
        store
            .transaction(|t| {
                for (id, bot) in [("a", "one"), ("b", "one"), ("c", "two")] {
                    t.insert_call(&BotCall {
                        call_id: id.into(),
                        bot_id: bot.into(),
                        voice_provider: "openai".into(),
                        voice_model: "live".into(),
                        voice_name: "marin".into(),
                        created_at: 7,
                        connected_at: None,
                        ended_at: None,
                        result: None,
                        reason: None,
                        summary: None,
                    })?;
                }
                assert_eq!(t.calls(None, None, 1)?[0].call_id, "c");
                assert_eq!(t.calls(Some("one"), None, 1)?[0].call_id, "b");
                assert_eq!(t.calls(Some("one"), Some((7, "b")), 1)?[0].call_id, "a");
                t.connect_call("a", 9)?;
                t.finish_call("a", 11, "completed", None)?;
                t.summarize_call("a", "first")?;
                t.summarize_call("a", "second")?;
                let a = t.call("a")?.unwrap();
                assert_eq!(
                    (a.connected_at, a.ended_at, a.summary.as_deref()),
                    (Some(9), Some(11), Some("second"))
                );
                t.delete_call("a")?;
                t.summarize_call("a", "late")?;
                assert!(t.call("a")?.is_none());
                Ok(())
            })
            .unwrap();
    }
}
