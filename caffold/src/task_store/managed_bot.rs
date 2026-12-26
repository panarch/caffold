//! One bot ID identifies one agent conversation and one place within a workspace.
use super::{Result, TaskStoreError, ordered_positions};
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
    pub workspace_id: String,
    pub position: i64,
    pub last_voice_provider: Option<String>,
    pub last_voice_model: Option<String>,
    pub last_voice_name: Option<String>,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("bot_id TEXT PRIMARY KEY")
        .add_column("task_id TEXT NOT NULL UNIQUE")
        .add_column("workspace_id TEXT NOT NULL")
        .add_column("position INTEGER NOT NULL")
        .add_column("last_voice_provider TEXT NULL")
        .add_column("last_voice_model TEXT NULL")
        .add_column("last_voice_name TEXT NULL")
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
    workspace: &str,
) -> Result<()> {
    let pos = top(glue, workspace, bot_id)?;
    table(TABLE)
        .insert()
        .values(vec![vec![
            text(bot_id.to_owned()),
            text(task_id.to_owned()),
            text(workspace.to_owned()),
            value(Value::I64(pos)),
            value(Value::Null),
            value(Value::Null),
            value(Value::Null),
        ]])
        .execute(glue)?;
    Ok(())
}

pub(super) fn remember_voice<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    provider: &str,
    model: &str,
    name: &str,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("bot_id").eq(text(id.to_owned())))
        .set("last_voice_provider", text(provider.to_owned()))
        .set("last_voice_model", text(model.to_owned()))
        .set("last_voice_name", text(name.to_owned()))
        .execute(glue)?;
    Ok(())
}

pub(super) fn change_workspace<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    workspace: &str,
) -> Result<()> {
    let pos = top(glue, workspace, id)?;
    table(TABLE)
        .update()
        .filter(col("bot_id").eq(text(id.to_owned())))
        .set("workspace_id", text(workspace.to_owned()))
        .set("position", value(Value::I64(pos)))
        .execute(glue)?;
    Ok(())
}

pub(super) fn move_before<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    before: Option<&str>,
) -> Result<()> {
    let row = by_id(glue, id)?.ok_or(TaskStoreError::TaskReorderUnavailable("bot not found"))?;
    let mut rows = members(glue, &row.workspace_id)?;
    let old = rows
        .iter()
        .position(|b| b.bot_id == id)
        .ok_or(TaskStoreError::TaskReorderUnavailable("bot not found"))?;
    if before == Some(id) || before == rows.get(old + 1).map(|b| b.bot_id.as_str()) {
        return Ok(());
    }

    rows.remove(old);
    let pos = position(glue, &rows, id, before)?;
    update_position(glue, id, pos)
}

fn members<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
) -> Result<Vec<ManagedBot>> {
    Ok(list(glue)?
        .into_iter()
        .filter(|b| b.workspace_id == workspace)
        .collect())
}

fn top<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
    id: &str,
) -> Result<i64> {
    let rows = members(glue, workspace)?;
    position(glue, &rows, id, rows.first().map(|b| b.bot_id.as_str()))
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

fn position<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[ManagedBot],
    id: &str,
    before: Option<&str>,
) -> Result<i64> {
    ordered_positions(
        rows.iter()
            .map(|b| (b.bot_id.as_str(), b.position))
            .collect(),
        id,
        before,
        |key, n| update_position(glue, key, n),
    )
}

fn update_position<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    n: i64,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("bot_id").eq(text(id.to_owned())))
        .set("position", value(Value::I64(n)))
        .execute(glue)?;
    Ok(())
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
                t.insert_workspace("room", "Room")?;
                t.register_bot("first", "thread-a", "room")?;
                t.register_bot("second", "thread-b", "room")?;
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
