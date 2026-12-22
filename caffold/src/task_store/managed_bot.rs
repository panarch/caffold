//! One bot ID identifies one agent conversation and one place in the Bots list.
use super::{Result, TaskStoreError};
use gluesql::{
    FromGlueRow,
    core::{
        data::Value,
        executor::Payload,
        query_builder::{Execute, col, table, text, value},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

const TABLE: &str = "managed_bots";

#[derive(Debug, FromGlueRow)]
pub(crate) struct ManagedBot {
    pub bot_id: String,
    pub task_id: String,
    pub position: i64,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("bot_id TEXT PRIMARY KEY")
        .add_column("task_id TEXT NOT NULL UNIQUE")
        .add_column("position INTEGER NOT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn list<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<Vec<ManagedBot>> {
    let mut bots = table(TABLE)
        .select()
        .execute(glue)
        .rows_as::<ManagedBot>()?;
    bots.sort_by(|a, b| a.position.cmp(&b.position).then(a.bot_id.cmp(&b.bot_id)));
    Ok(bots)
}

pub(super) fn by_id<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot_id: &str,
) -> Result<Option<ManagedBot>> {
    Ok(table(TABLE)
        .select()
        .filter(col("bot_id").eq(text(bot_id.to_owned())))
        .execute(glue)
        .rows_as::<ManagedBot>()?
        .into_iter()
        .next())
}

pub(super) fn for_task<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    task_id: &str,
) -> Result<Option<ManagedBot>> {
    Ok(table(TABLE)
        .select()
        .filter(col("task_id").eq(text(task_id.to_owned())))
        .execute(glue)
        .rows_as::<ManagedBot>()?
        .into_iter()
        .next())
}

pub(super) fn insert_at_top<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot_id: &str,
    task_id: &str,
) -> Result<()> {
    let position = match list(glue)?.first() {
        Some(first) => first
            .position
            .checked_sub(1)
            .ok_or(TaskStoreError::InvalidRow("position"))?,
        None => 0,
    };
    table(TABLE)
        .insert()
        .values(vec![vec![
            text(bot_id.to_owned()),
            text(task_id.to_owned()),
            value(Value::I64(position)),
        ]])
        .execute(glue)?;
    Ok(())
}

pub(super) fn move_before<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    before: Option<&str>,
) -> Result<()> {
    let mut bots = list(glue)?;
    let origin = bots
        .iter()
        .position(|b| b.bot_id == id)
        .ok_or(TaskStoreError::TaskReorderUnavailable("bot not found"))?;
    if before == Some(id) {
        return Ok(());
    }
    let target = bots.remove(origin);
    let destination = match before {
        None => bots.len(),
        Some(anchor) => bots
            .iter()
            .position(|b| b.bot_id == anchor)
            .ok_or(TaskStoreError::TaskReorderConflict("bot anchor not found"))?,
    };
    if destination == origin {
        return Ok(());
    }

    bots.insert(destination, target);
    for (position, bot) in bots.into_iter().enumerate() {
        let position = position as i64;
        if bot.position != position {
            table(TABLE)
                .update()
                .filter(col("bot_id").eq(text(bot.bot_id)))
                .set("position", value(Value::I64(position)))
                .execute(glue)?;
        }
    }
    Ok(())
}

pub(super) fn delete<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
) -> Result<bool> {
    let result = table(TABLE)
        .delete()
        .filter(col("bot_id").eq(text(id.to_owned())))
        .execute(glue)?;
    Ok(matches!(result, Payload::Delete(1)))
}

#[cfg(test)]
mod tests {
    use crate::task_store::TaskStore;

    #[test]
    fn each_identifier_finds_its_own_registration() {
        let store = TaskStore::memory().unwrap();
        store
            .transaction(|t| t.insert_bot("bot", "conversation"))
            .unwrap();
        store
            .read(|t| {
                assert_eq!(t.managed_bot("bot")?.unwrap().task_id, "conversation");
                assert_eq!(t.bot_for_task("conversation")?.unwrap().bot_id, "bot");
                assert!(t.managed_bot("conversation")?.is_none());
                assert!(t.bot_for_task("bot")?.is_none());
                Ok(())
            })
            .unwrap();

        assert!(store.transaction(|t| t.insert_bot("bot", "other")).is_err());
        assert!(
            store
                .transaction(|t| t.insert_bot("other", "conversation"))
                .is_err()
        );
    }

    #[test]
    fn a_move_preserves_the_other_conversations_and_a_missing_anchor_aborts_it() {
        let store = TaskStore::memory().unwrap();
        store
            .transaction(|t| {
                t.insert_bot("first", "thread-a")?;
                t.insert_bot("second", "thread-b")?;
                assert!(t.is_bot("thread-a")?);
                assert_eq!(t.managed_bots()?[0].bot_id, "second");

                t.move_bot_before("second", None)?;
                assert_eq!(t.managed_bots()?[1].bot_id, "second");
                t.move_bot_before("second", Some("first"))?;
                assert_eq!(t.managed_bots()?[0].bot_id, "second");
                t.move_bot_before("second", Some("first"))?;
                assert_eq!(t.managed_bots()?[0].bot_id, "second");
                t.move_bot_before("second", Some("second"))?;
                assert_eq!(t.managed_bots()?[0].bot_id, "second");
                Ok(())
            })
            .unwrap();

        assert!(
            store
                .transaction(|t| t.move_bot_before("first", Some("gone")))
                .is_err()
        );
        assert_eq!(
            store.read(|t| t.managed_bots()).unwrap()[0].bot_id,
            "second"
        );

        assert!(
            store
                .transaction(|t| t.insert_bot("first", "thread-a"))
                .is_err()
        );
        assert!(store.transaction(|t| t.delete_bot("second")).unwrap());
        assert!(!store.read(|t| t.is_bot("thread-b")).unwrap());
    }
}
