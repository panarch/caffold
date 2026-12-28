use super::membership::task_store_join_error;
use crate::app::error::ApiError;
use crate::app::tasks::{TaskState, now_ms, previews::Previews};
#[cfg(test)]
use crate::task_store::ComposerSettings;
use crate::task_store::{ManagedTask, ManagedWorktree, RecentPrompt, TaskStoreError};

pub(super) async fn task_store_list_archived(
    state: &TaskState,
    cursor: Option<&str>,
    limit: usize,
) -> Result<(Vec<ManagedTask>, Option<String>), ApiError> {
    let store = state.task_store.clone();
    let cursor = cursor.map(ToOwned::to_owned);
    tokio::task::spawn_blocking(move || store.list_archived(cursor.as_deref(), limit))
        .await
        .map_err(task_store_join_error)?
        .map_err(task_store_api_error)
}

pub(super) async fn task_store_get(
    state: &TaskState,
    task_id: &str,
) -> Result<Option<ManagedTask>, ApiError> {
    let store = state.task_store.clone();
    let task_id = task_id.to_string();
    tokio::task::spawn_blocking(move || store.get(&task_id))
        .await
        .map_err(task_store_join_error)?
        .map_err(task_store_api_error)
}

#[cfg(test)]
pub(super) async fn task_store_get_archived(
    state: &TaskState,
    task_id: &str,
) -> Result<Option<ManagedTask>, ApiError> {
    let store = state.task_store.clone();
    let task_id = task_id.to_string();
    tokio::task::spawn_blocking(move || store.get_archived(&task_id))
        .await
        .map_err(task_store_join_error)?
        .map_err(task_store_api_error)
}

pub(super) async fn task_store_worktree_for_task(
    state: &TaskState,
    task_id: &str,
) -> Result<Option<ManagedWorktree>, ApiError> {
    let store = state.task_store.clone();
    let task_id = task_id.to_string();
    tokio::task::spawn_blocking(move || store.worktree_for_task(&task_id))
        .await
        .map_err(task_store_join_error)?
        .map_err(task_store_api_error)
}

#[cfg(test)]
pub(super) async fn task_store_claim(
    state: &TaskState,
    thread: ManagedTask,
) -> Result<ManagedTask, ApiError> {
    let store = state.task_store.clone();
    tokio::task::spawn_blocking(move || store.claim(thread, now_ms()))
        .await
        .map_err(task_store_join_error)?
        .map_err(task_store_api_error)
}

pub(super) async fn task_store_record_prompt(
    state: &TaskState,
    task_id: &str,
    prompt: RecentPrompt,
) -> Result<bool, ApiError> {
    let store = state.task_store.clone();
    let task_id = task_id.to_string();
    tokio::task::spawn_blocking(move || store.record_prompt(&task_id, prompt))
        .await
        .map_err(task_store_join_error)?
        .map_err(task_store_api_error)
}

pub(super) async fn task_store_mark_seen(
    state: &TaskState,
    task_id: &str,
    canonical_activity_ms: u64,
    completed_at_ms: Option<u64>,
) -> Result<Option<ManagedTask>, ApiError> {
    let store = state.task_store.clone();
    let task_id = task_id.to_string();
    tokio::task::spawn_blocking(move || {
        store.mark_seen(&task_id, canonical_activity_ms, completed_at_ms, now_ms())
    })
    .await
    .map_err(task_store_join_error)?
    .map_err(task_store_api_error)
}

#[cfg(test)]
pub(super) async fn task_store_update_composer_settings(
    state: &TaskState,
    task_id: &str,
    model: Option<&str>,
    reasoning_effort: Option<&str>,
    speed: &str,
    permission_mode: Option<&str>,
) -> Result<Option<ManagedTask>, ApiError> {
    state
        .task_runtime
        .persist_composer_settings(
            task_id,
            ComposerSettings {
                model: model.map(str::to_string),
                reasoning_effort: reasoning_effort.map(str::to_string),
                speed: speed.to_string(),
                permission_mode: permission_mode.map(str::to_string),
            },
        )
        .await
}

pub(super) async fn task_store_archive(
    state: &TaskState,
    task_id: &str,
) -> Result<Option<ManagedTask>, ApiError> {
    state.lifecycle.archive_record(task_id).await
}

#[derive(Clone, Copy)]
pub(super) enum ManagedTaskMembership {
    Active,
    Archived,
}

pub(super) async fn task_store_delete_task_rows(
    state: &TaskState,
    task_id: &str,
    membership: ManagedTaskMembership,
    worktree_id: Option<&str>,
) -> Result<bool, ApiError> {
    let store = state.task_store.clone();
    let task_id = task_id.to_string();
    let worktree_id = worktree_id.map(str::to_string);
    let previews = state.task_runtime.previews.clone();
    tokio::task::spawn_blocking(move || {
        let deleted_previews = store.transaction(|tables| {
            let deleted = match membership {
                ManagedTaskMembership::Active => tables.delete_active_managed_task(&task_id)?,
                ManagedTaskMembership::Archived => tables.delete_archived_managed_task(&task_id)?,
            };
            if !deleted {
                return Ok(None);
            }

            tables.clear_issue_task(&task_id)?;
            if matches!(membership, ManagedTaskMembership::Active) {
                tables.remove_task_subscriptions(&task_id)?;
            }
            if let Some(worktree_id) = worktree_id.as_deref()
                && !tables.delete_managed_worktree(worktree_id)?
            {
                return Err(TaskStoreError::UnexpectedPayload);
            }
            Previews::remove_rows(tables, &task_id).map(Some)
        })?;

        let Some(ids) = deleted_previews else {
            return Ok(false);
        };
        previews.cleanup(&ids);
        Ok(true)
    })
    .await
    .map_err(task_store_join_error)?
    .map_err(task_store_api_error)
}

pub(super) fn task_store_api_error(error: TaskStoreError) -> ApiError {
    match error {
        TaskStoreError::InvalidCursor => ApiError::BadRequest {
            code: "task_cursor_invalid",
            message: error.to_string(),
        },
        error @ TaskStoreError::TaskReorderUnavailable(_) => ApiError::Conflict {
            code: "task_reorder_unavailable",
            message: error.to_string(),
        },
        error @ TaskStoreError::TaskReorderConflict(_) => ApiError::Conflict {
            code: "task_reorder_conflict",
            message: error.to_string(),
        },
        error @ TaskStoreError::TaskPinUnavailable(_) => ApiError::Conflict {
            code: "task_pin_unavailable",
            message: error.to_string(),
        },
        error @ TaskStoreError::SectionReorderUnavailable(_) => ApiError::Conflict {
            code: "section_reorder_unavailable",
            message: error.to_string(),
        },
        error @ TaskStoreError::SectionReorderConflict(_) => ApiError::Conflict {
            code: "section_reorder_conflict",
            message: error.to_string(),
        },
        error => ApiError::Internal(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::tasks::board;
    use crate::{
        agent::codex::CodexThreadClient,
        app::tasks::test_support::task_state_with_codex_client,
        fs::RootedFs,
        task_store::{BoardIssue, IssuePlacement, RunBy},
    };
    use serde_json::{Value, json};
    use std::{collections::HashMap, fs, path::PathBuf};

    #[tokio::test]
    async fn deleting_either_membership_clears_only_its_links_after_the_whole_transaction_succeeds()
    {
        let dir = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(dir.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let store = &state.task_store;
        store
            .transaction(|t| {
                for task in ["active", "archived"] {
                    t.insert_managed_task(&ManagedTask::new(task, RunBy::Codex, None, None, None))?;
                    for bot in ["a", "b"] {
                        board::insert_issues(
                            t,
                            &[BoardIssue {
                                issue_id: format!("{bot}-{task}"),
                                workspace_id: bot.into(),
                                title: "T".into(),
                                description: String::new(),
                                task_id: Some(task.into()),
                                bot_id: None,
                                placement: if task == "archived" {
                                    IssuePlacement::Closed { at: 100 }
                                } else {
                                    IssuePlacement::Card {
                                        row: 0,
                                        column: 0,
                                        box_id: None,
                                    }
                                },
                            }],
                        )?;
                    }
                }
                Ok(())
            })
            .unwrap();
        let mut paths = HashMap::new();
        for task in ["active", "archived"] {
            let result = state
                .task_runtime
                .execute_mcp_tool(task, "create_preview", json!({"title": "sample"}))
                .await
                .unwrap();
            let row: Value = serde_json::from_str(&result).unwrap();
            let index = PathBuf::from(row["directoryPath"].as_str().unwrap()).join("index.html");
            fs::write(&index, "sample").unwrap();
            paths.insert(task, index);
        }
        store
            .transaction(|t| {
                t.archive_managed_task("archived", 123)?;
                Ok(())
            })
            .unwrap();

        for (task, membership) in [
            ("archived", ManagedTaskMembership::Archived),
            ("active", ManagedTaskMembership::Active),
        ] {
            let link = |bot: &str| {
                store
                    .read(|t| t.issue(&format!("{bot}-{task}")))
                    .unwrap()
                    .unwrap()
                    .task_id
            };

            assert!(
                task_store_delete_task_rows(&state, task, membership, Some("missing"))
                    .await
                    .is_err()
            );
            assert_eq!(link("a").as_deref(), Some(task));
            assert!(paths[task].is_file());
            assert_eq!(store.read(|t| t.previews(task)).unwrap().len(), 1);

            assert!(
                task_store_delete_task_rows(&state, task, membership, None)
                    .await
                    .unwrap()
            );
            assert!(!paths[task].exists());
            assert!(store.read(|t| t.previews(task)).unwrap().is_empty());
            assert_eq!(link("a"), None);
            assert_eq!(link("b"), None);
        }
    }
}
