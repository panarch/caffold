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

const TABLE: &str = "board_label_sections";

#[derive(Clone, Debug, PartialEq, Eq, FromGlueRow, ToGlueRow, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BoardLabelSection {
    pub section_id: String,
    #[serde(skip)]
    pub workspace_id: String,
    pub name: String,
    pub position: i64,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("section_id TEXT PRIMARY KEY")
        .add_column("workspace_id TEXT NOT NULL")
        .add_column("name TEXT NOT NULL")
        .add_column("position INTEGER NOT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[BoardLabelSection],
) -> Result<()> {
    if !rows.is_empty() {
        table(TABLE).insert().values_from(rows)?.execute(glue)?;
    }
    Ok(())
}

pub(super) fn remove_workspace<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(col("workspace_id").eq(text(workspace.to_owned())))
        .execute(glue)?;
    Ok(())
}

pub(super) fn delete<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>, id: &str) -> Result<()> {
    table(TABLE)
        .delete()
        .filter(col("section_id").eq(text(id.to_owned())))
        .execute(glue)?;
    Ok(())
}

pub(super) fn update<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    row: &BoardLabelSection,
) -> Result<()> {
    table(TABLE)
        .update()
        .filter(col("section_id").eq(text(row.section_id.clone())))
        .set("name", text(row.name.clone()))
        .set("position", value(Value::I64(row.position)))
        .execute(glue)?;
    Ok(())
}

pub(super) fn list<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    workspace: &str,
) -> Result<Vec<BoardLabelSection>> {
    Ok(table(TABLE)
        .select()
        .filter(col("workspace_id").eq(text(workspace.to_owned())))
        .order_by(vec![col("position").asc(), col("section_id").asc()])
        .execute(glue)
        .rows_as::<BoardLabelSection>()?)
}

#[cfg(test)]
mod tests {
    use super::BoardLabelSection;
    use crate::task_store::TaskStore;

    #[test]
    fn removing_a_bots_label_sections_preserves_the_other_board_after_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("boards.redb");
        let store = TaskStore::redb(&path).unwrap();
        let section = |id: &str, workspace: &str, name: &str| BoardLabelSection {
            section_id: id.into(),
            workspace_id: workspace.into(),
            name: name.into(),
            position: 0,
        };
        let other = section("keep", "b", "Scope");
        store
            .transaction(|t| {
                t.insert_label_sections(&[
                    section("scope", "a", "Scope"),
                    section("state", "a", "State"),
                    other.clone(),
                ])
            })
            .unwrap();

        store
            .transaction(|t| t.remove_board_label_sections("a"))
            .unwrap();
        drop(store);

        let reopened = TaskStore::redb(&path).unwrap();
        assert!(
            reopened
                .read(|t| t.board_label_sections("a"))
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            reopened.read(|t| t.board_label_sections("b")).unwrap(),
            [other]
        );
    }
}
