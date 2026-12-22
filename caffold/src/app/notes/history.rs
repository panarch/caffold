//! The readable versions of one Note, including its earliest retained body.

use chrono::{NaiveDateTime, SecondsFormat};
use serde::Serialize;
use serde_json::json;

use super::{missing_note, store_failure};
use crate::task_store::{TaskStore, TaskStoreError};

pub(super) fn list_versions(store: &TaskStore, note_id: &str) -> Result<String, String> {
    let versions = store
        .read(|tables| {
            let Some(origin) = tables.note_version_origin(note_id)? else {
                return Ok(None);
            };

            let mut version = origin.content_version;
            let mut versions = Vec::new();
            for change in tables.note_change_summaries(note_id)? {
                if version <= 1 || change.content_version != version {
                    return Err(TaskStoreError::InvalidNoteHistory {
                        note_id: note_id.to_owned(),
                        version,
                        reason: "discontinuous version sequence",
                    });
                }
                versions.push(VersionEntry {
                    content_version: version,
                    is_current: version == origin.content_version,
                    changed_at: Some(saved_at(change.changed_at)),
                    changed_by_task_id: change.changed_by_task_id,
                });
                version -= 1;
            }

            // Renames and moves also set updated_at. Only v1 has known creation metadata.
            versions.push(VersionEntry {
                content_version: version,
                is_current: version == origin.content_version,
                changed_at: (version == 1).then(|| saved_at(origin.created_at)),
                changed_by_task_id: (version == 1).then_some(origin.created_by_task_id),
            });
            Ok(Some(versions))
        })
        .map_err(store_failure)?
        .ok_or_else(|| missing_note(note_id))?;
    Ok(json!({"noteId": note_id, "versions": versions}).to_string())
}

pub(super) fn read_version(
    store: &TaskStore,
    note_id: &str,
    requested: i64,
) -> Result<String, String> {
    let content = store
        .read(|tables| {
            let Some(note) = tables.note(note_id)? else {
                return Ok(Err(missing_note(note_id)));
            };
            if requested < 1 || requested > note.content_version {
                return Ok(Err(version_unavailable(note_id, requested)));
            }

            let mut content = note.content;
            for version in (requested..note.content_version).rev() {
                let source = version + 1;
                let Some(change) = tables.note_change(note_id, source)? else {
                    // An older recorded change makes this a gap inside the retained history.
                    if tables
                        .note_change_summaries(note_id)?
                        .iter()
                        .any(|change| change.content_version <= source)
                    {
                        return Err(TaskStoreError::InvalidNoteHistory {
                            note_id: note_id.to_owned(),
                            version: source,
                            reason: "missing reverse patch",
                        });
                    }
                    return Ok(Err(version_unavailable(note_id, requested)));
                };
                content = change.previous_content(&content)?;
            }
            Ok(Ok(content))
        })
        .map_err(store_failure)??;
    Ok(json!({"noteId": note_id, "contentVersion": requested, "content": content}).to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VersionEntry {
    content_version: i64,
    is_current: bool,
    changed_at: Option<String>,
    changed_by_task_id: Option<String>,
}

fn saved_at(time: NaiveDateTime) -> String {
    time.and_utc().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn version_unavailable(note_id: &str, version: i64) -> String {
    format!(
        "Version {version} is outside the retained history of Note `{note_id}`. Use list_note_versions to see its available versions."
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        app::notes::{delete_note, move_note, rename_note, update_note_content},
        task_store::{ManagedTask, Note, NoteContentChange, RunBy},
    };
    use serde_json::{Value, from_str};

    fn note(id: &str, version: i64) -> Note {
        Note {
            note_id: id.into(),
            directory_id: None,
            name: id.into(),
            content: "처음\r\n".into(),
            content_version: version,
            created_by_task_id: "creator".into(),
            updated_by_task_id: "mover".into(),
            created_at_ms: 1000,
            updated_at_ms: 2000,
        }
    }

    #[test]
    fn a_legacy_body_starts_the_readable_list_and_survives_reopening() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("notes.redb");
        let store = TaskStore::redb(&path).unwrap();
        store
            .transaction(|tables| tables.insert_note(&note("old", 12)))
            .unwrap();

        let baseline = json!({"contentVersion": 12, "changedAt": null, "changedByTaskId": null, "isCurrent": true});
        let listed: Value = from_str(&list_versions(&store, "old").unwrap()).unwrap();
        assert_eq!(listed, json!({"noteId":"old", "versions":[baseline]}));
        let current: Value = from_str(&read_version(&store, "old", 12).unwrap()).unwrap();
        assert_eq!(current["content"], "처음\r\n");
        assert!(
            read_version(&store, "old", 11)
                .unwrap_err()
                .contains("outside the retained history")
        );
        assert!(
            read_version(&store, "old", 13)
                .unwrap_err()
                .contains("outside the retained history")
        );

        store
            .claim(
                ManagedTask::new("writer", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        update_note_content(&store, "old", "다음", 12, "writer", 3000).unwrap();
        rename_note(&store, "old", "renamed", "mover", 4000).unwrap();
        move_note(&store, "old", None, "mover", 5000).unwrap();
        assert!(store.delete("writer").unwrap());
        drop(store);

        let store = TaskStore::redb(&path).unwrap();
        let listed: Value = from_str(&list_versions(&store, "old").unwrap()).unwrap();
        assert_eq!(
            listed["versions"],
            json!([
                {"contentVersion":13, "changedAt":"1970-01-01T00:00:03.000Z", "changedByTaskId":"writer", "isCurrent":true},
                {"contentVersion":12, "changedAt":null, "changedByTaskId":null, "isCurrent":false}
            ])
        );
        let previous: Value = from_str(&read_version(&store, "old", 12).unwrap()).unwrap();
        assert_eq!(
            previous,
            json!({"noteId":"old","contentVersion":12,"content":"처음\r\n"})
        );
        assert!(
            read_version(&store, "old", 11)
                .unwrap_err()
                .contains("outside the retained history")
        );
    }

    #[test]
    fn a_stale_write_is_rejected_even_if_it_matches_the_body() {
        let store = TaskStore::memory().unwrap();
        store
            .transaction(|tables| tables.insert_note(&note("n", 1)))
            .unwrap();

        let only: Value = from_str(&list_versions(&store, "n").unwrap()).unwrap();
        assert_eq!(
            only["versions"],
            json!([{"contentVersion":1,"changedAt":"1970-01-01T00:00:01.000Z","changedByTaskId":"creator","isCurrent":true}])
        );

        update_note_content(&store, "n", "다음", 1, "writer", 3000).unwrap();
        let before = store.read(|tables| tables.note("n")).unwrap();
        let result: Value =
            from_str(&update_note_content(&store, "n", "다음", 2, "another", 4000).unwrap())
                .unwrap();
        assert_eq!(result["contentVersion"], 2);

        assert!(
            update_note_content(&store, "n", "다음", 1, "another", 5000)
                .unwrap_err()
                .contains("contentVersion is now 2")
        );
        assert_eq!(store.read(|tables| tables.note("n")).unwrap(), before);
        assert_eq!(
            store
                .read(|tables| tables.note_change_summaries("n"))
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn a_failed_history_insert_rolls_back_the_new_body() {
        let temp = tempfile::tempdir().unwrap();
        let store = TaskStore::redb(temp.path().join("notes.redb")).unwrap();
        let original = note("n", 1);
        store
            .transaction(|tables| {
                tables.insert_note(&original)?;
                tables.insert_note_change(&NoteContentChange::new(
                    "n", 2, "first", "conflict", "writer", 3000,
                )?)
            })
            .unwrap();

        assert!(update_note_content(&store, "n", "new body", 1, "writer", 4000).is_err());
        assert_eq!(
            store.read(|tables| tables.note("n")).unwrap(),
            Some(original)
        );
        assert_eq!(
            store
                .read(|tables| tables.note_change_summaries("n"))
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn concurrent_writers_create_one_successor_to_a_version() {
        let store = TaskStore::memory().unwrap();
        store
            .transaction(|tables| tables.insert_note(&note("n", 1)))
            .unwrap();

        let barrier = std::sync::Barrier::new(2);
        let write = |body| {
            barrier.wait();
            update_note_content(&store, "n", body, 1, body, 3000)
        };
        let (left, right) = std::thread::scope(|scope| {
            let left = scope.spawn(|| write("left"));
            let right = write("right");
            (left.join().unwrap(), right)
        });

        assert_ne!(left.is_ok(), right.is_ok());
        let conflict = left.err().or(right.err()).unwrap();
        assert!(conflict.contains("contentVersion is now 2"));
        assert_eq!(
            store
                .read(|tables| tables.note_change_summaries("n"))
                .unwrap()
                .len(),
            1
        );
        let original: Value = from_str(&read_version(&store, "n", 1).unwrap()).unwrap();
        assert_eq!(original["content"], "처음\r\n");
    }

    #[test]
    fn a_gap_between_recorded_versions_is_an_error() {
        let store = TaskStore::memory().unwrap();
        store
            .transaction(|tables| {
                tables.insert_note(&note("n", 4))?;
                tables.insert_note_change(&NoteContentChange::new(
                    "n", 2, "a", "b", "writer", 3000,
                )?)?;
                tables.insert_note_change(&NoteContentChange::new(
                    "n",
                    4,
                    "c",
                    "처음\r\n",
                    "writer",
                    5000,
                )?)
            })
            .unwrap();

        assert!(
            list_versions(&store, "n")
                .unwrap_err()
                .contains("discontinuous version")
        );
        assert!(
            read_version(&store, "n", 1)
                .unwrap_err()
                .contains("missing reverse patch")
        );
    }

    #[test]
    fn deleting_a_note_and_its_changes_is_atomic_and_scoped_to_that_note() {
        let temp = tempfile::tempdir().unwrap();
        let store = TaskStore::redb(temp.path().join("notes.redb")).unwrap();
        store
            .transaction(|tables| {
                tables.insert_note(&note("a", 9))?;
                tables.insert_note(&note("b", 1))
            })
            .unwrap();
        update_note_content(&store, "a", "10", 9, "writer", 3000).unwrap();
        update_note_content(&store, "a", "11", 10, "writer", 4000).unwrap();
        update_note_content(&store, "b", "other", 1, "writer", 3000).unwrap();

        let listed: Value = from_str(&list_versions(&store, "a").unwrap()).unwrap();
        assert_eq!(
            listed["versions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|entry| entry["contentVersion"].as_i64().unwrap())
                .collect::<Vec<_>>(),
            [11, 10, 9]
        );

        let interrupted = store.transaction(|tables| {
            tables.delete_note_changes("a")?;
            Err::<(), _>(TaskStoreError::InvalidRow("injected before deleting note"))
        });
        assert!(interrupted.is_err());
        let original: Value = from_str(&read_version(&store, "a", 9).unwrap()).unwrap();
        assert_eq!(original["content"], "처음\r\n");

        delete_note(&store, "a").unwrap();
        assert!(list_versions(&store, "a").unwrap_err().contains("No Note"));
        assert!(
            read_version(&store, "a", 9)
                .unwrap_err()
                .contains("No Note")
        );
        assert!(
            store
                .read(|tables| tables.note_change_summaries("a"))
                .unwrap()
                .is_empty()
        );
        let other: Value = from_str(&read_version(&store, "b", 1).unwrap()).unwrap();
        assert_eq!(other["content"], "처음\r\n");
    }
}
