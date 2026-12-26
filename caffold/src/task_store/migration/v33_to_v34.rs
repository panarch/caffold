use chrono::Utc;
use gluesql::{
    FromGlueRow,
    core::{
        executor::Payload,
        query_builder::{Execute, begin, col, commit, rollback, table, text},
    },
    prelude::{Glue, RedbStorage, SelectResultExt},
};
use std::{collections::HashMap, path::Path};

use super::{
    DetectedSchemaVersion, MigrationReport, detect_redb_schema, detect_schema,
    schema::v34::{MANAGED_SECTIONS_TABLE, MANAGED_TASKS_TABLE, MANAGED_WORKTREES_TABLE},
};
use crate::task_store::{Result, TaskStoreError, schema_migration};

/// Give archived Tasks the Section their recorded directory names.
///
/// Up to v33 archiving cleared a Task's Section. A Task whose directory was not
/// recorded, or names no Section, stays without one. No table or column changes.
pub(super) fn migrate(path: &Path) -> Result<MigrationReport> {
    let mut glue = Glue::new(RedbStorage::new(path)?);
    begin().execute(&mut glue)?;

    let rewritten_rows = match migrate_transaction(&mut glue) {
        Ok(rewritten_rows) => {
            commit().execute(&mut glue)?;
            rewritten_rows
        }
        Err(error) => {
            let _ = rollback().execute(&mut glue);
            return Err(error);
        }
    };

    drop(glue);

    if detect_redb_schema(path)? != DetectedSchemaVersion::V34 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    Ok(MigrationReport {
        migrated_tables: 1,
        unchanged_tables: 21,
        rewritten_rows,
    })
}

fn migrate_transaction(glue: &mut Glue<RedbStorage>) -> Result<usize> {
    if detect_schema(glue)? != DetectedSchemaVersion::V33 {
        return Err(TaskStoreError::IncompleteSchema);
    }

    let sections = table(MANAGED_SECTIONS_TABLE)
        .select()
        .project(vec![col("section_id"), col("logical_path")])
        .execute(glue)
        .rows_as::<Section>()?;
    let repositories = table(MANAGED_WORKTREES_TABLE)
        .select()
        .filter(col("task_id").is_not_null())
        .project(vec![col("task_id"), col("repository_git_dir")])
        .execute(glue)
        .rows_as::<Worktree>()?
        .into_iter()
        .map(|worktree| (worktree.task_id, worktree.repository_git_dir))
        .collect::<HashMap<_, _>>();
    let archived = table(MANAGED_TASKS_TABLE)
        .select()
        .filter(col("archived_at").is_not_null())
        .filter(col("section_id").is_null())
        .project(vec![col("task_id"), col("cwd")])
        .execute(glue)
        .rows_as::<ArchivedTask>()?;

    let mut rewritten_rows = 0;
    for task in archived {
        let directory = match repositories.get(&task.task_id) {
            Some(git_dir) => repository_directory(git_dir),
            None => task.cwd.as_deref().map(Path::new),
        };
        let Some(section) = directory.and_then(|directory| section_of(directory, &sections)) else {
            continue;
        };

        let payload = table(MANAGED_TASKS_TABLE)
            .update()
            .filter(col("task_id").eq(text(task.task_id)))
            .set("section_id", text(section.section_id.clone()))
            .execute(glue)?;
        let Payload::Update(rows) = payload else {
            return Err(TaskStoreError::UnexpectedPayload);
        };
        rewritten_rows += rows;
    }

    schema_migration::record(glue, 34, Utc::now().naive_utc())?;
    Ok(rewritten_rows)
}

/// A worktree Task belongs to the repository its worktree was made from.
fn repository_directory(git_dir: &str) -> Option<&Path> {
    let git_dir = Path::new(git_dir);
    git_dir
        .ends_with(".git")
        .then(|| git_dir.parent())
        .flatten()
}

/// A Section's path is relative to the root Caffold serves, which the store does
/// not hold, so it is compared with the end of the directory. The Section of the
/// root itself has an empty path and matches nothing.
fn section_of<'a>(directory: &Path, sections: &'a [Section]) -> Option<&'a Section> {
    sections
        .iter()
        .filter(|section| {
            !section.logical_path.is_empty() && directory.ends_with(&section.logical_path)
        })
        .max_by_key(|section| section.logical_path.len())
}

#[derive(FromGlueRow)]
struct Section {
    section_id: String,
    logical_path: String,
}

#[derive(FromGlueRow)]
struct Worktree {
    task_id: String,
    repository_git_dir: String,
}

#[derive(FromGlueRow)]
struct ArchivedTask {
    task_id: String,
    cwd: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::migration::{
        migrate_to_latest,
        tests::{write_v32, write_v33},
    };
    use std::fs;

    #[test]
    fn archived_tasks_get_the_section_their_directory_names() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tasks.redb");
        write_v33(&path);

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute(
            "INSERT INTO managed_sections (section_id, logical_path, position) VALUES
                 ('root', '', 0), ('app', 'Work/app', 1), ('nested', 'Old/Work/app', 2);
             INSERT INTO managed_tasks
                 (task_id, archived_at, claimed_at, display_name, section_id,
                  position_in_section, provider, cwd)
             VALUES
                 ('active', NULL, '2026-01-01', 'Active', 'app', 0, 'claude', '/home/Old/Work/app'),
                 ('here', '2026-01-02', '2026-01-01', 'Here', NULL, NULL, 'claude', '/home/Work/app'),
                 ('longest', '2026-01-02', '2026-01-01', 'Longest', NULL, NULL, 'claude', '/home/Old/Work/app'),
                 ('worktree', '2026-01-02', '2026-01-01', 'Worktree', NULL, NULL, 'codex', NULL),
                 ('bare', '2026-01-02', '2026-01-01', 'Bare', NULL, NULL, 'claude', '/home/Work/app'),
                 ('subfolder', '2026-01-02', '2026-01-01', 'Subfolder', NULL, NULL, 'claude', '/home/Work/app/src'),
                 ('similar', '2026-01-02', '2026-01-01', 'Similar', NULL, NULL, 'claude', '/home/HomeWork/app'),
                 ('unrecorded', '2026-01-02', '2026-01-01', 'Unrecorded', NULL, NULL, 'codex', NULL);
             INSERT INTO managed_worktrees
                 (worktree_id, task_id, repository_git_dir, worktree_path, state, created_at, updated_at)
             VALUES
                 ('w1', 'worktree', '/home/Work/app/.git', '/data/w1', 'archived', '2026-01-01', '2026-01-01'),
                 ('w2', 'bare', '/home/Work/app.git', '/data/w2', 'archived', '2026-01-01', '2026-01-01'),
                 ('w3', NULL, '/home/Work/app/.git', '/data/w3', 'archived', '2026-01-01', '2026-01-01')",
        )
        .unwrap();
        let other_data = "
            SELECT task_id, archived_at, claimed_at, display_name, position_in_section,
                pin_position, provider, cwd
            FROM managed_tasks ORDER BY task_id;

            SELECT * FROM managed_sections ORDER BY section_id;
            SELECT * FROM managed_worktrees ORDER BY worktree_id;
            SELECT * FROM schema_migrations WHERE version <= 33 ORDER BY version";
        let before = glue.execute(other_data).unwrap();
        drop(glue);

        assert_eq!(
            migrate(&path).unwrap(),
            MigrationReport {
                migrated_tables: 1,
                unchanged_tables: 21,
                rewritten_rows: 3,
            }
        );

        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        assert_eq!(schema_migration::current_version(&mut glue).unwrap(), 34);
        assert_eq!(glue.execute(other_data).unwrap(), before);
        let tasks = glue
            .execute("SELECT task_id, section_id FROM managed_tasks ORDER BY task_id")
            .rows_as::<TaskSection>()
            .unwrap();
        assert_eq!(
            tasks
                .iter()
                .map(|task| (task.task_id.as_str(), task.section_id.as_deref()))
                .collect::<Vec<_>>(),
            [
                ("active", Some("app")),
                ("bare", None),
                ("here", Some("app")),
                ("longest", Some("nested")),
                ("similar", None),
                ("subfolder", None),
                ("unrecorded", None),
                ("worktree", Some("app")),
            ]
        );
    }

    #[test]
    fn rejects_older_and_already_migrated_stores_without_changing_their_version() {
        let dir = tempfile::tempdir().unwrap();
        let older = dir.path().join("older.redb");
        let current = dir.path().join("current.redb");

        write_v32(&older);
        write_v33(&current);
        migrate(&current).unwrap();

        for (path, expected) in [
            (older, DetectedSchemaVersion::V32),
            (current, DetectedSchemaVersion::V34),
        ] {
            assert!(matches!(
                migrate(&path),
                Err(TaskStoreError::IncompleteSchema)
            ));
            assert_eq!(detect_redb_schema(&path).unwrap(), expected);
        }
    }

    #[test]
    fn a_failed_history_write_leaves_the_original_store_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tasks.redb");
        write_v33(&path);

        // Fail only the v34 history insert, after the Tasks were rewritten.
        let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
        glue.execute(
            "INSERT INTO managed_sections (section_id, logical_path, position)
                 VALUES ('app', 'Work/app', 0);
             INSERT INTO managed_tasks
                 (task_id, archived_at, claimed_at, display_name, provider, cwd)
                 VALUES ('here', '2026-01-02', '2026-01-01', 'Here', 'claude', '/home/Work/app');
             CREATE INDEX reject_v34 ON schema_migrations (1 / (34 - version))",
        )
        .unwrap();
        drop(glue);
        let before = fs::read(&path).unwrap();

        let error = migrate_to_latest(&path).unwrap_err();
        assert!(error.to_string().contains("divisor"), "{error}");
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        assert_eq!(
            detect_redb_schema(&path).unwrap(),
            DetectedSchemaVersion::V33
        );
    }

    #[derive(FromGlueRow)]
    struct TaskSection {
        task_id: String,
        section_id: Option<String>,
    }
}
