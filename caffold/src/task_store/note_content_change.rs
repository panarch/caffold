//! A stored transition from one Note body to its immediate predecessor.

use chrono::{DateTime, NaiveDateTime, Utc};
use diffy::{Patch, apply, create_patch};
use gluesql::{
    FromGlueRow, ToGlueRow,
    core::{
        executor::Payload,
        query_builder::{Execute, col, table, text},
        row_conversion::ToGlueRow as _,
        store::{GStore, GStoreMut, Planner},
    },
    prelude::{Glue, SelectResultExt},
};
use sha2::{Digest, Sha256};

use super::{Result, TaskStoreError};

const TABLE_NAME: &str = "note_content_changes";
const COLUMN_DEFINITIONS: &[&str] = &[
    "change_id TEXT PRIMARY KEY",
    "note_id TEXT NOT NULL",
    "content_version INTEGER NOT NULL",
    "changed_at TIMESTAMP NOT NULL",
    "changed_by_task_id TEXT NULL",
    "reverse_patch TEXT NOT NULL",
    "content_sha256 TEXT NOT NULL",
    "previous_sha256 TEXT NOT NULL",
];

#[derive(Debug, FromGlueRow, ToGlueRow)]
pub(crate) struct NoteContentChange {
    change_id: String,
    note_id: String,
    content_version: i64,
    changed_at: NaiveDateTime,
    changed_by_task_id: Option<String>,
    reverse_patch: String,
    content_sha256: String,
    previous_sha256: String,
}

#[derive(Debug, FromGlueRow, ToGlueRow)]
pub(crate) struct NoteChangeSummary {
    pub content_version: i64,
    pub changed_at: NaiveDateTime,
    pub changed_by_task_id: Option<String>,
}

impl NoteContentChange {
    pub(crate) fn new(
        note_id: &str,
        version: i64,
        previous: &str,
        current: &str,
        task_id: &str,
        now_ms: u64,
    ) -> Result<Self> {
        let changed_at = i64::try_from(now_ms)
            .ok()
            .and_then(DateTime::<Utc>::from_timestamp_millis)
            .ok_or(TaskStoreError::InvalidRow("changed_at"))?
            .naive_utc();
        Ok(Self {
            change_id: change_id(note_id, version),
            note_id: note_id.to_owned(),
            content_version: version,
            changed_at,
            changed_by_task_id: Some(task_id.to_owned()),
            reverse_patch: create_patch(current, previous).to_string(),
            content_sha256: sha256(current),
            previous_sha256: sha256(previous),
        })
    }

    pub(crate) fn previous_content(&self, content: &str) -> Result<String> {
        let invalid = |reason| TaskStoreError::InvalidNoteHistory {
            note_id: self.note_id.clone(),
            version: self.content_version,
            reason,
        };
        if sha256(content) != self.content_sha256 {
            return Err(invalid("input hash mismatch"));
        }
        let patch =
            Patch::from_str(&self.reverse_patch).map_err(|_| invalid("invalid reverse patch"))?;
        let previous =
            apply(content, &patch).map_err(|_| invalid("reverse patch did not apply"))?;
        if sha256(&previous) != self.previous_sha256 {
            return Err(invalid("result hash mismatch"));
        }
        Ok(previous)
    }
}

pub(super) fn create_table<S: GStore + GStoreMut + Planner>(glue: &mut Glue<S>) -> Result<()> {
    let mut query = table(TABLE_NAME).create_table_if_not_exists();
    for column in COLUMN_DEFINITIONS {
        query = query.add_column(*column);
    }
    query.execute(glue)?;
    Ok(())
}

pub(super) fn insert<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    change: &NoteContentChange,
) -> Result<()> {
    table(TABLE_NAME)
        .insert()
        .values_from(std::slice::from_ref(change))?
        .execute(glue)?;
    Ok(())
}

pub(super) fn list<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    note_id: &str,
) -> Result<Vec<NoteChangeSummary>> {
    Ok(table(TABLE_NAME)
        .select()
        .filter(col("note_id").eq(text(note_id.to_owned())))
        .project(
            NoteChangeSummary::glue_columns()
                .iter()
                .map(|name| col(*name))
                .collect::<Vec<_>>(),
        )
        .order_by(col("content_version").desc())
        .execute(glue)
        .rows_as::<NoteChangeSummary>()?)
}

pub(super) fn get<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    note_id: &str,
    version: i64,
) -> Result<Option<NoteContentChange>> {
    let change = table(TABLE_NAME)
        .select()
        .filter(col("change_id").eq(text(change_id(note_id, version))))
        .project(
            NoteContentChange::glue_columns()
                .iter()
                .map(|name| col(*name))
                .collect::<Vec<_>>(),
        )
        .execute(glue)
        .rows_as::<NoteContentChange>()?
        .into_iter()
        .next();
    if let Some(change) = &change
        && (change.note_id != note_id || change.content_version != version)
    {
        return Err(TaskStoreError::InvalidNoteHistory {
            note_id: note_id.to_owned(),
            version,
            reason: "change identity mismatch",
        });
    }
    Ok(change)
}

pub(super) fn delete_for_note<S: GStore + GStoreMut + Planner>(
    glue: &mut Glue<S>,
    note_id: &str,
) -> Result<()> {
    match table(TABLE_NAME)
        .delete()
        .filter(col("note_id").eq(text(note_id.to_owned())))
        .execute(glue)?
    {
        Payload::Delete(_) => Ok(()),
        _ => Err(TaskStoreError::UnexpectedPayload),
    }
}

fn change_id(note_id: &str, version: i64) -> String {
    format!("{note_id}:{version}")
}

fn sha256(content: &str) -> String {
    format!("{:x}", Sha256::digest(content.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use gluesql::prelude::MemoryStorage;

    #[test]
    fn stored_unified_patches_restore_exact_bytes_across_versions() {
        // Read v19 rows without using the current patch writer or hash encoder.
        let mut glue = Glue::new(MemoryStorage::default());
        create_table(&mut glue).unwrap();
        glue.execute(
            "INSERT INTO note_content_changes
             (change_id, note_id, content_version, changed_at, changed_by_task_id, reverse_patch, content_sha256, previous_sha256)
             VALUES ('n:3', 'n', 3, NOW(), 'task',
                     '--- original\n+++ modified\n@@ -1 +1 @@\n-한글\n\\ No newline at end of file\n+한글\r\n',
                     'bd87f9bb68b67d2fa1cb82b6751820e946d5b1316d25d5fd96512fb4be44a2a8',
                     '2b014c0b5634a9e3da04ad895a7deebf4e18f924d5e52a3bb10aea4431bed5d8'),
                    ('n:2', 'n', 2, NOW(), 'task',
                     '--- original\n+++ modified\n@@ -1 +0,0 @@\n-한글\r\n',
                     '2b014c0b5634a9e3da04ad895a7deebf4e18f924d5e52a3bb10aea4431bed5d8',
                     'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')",
        ).unwrap();

        let newest = get(&mut glue, "n", 3).unwrap().unwrap();
        let middle = newest.previous_content("한글").unwrap();
        assert_eq!(middle.as_bytes(), "한글\r\n".as_bytes());

        let older = get(&mut glue, "n", 2).unwrap().unwrap();
        assert_eq!(older.previous_content(&middle).unwrap(), "");

        let from_empty =
            NoteContentChange::new("n", 4, "\u{feff}x\n\n\0tail\r", "", "task", 0).unwrap();
        assert_eq!(
            from_empty.previous_content("").unwrap(),
            "\u{feff}x\n\n\0tail\r"
        );
    }

    #[test]
    fn a_corrupt_change_cannot_return_a_different_body() {
        let mut change = NoteContentChange::new("n", 2, "old", "new", "writer", 3000).unwrap();
        assert!(
            change
                .previous_content("wrong")
                .unwrap_err()
                .to_string()
                .contains("input hash mismatch")
        );

        change.reverse_patch = "@@ broken".into();
        assert!(
            change
                .previous_content("new")
                .unwrap_err()
                .to_string()
                .contains("invalid reverse patch")
        );

        change.reverse_patch = "--- original\n+++ modified\n@@ -1 +1 @@\n-unrelated\n+old\n".into();
        assert!(
            change
                .previous_content("new")
                .unwrap_err()
                .to_string()
                .contains("reverse patch did not apply")
        );

        let mut change = NoteContentChange::new("n", 2, "old", "new", "writer", 3000).unwrap();
        change.previous_sha256 = sha256("unrelated");
        assert!(
            change
                .previous_content("new")
                .unwrap_err()
                .to_string()
                .contains("result hash mismatch")
        );
    }

    #[test]
    fn a_change_with_an_unknown_author_still_has_readable_metadata_and_body() {
        let mut glue = Glue::new(MemoryStorage::default());
        create_table(&mut glue).unwrap();
        let mut change = NoteContentChange::new("n", 2, "first", "second", "writer", 0).unwrap();
        change.changed_by_task_id = None;
        insert(&mut glue, &change).unwrap();

        let summaries = list(&mut glue, "n").unwrap();
        assert_eq!(summaries.len(), 1);
        assert_eq!(summaries[0].content_version, 2);
        assert_eq!(summaries[0].changed_by_task_id, None);
        let stored = get(&mut glue, "n", 2).unwrap().unwrap();
        assert_eq!(stored.previous_content("second").unwrap(), "first");
    }

    #[test]
    fn a_key_cannot_supply_a_different_notes_change() {
        let mut glue = Glue::new(MemoryStorage::default());
        create_table(&mut glue).unwrap();
        let mut wrong = NoteContentChange::new("other", 2, "first", "second", "writer", 0).unwrap();
        wrong.change_id = change_id("n", 2);
        insert(&mut glue, &wrong).unwrap();
        assert!(matches!(
            get(&mut glue, "n", 2),
            Err(TaskStoreError::InvalidNoteHistory {
                version: 2,
                reason: "change identity mismatch",
                ..
            })
        ));
    }
}
