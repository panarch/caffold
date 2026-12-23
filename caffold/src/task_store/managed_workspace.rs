//! Names and order belong to workspaces, including those with no members.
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

const TABLE: &str = "managed_workspaces";

#[derive(Debug, FromGlueRow)]
pub(crate) struct ManagedWorkspace {
    pub workspace_id: String,
    pub name: String,
    pub position: i64,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("workspace_id TEXT PRIMARY KEY")
        .add_column("name TEXT NOT NULL")
        .add_column("position INTEGER NOT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn list<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
) -> Result<Vec<ManagedWorkspace>> {
    Ok(table(TABLE)
        .select()
        .order_by(vec![col("position").asc(), col("workspace_id").asc()])
        .execute(glue)
        .rows_as::<ManagedWorkspace>()?)
}

pub(super) fn by_id<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
) -> Result<Option<ManagedWorkspace>> {
    Ok(table(TABLE)
        .select()
        .filter(col("workspace_id").eq(text(id.to_owned())))
        .execute(glue)
        .rows_as::<ManagedWorkspace>()?
        .pop())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    name: &str,
) -> Result<()> {
    let rows = list(glue)?;
    let before = rows.first().map(|w| w.workspace_id.as_str());
    let position = position(glue, &rows, id, before)?;

    table(TABLE)
        .insert()
        .values(vec![vec![
            text(id.to_owned()),
            text(name.to_owned()),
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
    let mut rows = list(glue)?;
    let old = rows.iter().position(|w| w.workspace_id == id).ok_or(
        TaskStoreError::TaskReorderUnavailable("workspace not found"),
    )?;
    if before == Some(id) || before == rows.get(old + 1).map(|w| w.workspace_id.as_str()) {
        return Ok(());
    }

    rows.remove(old);
    let pos = position(glue, &rows, id, before)?;
    update_position(glue, id, pos)
}

pub(super) fn rename<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
    name: &str,
) -> Result<()> {
    if by_id(glue, id)?.is_none() {
        return Err(TaskStoreError::BoardInput("Unknown workspace.".into()));
    }

    table(TABLE)
        .update()
        .filter(col("workspace_id").eq(text(id.to_owned())))
        .set("name", text(name.to_owned()))
        .execute(glue)?;
    Ok(())
}

pub(super) fn delete<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
) -> Result<bool> {
    let result = table(TABLE)
        .delete()
        .filter(col("workspace_id").eq(text(id.to_owned())))
        .execute(glue)?;
    Ok(matches!(result, Payload::Delete(1)))
}

fn position<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[ManagedWorkspace],
    id: &str,
    before: Option<&str>,
) -> Result<i64> {
    ordered_positions(
        rows.iter()
            .map(|w| (w.workspace_id.as_str(), w.position))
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
        .filter(col("workspace_id").eq(text(id.to_owned())))
        .set("position", value(Value::I64(n)))
        .execute(glue)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::task_store::{ManagedTask, RunBy, TaskStore, TaskStoreError, ordered_positions};

    #[test]
    fn ordering_and_moving_are_scoped_to_the_right_list() {
        let dir = tempfile::tempdir().unwrap();
        for store in [
            TaskStore::memory().unwrap(),
            TaskStore::redb(dir.path().join("order.redb")).unwrap(),
        ] {
            store
                .transaction(|t| {
                    for name in ["A", "B", "C"] {
                        t.insert_workspace(name, name)?;
                    }

                    for (id, group) in [("a", "A"), ("b", "A"), ("c", "A"), ("d", "B")] {
                        t.insert_managed_task(&ManagedTask::new(
                            id,
                            RunBy::Codex,
                            None,
                            None,
                            None,
                        ))?;
                        t.register_bot(id, id, group)?;
                    }

                    t.move_workspace_before("A", Some("B"))?;
                    t.move_bot_before("a", Some("b"))?;

                    assert_eq!(
                        t.workspaces()?
                            .iter()
                            .map(|w| (w.workspace_id.as_str(), w.position))
                            .collect::<Vec<_>>(),
                        [("C", -2048), ("A", -1536), ("B", -1024)]
                    );
                    assert_eq!(t.managed_bot("a")?.unwrap().position, -1536);
                    assert_eq!(t.managed_bot("d")?.unwrap().position, 0);
                    Ok(())
                })
                .unwrap();

            assert!(matches!(
                store.transaction(|t| t.move_bot_before("a", Some("d"))),
                Err(TaskStoreError::TaskReorderConflict(_))
            ));

            store
                .transaction(|t| {
                    assert_eq!(t.managed_bot("a")?.unwrap().position, -1536);
                    t.change_workspace("a", "B")?;
                    assert_eq!(t.managed_bot("a")?.unwrap().position, -1024);
                    t.move_workspace_before("C", None)?;
                    assert_eq!(t.workspaces()?.last().unwrap().workspace_id, "C");
                    Ok(())
                })
                .unwrap();
        }
    }

    #[test]
    fn repeated_insertions_rebalance_only_when_there_is_no_gap() {
        for (end, expected) in [(1024, 512), (512, 256)] {
            assert_eq!(
                ordered_positions(vec![("a", 0), ("b", end)], "x", Some("b"), |_, _| panic!())
                    .unwrap(),
                expected
            );
        }

        for (left, right) in [(0, 1), (5, 5)] {
            let mut updated = vec![];
            let pos = ordered_positions(
                vec![("a", left), ("b", right)],
                "x",
                Some("b"),
                |id, pos| {
                    updated.push((id.to_owned(), pos));
                    Ok(())
                },
            )
            .unwrap();
            assert_eq!(pos, 1024);
            assert_eq!(updated.last(), Some(&("b".into(), 2048)));
        }

        for (limit, before, expected) in [(i64::MIN, Some("a"), 0), (i64::MAX, None, 1024)] {
            assert_eq!(
                ordered_positions(vec![("a", limit)], "x", before, |_, _| Ok(())).unwrap(),
                expected
            );
        }
    }
}
