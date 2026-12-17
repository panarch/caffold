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

const TABLE: &str = "bot_label_sections";

#[derive(Clone, Debug, PartialEq, Eq, FromGlueRow, ToGlueRow, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotLabelSection {
    pub section_id: String,
    #[serde(skip)]
    pub bot_id: String,
    pub name: String,
    pub position: i64,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("section_id TEXT PRIMARY KEY")
        .add_column("bot_id TEXT NOT NULL")
        .add_column("name TEXT NOT NULL")
        .add_column("position INTEGER NOT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    rows: &[BotLabelSection],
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
        .filter(col("section_id").eq(text(id.to_owned())))
        .execute(glue)?;
    Ok(())
}

pub(super) fn update<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    row: &BotLabelSection,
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
    bot: &str,
) -> Result<Vec<BotLabelSection>> {
    Ok(table(TABLE)
        .select()
        .filter(col("bot_id").eq(text(bot.to_owned())))
        .order_by(vec![col("position").asc(), col("section_id").asc()])
        .execute(glue)
        .rows_as::<BotLabelSection>()?)
}

#[cfg(test)]
mod tests {
    use super::BotLabelSection;
    use crate::task_store::TaskStore;

    #[test]
    fn removing_a_bots_label_sections_preserves_the_other_board_after_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("boards.redb");
        let store = TaskStore::redb(&path).unwrap();
        let section = |id: &str, bot: &str, name: &str| BotLabelSection {
            section_id: id.into(),
            bot_id: bot.into(),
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
            .transaction(|t| t.remove_bot_label_sections("a"))
            .unwrap();
        drop(store);

        let reopened = TaskStore::redb(&path).unwrap();
        assert!(
            reopened
                .read(|t| t.bot_label_sections("a"))
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            reopened.read(|t| t.bot_label_sections("b")).unwrap(),
            [other]
        );
    }
}
