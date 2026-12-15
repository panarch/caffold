//! Membership is a pair. Neither end is unique, and duplicate rows count once.
use super::Result;
use gluesql::{
    FromGlueRow,
    core::{
        executor::Payload,
        query_builder::{Execute, col, table, text},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};
use std::collections::HashSet;

const TABLE: &str = "bot_task_subscriptions";

#[derive(FromGlueRow)]
struct Subscription {
    bot_id: String,
    task_id: String,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("bot_id TEXT NOT NULL")
        .add_column("task_id TEXT NOT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn tasks<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
) -> Result<HashSet<String>> {
    Ok(table(TABLE)
        .select()
        .filter(col("bot_id").eq(text(bot.to_owned())))
        .execute(glue)
        .rows_as::<Subscription>()?
        .into_iter()
        .map(|s| s.task_id)
        .collect())
}

pub(super) fn bots<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    task: &str,
) -> Result<HashSet<String>> {
    Ok(table(TABLE)
        .select()
        .filter(col("task_id").eq(text(task.to_owned())))
        .execute(glue)
        .rows_as::<Subscription>()?
        .into_iter()
        .map(|s| s.bot_id)
        .collect())
}

pub(super) fn set<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    bot: &str,
    task: &str,
    subscribed: bool,
) -> Result<bool> {
    if !subscribed {
        let deleted = table(TABLE)
            .delete()
            .filter(
                col("bot_id")
                    .eq(text(bot.to_owned()))
                    .and(col("task_id").eq(text(task.to_owned()))),
            )
            .execute(glue)?;
        return Ok(matches!(deleted, Payload::Delete(count) if count > 0));
    }
    if tasks(glue, bot)?.contains(task) {
        return Ok(false);
    }

    table(TABLE)
        .insert()
        .values(vec![vec![text(bot.to_owned()), text(task.to_owned())]])
        .execute(glue)?;
    Ok(true)
}

pub(super) fn remove_task<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    task: &str,
) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(col("task_id").eq(text(task.to_owned())))
        .execute(glue)?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::{TaskStore, TaskStoreError};
    use gluesql::prelude::MemoryStorage;

    #[test]
    fn both_ids_are_required_and_duplicate_pairs_are_removed_together() {
        let mut glue = Glue::new(MemoryStorage::default());
        create_table(&mut glue).unwrap();
        assert!(
            glue.execute("INSERT INTO bot_task_subscriptions VALUES (NULL,'task')")
                .is_err()
        );
        assert!(
            glue.execute("INSERT INTO bot_task_subscriptions VALUES ('bot',NULL)")
                .is_err()
        );

        glue.execute(
            "INSERT INTO bot_task_subscriptions VALUES ('a','t'), ('a','t'), ('b','t'), ('a','u')",
        )
        .unwrap();
        assert_eq!(tasks(&mut glue, "a").unwrap().len(), 2);
        assert_eq!(bots(&mut glue, "t").unwrap().len(), 2);
        assert!(!set(&mut glue, "a", "t", true).unwrap());
        assert!(set(&mut glue, "a", "t", false).unwrap());
        assert!(!set(&mut glue, "a", "t", false).unwrap());
        assert_eq!(tasks(&mut glue, "a").unwrap(), HashSet::from(["u".into()]));
        assert_eq!(bots(&mut glue, "t").unwrap(), HashSet::from(["b".into()]));
    }

    #[test]
    fn subscriptions_survive_rollback_and_reopening() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("tasks.redb");
        let store = TaskStore::redb(&path).unwrap();
        assert!(
            store
                .transaction(|t| t.set_task_subscription("bot", "task", true))
                .unwrap()
        );
        let failed: Result<()> = store.transaction(|t| {
            t.remove_task_subscriptions("task")?;
            Err(TaskStoreError::UnexpectedPayload)
        });
        assert!(failed.is_err());
        drop(store);

        let store = TaskStore::redb(&path).unwrap();
        assert!(
            store
                .read(|t| t.subscribed_tasks("bot"))
                .unwrap()
                .contains("task")
        );
        store
            .transaction(|t| t.remove_bot_subscriptions("bot"))
            .unwrap();
        assert!(
            store
                .read(|t| t.subscribed_bots("task"))
                .unwrap()
                .is_empty()
        );
    }
}
