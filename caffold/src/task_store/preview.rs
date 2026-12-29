//! Metadata for a conversation's static sites. Files and links are not stored here.
use super::{Result, TaskStoreError};
use chrono::NaiveDateTime;
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::{
        executor::Payload,
        query_builder::{Execute, col, table, text},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};

const TABLE: &str = "previews";

#[derive(Debug, Clone, FromGlueRow, ToGlueRow, PartialEq)]
pub(crate) struct Preview {
    pub preview_id: String,
    pub task_id: String,
    pub title: String,
    pub description: String,
    pub created_at: NaiveDateTime,
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    table(TABLE)
        .create_table_if_not_exists()
        .add_column("preview_id TEXT PRIMARY KEY")
        .add_column("task_id TEXT NOT NULL")
        .add_column("title TEXT NOT NULL")
        .add_column("description TEXT NOT NULL")
        .add_column("created_at TIMESTAMP NOT NULL")
        .execute(glue)?;
    Ok(())
}

pub(super) fn count<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    task: &str,
) -> Result<usize> {
    #[derive(FromGlueRow)]
    struct Count {
        total: i64,
    }

    let row = table(TABLE)
        .select()
        .filter(col("task_id").eq(text(task.to_owned())))
        .project("COUNT(*) AS total")
        .execute(glue)
        .one_as::<Count>()?;
    usize::try_from(row.total).map_err(|_| TaskStoreError::UnexpectedPayload)
}

pub(super) fn list<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    task: &str,
) -> Result<Vec<Preview>> {
    let rows = table(TABLE)
        .select()
        .filter(col("task_id").eq(text(task.to_owned())))
        .execute(glue)
        .rows_as::<Preview>()?;
    Ok(newest_first(rows))
}

pub(super) fn all<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<Vec<Preview>> {
    let rows = table(TABLE).select().execute(glue).rows_as::<Preview>()?;
    Ok(newest_first(rows))
}

fn newest_first(mut rows: Vec<Preview>) -> Vec<Preview> {
    rows.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then(a.preview_id.cmp(&b.preview_id))
    });
    rows
}

pub(super) fn by_id<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    id: &str,
) -> Result<Option<Preview>> {
    Ok(table(TABLE)
        .select()
        .filter(col("preview_id").eq(text(id.to_owned())))
        .execute(glue)
        .rows_as::<Preview>()?
        .into_iter()
        .next())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    row: &Preview,
) -> Result<()> {
    table(TABLE)
        .insert()
        .values_from(std::slice::from_ref(row))?
        .execute(glue)?;
    Ok(())
}

pub(super) fn update<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    row: &Preview,
) -> Result<()> {
    let result = table(TABLE)
        .update()
        .filter(col("preview_id").eq(text(row.preview_id.clone())))
        .set("title", text(row.title.clone()))
        .set("description", text(row.description.clone()))
        .execute(glue)?;
    match result {
        Payload::Update(1) => Ok(()),
        _ => Err(TaskStoreError::UnexpectedPayload),
    }
}

pub(super) fn delete<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>, id: &str) -> Result<()> {
    let result = table(TABLE)
        .delete()
        .filter(col("preview_id").eq(text(id.to_owned())))
        .execute(glue)?;
    match result {
        Payload::Delete(1) => Ok(()),
        _ => Err(TaskStoreError::UnexpectedPayload),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::TaskStore;

    #[test]
    fn counts_only_the_conversations_own_previews() {
        let db = TaskStore::memory().unwrap();
        db.transaction(|t| {
            assert_eq!(t.preview_count("one")?, 0);
            for (id, task) in [("a", "one"), ("b", "two"), ("c", "one")] {
                t.insert_preview(&Preview {
                    preview_id: id.into(),
                    task_id: task.into(),
                    title: id.into(),
                    description: String::new(),
                    created_at: NaiveDateTime::default(),
                })?;
            }
            assert_eq!(t.preview_count("one")?, 2);
            t.delete_preview("b")?;
            assert_eq!(t.preview_count("two")?, 0);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn lists_only_the_owner_and_preserves_files_identity_on_rename() {
        let db = TaskStore::memory().unwrap();
        let mut row = Preview {
            preview_id: "a".into(),
            task_id: "owner".into(),
            title: "title".into(),
            description: "text".into(),
            created_at: NaiveDateTime::default(),
        };
        db.transaction(|t| t.insert_preview(&row)).unwrap();
        row.title = "new".into();
        row.description.clear();
        db.transaction(|t| t.update_preview(&row)).unwrap();
        db.read(|t| {
            assert!(t.previews("other")?.is_empty());
            assert_eq!(t.previews("owner")?, vec![row.clone()]);
            assert_eq!(t.preview("a")?, Some(row));
            Ok(())
        })
        .unwrap();
        db.transaction(|t| t.delete_preview("a")).unwrap();
        assert!(db.read(|t| t.preview("a")).unwrap().is_none());
    }
}
