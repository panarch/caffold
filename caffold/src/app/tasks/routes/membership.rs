use super::commands::require_codex_thread_connection;
use super::store::{
    ManagedTaskMembership, task_store_api_error, task_store_archive, task_store_delete_task_rows,
    task_store_get, task_store_worktree_for_task,
};
use super::{
    SectionReorderRequest, SectionReorderResponse, TaskDeleteRequest, TaskDeleteResponse,
    TaskForceArchiveRequest, TaskPinResponse, TaskReorderRequest, TaskReorderResponse,
    TaskRestoreResponse,
};
use crate::agent;
use crate::agent::{Conversation, Driver};
use crate::app::error::ApiError;
use crate::app::tasks::active_list::{ActiveTask, runs_in_managed_worktree};
use crate::app::tasks::archived::ArchivedTaskRecord;
use crate::app::tasks::bots;
use crate::app::tasks::lifecycle::blocks_archive;
use crate::app::tasks::presence::{active_record, archived_record, moved_refusal, refusal};
use crate::app::tasks::projection::apply_managed_task_metadata;
use crate::app::tasks::recovery::{
    ActiveTaskRecovery, ActiveTaskRecoveryReason, ManagedCodexThreadLocation,
};
use crate::app::tasks::{TaskState, recovery};
use crate::task_store::{ManagedTask, ManagedWorktreeState};
use axum::Json;
use axum::extract::Path as AxumPath;
use axum::extract::State;

pub(super) async fn task_delete(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
    request: Option<Json<TaskDeleteRequest>>,
) -> Result<Json<TaskDeleteResponse>, ApiError> {
    bots::require_regular(&state.task_store, &task_id).await?;
    let _mutation = state.task_sessions.reserve_mutation(&task_id).await;
    let request = request.map(|Json(request)| request).unwrap_or_default();
    if let Some(managed) = task_store_get(&state, &task_id).await? {
        if task_store_worktree_for_task(&state, &task_id)
            .await?
            .is_none()
        {
            return Err(refusal(Some(&managed)));
        }
        return delete_broken_task(&state, managed, request).await;
    }

    if request.confirm_broken_worktree_deletion || request.expected_worktree_id.is_some() {
        return Err(ApiError::Conflict {
            code: "broken_worktree_confirmation_stale",
            message:
                "the confirmed Task is no longer active; open its current state before deleting"
                    .to_string(),
        });
    }
    let archived = archived_record(&state.task_store, &task_id).await?;
    let worktree = task_store_worktree_for_task(&state, &task_id).await?;
    if let Some(worktree) = &worktree
        && worktree.state != ManagedWorktreeState::Archived
    {
        return Err(ApiError::BadRequest {
            code: "task_not_archived",
            message: "managed worktree is not archived".to_string(),
        });
    }

    let agent = state.task_runtime.agent_for(&archived).await?;
    let driver = agent.driver();
    let retained = driver.begin_conversation_deletion(&task_id).await?;
    let deleted = task_store_delete_task_rows(
        &state,
        &task_id,
        ManagedTaskMembership::Archived,
        worktree
            .as_ref()
            .map(|worktree| worktree.worktree_id.as_str()),
    )
    .await?;
    if !deleted {
        return Err(moved_refusal(&state.task_store, &task_id).await);
    }
    finish_deletion(&state, &task_id, retained).await;
    Ok(Json(TaskDeleteResponse { task_id }))
}

async fn delete_broken_task(
    state: &TaskState,
    managed: ManagedTask,
    request: TaskDeleteRequest,
) -> Result<Json<TaskDeleteResponse>, ApiError> {
    let task_id = managed.task_id;
    let Some(expected_id) = request
        .expected_worktree_id
        .filter(|_| request.confirm_broken_worktree_deletion)
    else {
        return Err(ApiError::BadRequest {
            code: "broken_worktree_confirmation_required",
            message: "deleting a broken Task requires confirmation and expectedWorktreeId"
                .to_string(),
        });
    };

    let worktree = state
        .lifecycle
        .preflight_broken_deletion(task_id.clone(), expected_id.clone())
        .await?;
    let managed = active_record(&state.task_store, &task_id).await?;
    let driver = task_provider_driver(state, &managed)
        .await?
        .map_err(ApiError::from)?;
    match driver.describe(&task_id).await {
        Ok(Some(conversation))
            if matches!(conversation.status, agent::ThreadStatus::Active { .. }) =>
        {
            return Err(ApiError::BadRequest {
                code: "task_active",
                message: "active tasks cannot be deleted".to_string(),
            });
        }
        Ok(_) | Err(agent::AgentError::ConversationGone(_)) => {}
        Err(error) => return Err(error.into()),
    }

    // Acquisition and description can wait on the provider. Confirmation is
    // still scoped to a broken, owned slot after that wait.
    state
        .lifecycle
        .preflight_broken_deletion(task_id.clone(), expected_id.clone())
        .await?;

    state.lifecycle.close_terminal(&task_id);
    driver.delete_conversation_contents(&task_id).await?;
    state
        .lifecycle
        .delete_broken_files(task_id.clone(), expected_id)
        .await?;
    if !task_store_delete_task_rows(
        state,
        &task_id,
        ManagedTaskMembership::Active,
        Some(&worktree.worktree_id),
    )
    .await?
    {
        return Err(moved_refusal(&state.task_store, &task_id).await);
    }
    finish_deletion(state, &task_id, Some(&driver)).await;

    Ok(Json(TaskDeleteResponse { task_id }))
}

async fn finish_deletion(state: &TaskState, task_id: &str, retained: Option<&Driver>) {
    // The durable deletion is already committed. A private provider reference
    // that could not be unlinked must not strand the UI on a deleted Task.
    if let Some(driver) = retained
        && let Err(error) = driver.forget_deleted_conversation(task_id).await
    {
        eprintln!("failed to forget provider references for deleted Task {task_id}: {error}");
    }
    state.lifecycle.delete_task_resources(task_id).await;
    state
        .lifecycle
        .notify_task_removed(&state.task_runtime, task_id, "deleted")
        .await;
    // Its Section is no longer listed if this was the last Task there.
    state.task_list_events.refresh();
}

pub(super) async fn task_archive(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<ArchivedTaskRecord>, ApiError> {
    match state
        .lifecycle
        .archive_task(&state.task_runtime, &task_id)
        .await
    {
        Ok(task) => Ok(Json(task)),
        Err(error) => Err(archive_failure(&state, &task_id, error).await),
    }
}

pub(super) async fn task_force_archive(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
    Json(request): Json<TaskForceArchiveRequest>,
) -> Result<Json<ArchivedTaskRecord>, ApiError> {
    bots::require_regular(&state.task_store, &task_id).await?;
    // Own an accepted destructive request even if its browser leaves.
    tokio::spawn(force_archive_task(state, task_id, request))
        .await
        .map_err(task_store_join_error)?
}

async fn force_archive_task(
    state: TaskState,
    task_id: String,
    request: TaskForceArchiveRequest,
) -> Result<Json<ArchivedTaskRecord>, ApiError> {
    let _mutation = state.task_sessions.reserve_mutation(&task_id).await;
    let managed = active_record(&state.task_store, &task_id).await?;
    state
        .lifecycle
        .preflight_force_archive(task_id.clone(), request.expected_worktree_id.clone())
        .await?;
    let driver = task_provider_driver(&state, &managed)
        .await?
        .map_err(ApiError::from)?;

    let observed = match driver.describe(&task_id).await {
        Ok(observed) => observed,
        Err(agent::AgentError::ConversationGone(_)) => None,
        Err(error) => return Err(error.into()),
    };
    if observed.as_ref().is_some_and(blocks_archive)
        || state
            .task_sessions
            .snapshot(&task_id)
            .await
            .is_some_and(|snapshot| snapshot.active_turn_id.is_some())
    {
        return Err(ApiError::BadRequest {
            code: "task_active",
            message: "Finish or stop the running Task before archiving it.".to_string(),
        });
    }

    state
        .lifecycle
        .preflight_force_archive(task_id.clone(), request.expected_worktree_id.clone())
        .await?;
    state.lifecycle.close_terminal(&task_id);
    // Closing the native conversation precedes removal so it cannot continue
    // writing into the checkout. No conversation history is deleted.
    driver.ensure_conversation_archived(&task_id).await?;
    state
        .lifecycle
        .force_archive_worktree(task_id.clone(), request.expected_worktree_id)
        .await?;

    let archived =
        task_store_archive(&state, &task_id)
            .await?
            .ok_or_else(|| ApiError::Conflict {
                code: "task_archive_changed",
                message: "The Task changed while archiving. Reload its current state.".to_string(),
            })?;
    state.task_sessions.forget_thread(&task_id).await;
    state
        .lifecycle
        .notify_task_removed(&state.task_runtime, &task_id, "archived")
        .await;
    // Git may be unavailable, so the retained Task row owns this response.
    // Never recreate the discarded checkout as a rollback after removal.
    Ok(Json(ArchivedTaskRecord::unavailable(&archived)))
}

async fn archive_failure(state: &TaskState, task_id: &str, error: ApiError) -> ApiError {
    let code = match &error {
        ApiError::Diagnostic(body) => body.code,
        ApiError::BadRequest { code, .. } | ApiError::Conflict { code, .. } => code,
        _ => return error,
    };
    if !code.starts_with("managed_worktree_") {
        return error;
    }
    let Ok(Some(record)) = task_store_worktree_for_task(state, task_id).await else {
        return error;
    };
    if state
        .lifecycle
        .preflight_force_archive(task_id.to_string(), record.worktree_id.clone())
        .await
        .is_err()
    {
        return error;
    }

    let mut body = error.into_error_body();
    body.allowed_actions
        .get_or_insert_with(Vec::new)
        .push("forceArchive");
    body.worktree_id = Some(record.worktree_id);
    body.worktree_path = Some(record.worktree_path);
    ApiError::Diagnostic(Box::new(body))
}

/// Resolve every Caffold-owned input before exposing provider acquisition as
/// best-effort. The outer result is local; only the inner result belongs to the
/// provider and may be degraded by archive/list callers.
pub(super) async fn task_provider_driver(
    state: &TaskState,
    managed: &ManagedTask,
) -> Result<Result<Driver, agent::AgentError>, ApiError> {
    Ok(state
        .task_runtime
        .resolve_task_agent(managed)
        .await
        .map_err(ApiError::Internal)?
        .map(|agent| agent.driver()))
}

pub(super) async fn task_restore(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<TaskRestoreResponse>, ApiError> {
    let (task, active_top_placement) = state
        .lifecycle
        .restore_task(&state.task_runtime, &task_id)
        .await?;
    Ok(Json(TaskRestoreResponse {
        task,
        active_top_placement,
    }))
}

pub(super) async fn task_reorder(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
    Json(request): Json<TaskReorderRequest>,
) -> Result<Json<TaskReorderResponse>, ApiError> {
    bots::require_regular(&state.task_store, &task_id).await?;
    let before_task_id = request
        .before_task_id
        .map(|task_id| task_id.trim().to_string());
    if before_task_id.as_deref() == Some("") {
        return Err(ApiError::BadRequest {
            code: "task_reorder_anchor_invalid",
            message: "beforeTaskId must be a non-empty Task ID or null".to_string(),
        });
    }

    let store = state.task_store.clone();
    let moved_task_id = task_id.clone();
    let requested_anchor = before_task_id.clone();
    let changed = tokio::task::spawn_blocking(move || {
        store.transaction(|tables| {
            tables.move_managed_task_before(&moved_task_id, requested_anchor.as_deref())
        })
    })
    .await
    .map_err(task_store_join_error)?
    .map_err(task_store_api_error)?;
    if changed {
        state.task_list_events.refresh();
    }
    Ok(Json(TaskReorderResponse {
        task_id,
        before_task_id,
        changed,
    }))
}

pub(super) async fn task_pin(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<TaskPinResponse>, ApiError> {
    bots::require_regular(&state.task_store, &task_id).await?;
    change_pin(state, task_id, true).await
}

pub(super) async fn task_unpin(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<TaskPinResponse>, ApiError> {
    bots::require_regular(&state.task_store, &task_id).await?;
    change_pin(state, task_id, false).await
}

async fn change_pin(
    state: TaskState,
    task_id: String,
    pinned: bool,
) -> Result<Json<TaskPinResponse>, ApiError> {
    let store = state.task_store.clone();
    let target_task_id = task_id.clone();
    let changed = tokio::task::spawn_blocking(move || {
        store.transaction(|tables| {
            if pinned {
                tables.pin_managed_task(&target_task_id)
            } else {
                tables.unpin_managed_task(&target_task_id)
            }
        })
    })
    .await
    .map_err(task_store_join_error)?
    .map_err(task_store_api_error)?;
    if changed {
        state.task_list_events.refresh();
    }
    Ok(Json(TaskPinResponse {
        task_id,
        pinned,
        changed,
    }))
}

pub(super) async fn section_reorder(
    State(state): State<TaskState>,
    AxumPath(section_id): AxumPath<String>,
    Json(request): Json<SectionReorderRequest>,
) -> Result<Json<SectionReorderResponse>, ApiError> {
    let before_section_id = request
        .before_section_id
        .map(|section_id| section_id.trim().to_string());
    if before_section_id.as_deref() == Some("") {
        return Err(ApiError::BadRequest {
            code: "section_reorder_anchor_invalid",
            message: "beforeSectionId must be a non-empty Section ID or null".to_string(),
        });
    }

    let store = state.task_store.clone();
    let moved_section_id = section_id.clone();
    let requested_anchor = before_section_id.clone();
    let changed = tokio::task::spawn_blocking(move || {
        store.transaction(|tables| {
            tables.move_managed_section_before(&moved_section_id, requested_anchor.as_deref())
        })
    })
    .await
    .map_err(task_store_join_error)?
    .map_err(task_store_api_error)?;
    if changed {
        state.task_list_events.refresh();
    }
    Ok(Json(SectionReorderResponse {
        section_id,
        before_section_id,
        changed,
    }))
}

pub(super) fn task_store_join_error(error: tokio::task::JoinError) -> ApiError {
    ApiError::Internal(format!("task store worker failed: {error}"))
}

pub(super) async fn task_recovery_recheck(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<ActiveTaskRecovery>, ApiError> {
    bots::require_regular(&state.task_store, &task_id).await?;
    let managed = active_record(&state.task_store, &task_id).await?;
    let worktree = runs_in_managed_worktree(&state.task_store, &task_id).await?;
    let connection = require_codex_thread_connection(&state).await?;
    let recovery = match recovery::locate_thread(&connection.client, &task_id).await? {
        ManagedCodexThreadLocation::Active(thread) => {
            match state
                .detail
                .record_from_conversation(&Conversation::from(&thread))
            {
                Ok(mut task) => {
                    apply_managed_task_metadata(&mut task, &managed);
                    ActiveTaskRecovery::new(
                        ActiveTask::of(&task, worktree),
                        ActiveTaskRecoveryReason::SectionPlacementPending,
                    )
                }
                Err(_) => recovery::cached_recovery(
                    &managed,
                    ActiveTaskRecoveryReason::TemporarilyUnavailable,
                    worktree,
                ),
            }
        }
        ManagedCodexThreadLocation::Archived(thread) => {
            match state
                .detail
                .record_from_conversation(&Conversation::from(&thread))
            {
                Ok(mut task) => {
                    apply_managed_task_metadata(&mut task, &managed);
                    ActiveTaskRecovery::new(
                        ActiveTask::of(&task, worktree),
                        ActiveTaskRecoveryReason::CodexArchived,
                    )
                }
                Err(_) => recovery::cached_recovery(
                    &managed,
                    ActiveTaskRecoveryReason::TemporarilyUnavailable,
                    worktree,
                ),
            }
        }
        ManagedCodexThreadLocation::Missing => {
            recovery::cached_recovery(&managed, ActiveTaskRecoveryReason::ThreadMissing, worktree)
        }
    };
    Ok(Json(recovery))
}

pub(super) async fn task_recovery_restore(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<TaskRestoreResponse>, ApiError> {
    bots::require_regular(&state.task_store, &task_id).await?;
    let managed = active_record(&state.task_store, &task_id).await?;
    let worktree = runs_in_managed_worktree(&state.task_store, &task_id).await?;
    let connection = require_codex_thread_connection(&state).await?;
    let (thread, unarchived) = match recovery::locate_thread(&connection.client, &task_id).await? {
        ManagedCodexThreadLocation::Active(thread) => (thread, false),
        ManagedCodexThreadLocation::Archived(_) => {
            (connection.client.unarchive_thread(&task_id).await?, true)
        }
        ManagedCodexThreadLocation::Missing => return Err(task_recovery_changed_error()),
    };

    state.task_sessions.forget_thread(&task_id).await;
    state
        .task_sessions
        .observe_thread_metadata(Conversation::from(&thread))
        .await;
    let mut task = state
        .detail
        .record_from_conversation(&Conversation::from(&thread))?;
    apply_managed_task_metadata(&mut task, &managed);

    let placement = match state.lifecycle.place_active_task(&task).await {
        Ok(Some(placement)) => placement,
        Ok(None) => {
            if unarchived {
                let _ = connection.client.archive_thread(&task_id).await;
                state.task_sessions.forget_thread(&task_id).await;
            }
            return Err(moved_refusal(&state.task_store, &task_id).await);
        }
        Err(error) => {
            if unarchived
                && let Err(rollback_error) = connection.client.archive_thread(&task_id).await
            {
                eprintln!(
                    "failed to re-archive Codex thread while rolling back recovery restore: {rollback_error}"
                );
            }
            if unarchived {
                state.task_sessions.forget_thread(&task_id).await;
            }
            return Err(error);
        }
    };

    let task = ActiveTask::of(&task, worktree);
    state
        .task_list_events
        .place(task.clone(), placement.clone());
    Ok(Json(TaskRestoreResponse {
        task,
        active_top_placement: placement,
    }))
}

pub(super) async fn task_recovery_archive(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<ArchivedTaskRecord>, ApiError> {
    bots::require_regular(&state.task_store, &task_id).await?;
    let managed = active_record(&state.task_store, &task_id).await?;
    let connection = require_codex_thread_connection(&state).await?;
    let thread = match recovery::locate_thread(&connection.client, &task_id).await? {
        ManagedCodexThreadLocation::Archived(thread) => thread,
        ManagedCodexThreadLocation::Active(_) | ManagedCodexThreadLocation::Missing => {
            return Err(task_recovery_changed_error());
        }
    };
    let mut task = ArchivedTaskRecord::from_conversation(
        &state.fs,
        &state.task_store,
        &managed,
        Conversation::from(&thread),
    )?;
    task.conversation_available = false;

    state
        .lifecycle
        .preflight_archive_worktree(task_id.clone())
        .await?;
    state.lifecycle.close_terminal(&task_id);
    let worktree = state.lifecycle.archive_worktree(task_id.clone()).await?;
    match task_store_archive(&state, &task_id).await {
        Ok(Some(_)) => {}
        Ok(None) => {
            state
                .lifecycle
                .rollback_archived_worktree(&task_id, &worktree)
                .await;
            return Err(moved_refusal(&state.task_store, &task_id).await);
        }
        Err(error) => {
            state
                .lifecycle
                .rollback_archived_worktree(&task_id, &worktree)
                .await;
            return Err(error);
        }
    }
    state.task_sessions.forget_thread(&task_id).await;
    state
        .lifecycle
        .notify_task_removed(&state.task_runtime, &task_id, "archived")
        .await;
    Ok(Json(task))
}

pub(super) async fn task_recovery_remove(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<TaskDeleteResponse>, ApiError> {
    bots::require_regular(&state.task_store, &task_id).await?;
    active_record(&state.task_store, &task_id).await?;
    let connection = require_codex_thread_connection(&state).await?;
    if !matches!(
        recovery::locate_thread(&connection.client, &task_id).await?,
        ManagedCodexThreadLocation::Missing
    ) {
        return Err(task_recovery_changed_error());
    }

    let worktree = task_store_worktree_for_task(&state, &task_id).await?;
    state
        .lifecycle
        .preflight_archive_worktree(task_id.clone())
        .await?;
    state.lifecycle.close_terminal(&task_id);
    let archived_worktree = state.lifecycle.archive_worktree(task_id.clone()).await?;
    match task_store_delete_task_rows(
        &state,
        &task_id,
        ManagedTaskMembership::Active,
        worktree
            .as_ref()
            .map(|worktree| worktree.worktree_id.as_str()),
    )
    .await
    {
        Ok(true) => {}
        Ok(false) => {
            state
                .lifecycle
                .rollback_archived_worktree(&task_id, &archived_worktree)
                .await;
            return Err(moved_refusal(&state.task_store, &task_id).await);
        }
        Err(error) => {
            state
                .lifecycle
                .rollback_archived_worktree(&task_id, &archived_worktree)
                .await;
            return Err(error);
        }
    }
    state.lifecycle.delete_task_resources(&task_id).await;
    state
        .lifecycle
        .notify_task_removed(&state.task_runtime, &task_id, "deleted")
        .await;
    Ok(Json(TaskDeleteResponse { task_id }))
}

pub(super) fn task_recovery_changed_error() -> ApiError {
    ApiError::BadRequest {
        code: "task_recovery_changed",
        message: "Task recovery state changed; recheck the Task before trying again".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::super::TasksQuery;
    use super::super::list::{list_archived_tasks, list_managed_tasks};
    use super::super::router;
    use super::super::store::task_store_get_archived;
    use crate::agent::codex::CodexThreadClient;
    use crate::agent::codex::CodexThreadError;
    use crate::agent::codex::{
        CodexReadiness, CodexReadinessReason, CodexReadinessState, CodexThread, MockCodexResponse,
    };
    use crate::app::tasks::detail::loading_detail;
    use crate::app::tasks::live::TaskLiveSource;
    use crate::app::tasks::projection::task_record_from_conversation;
    use crate::app::tasks::worktrees::{ArchiveOutcome, IsolateOutcome, inspect_ready_worktree};
    use crate::app::tasks::{TaskDetailPublication, TaskDetailSync};
    use crate::git;
    use crate::task_store;
    use crate::task_store::ManagedWorktree;
    use axum::body::Body;
    use axum::extract::Query;
    use axum::http::{Request, StatusCode};
    use futures_util::StreamExt;
    use serde_json::{Value as JsonValue, json};
    use std::time::Duration;
    use std::{
        fs,
        path::{Path, PathBuf},
    };
    use tower::ServiceExt;
    use uuid::Uuid;

    use super::super::test_support::*;
    use super::*;
    use crate::{
        app::tasks::{
            events::{TaskEventPosition, TaskEventRecord, TaskEventScope},
            recovery::ActiveTaskRecoveryAction,
            test_support::*,
        },
        fs::RootedFs,
        task_store::RunBy,
    };

    #[tokio::test]
    async fn permanent_delete_rejects_tasks_outside_the_archived_membership() {
        let root = tempfile::tempdir().unwrap();
        let active_id = "thread-active-delete";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, active_id, root.path()).await;

        assert!(matches!(
            task_delete(State(state.clone()), AxumPath(active_id.to_string()), None).await,
            Err(ApiError::BadRequest {
                code: "task_not_archived",
                ..
            })
        ));
        assert!(matches!(
            task_delete(
                State(state.clone()),
                AxumPath("thread-unknown-delete".to_string()),
                None
            )
            .await,
            Err(ApiError::NotFound {
                code: "task_not_found",
                ..
            })
        ));
        assert!(state.task_store.get(active_id).unwrap().is_some());
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn broken_task_http_and_live_diagnosis_do_not_need_a_provider_and_confirmed_delete_cleans_rows()
     {
        use futures_util::StreamExt;
        use std::os::unix::fs::PermissionsExt;

        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "broken-http";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/read",
                json!({"thread": broken_thread(id, &source, "idle")}),
            ),
            MockCodexResponse::ok("thread/delete", json!({})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, &source).await;
        let worktree = isolate_broken_fixture(&state, id, &source).await;
        let checkout = inspect_ready_worktree(&worktree).unwrap();
        fs::remove_dir_all(&checkout.git_dir).unwrap();

        let objects = checkout.path.join("backup/objects");
        fs::create_dir_all(&objects).unwrap();
        fs::write(objects.join("blob"), "payload").unwrap();
        fs::set_permissions(&objects, fs::Permissions::from_mode(0o555)).unwrap();

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .uri(format!("/api/tasks/{id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::CONFLICT);
        let body: JsonValue = serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), 8192)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(body["error"]["code"], "managed_worktree_not_repository");
        assert_eq!(body["error"]["allowedActions"], json!(["deleteTask"]));
        assert_eq!(body["error"]["worktreeId"], worktree.worktree_id);
        assert_eq!(body["error"]["worktreePath"], worktree.worktree_path);

        let mut live = state.detail.stream(id).await.unwrap();
        let initial = serde_json::to_value(live.next().await.unwrap()).unwrap();
        assert_eq!(initial["payload"]["error"], body["error"]);
        assert!(initial["payload"]["detail"]["task"].is_null());

        let archive = task_archive(State(state.clone()), AxumPath(id.to_string())).await;
        assert!(matches!(archive, Err(ApiError::Diagnostic(ref diagnosis))
            if diagnosis.code == "managed_worktree_not_repository"
                && diagnosis.allowed_actions.as_ref().unwrap().contains(&"forceArchive")
                && diagnosis.worktree_id.as_deref() == Some(worktree.worktree_id.as_str())));
        assert!(client.mock_requests().await.is_empty());

        let unconfirmed = task_delete(State(state.clone()), AxumPath(id.to_string()), None).await;
        assert!(matches!(
            unconfirmed,
            Err(ApiError::BadRequest {
                code: "broken_worktree_confirmation_required",
                ..
            })
        ));
        assert!(client.mock_requests().await.is_empty());
        assert!(objects.join("blob").exists());

        let response = router(state.clone()).oneshot(axum::http::Request::builder()
            .method("DELETE").uri(format!("/api/tasks/{id}")) .header("content-type", "application/json")
            .body(Body::from(json!({"confirmBrokenWorktreeDeletion": true, "expectedWorktreeId": worktree.worktree_id}).to_string())).unwrap()).await.unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        assert!(state.task_store.get(id).unwrap().is_none());
        assert!(state.task_store.worktree_for_task(id).unwrap().is_none());
        assert!(!checkout.path.exists());
        assert!(git_branch_exists(&source, &checkout.branch_name));
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/read", "thread/delete"]
        );
    }

    fn broken_thread(id: &str, source: &Path, status: &str) -> JsonValue {
        json!({"id": id, "preview": "Broken Task", "status": {"type": status, "activeFlags": []},
            "cwd": source.display().to_string(), "createdAt": 1.0, "updatedAt": 1.0, "turns": []})
    }

    async fn isolate_broken_fixture(state: &TaskState, id: &str, source: &Path) -> ManagedWorktree {
        state
            .lifecycle
            .isolate_current_task(
                source.to_path_buf(),
                id.to_string(),
                "Broken Task".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap();
        state.task_store.worktree_for_task(id).unwrap().unwrap()
    }

    #[tokio::test]
    async fn broken_delete_rejects_a_stale_confirmation_before_native_deletion() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "broken-changed";
        let (read, release) = MockCodexResponse::gated_ok(
            "thread/read",
            json!({"thread": broken_thread(id, &source, "idle")}),
        );
        let client = CodexThreadClient::mock(vec![read]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, &source).await;
        let worktree = isolate_broken_fixture(&state, id, &source).await;
        let checkout = inspect_ready_worktree(&worktree).unwrap();
        fs::remove_dir_all(&checkout.path).unwrap();

        let deleting = tokio::spawn(task_delete(
            State(state.clone()),
            AxumPath(id.to_string()),
            Some(Json(TaskDeleteRequest {
                confirm_broken_worktree_deletion: true,
                expected_worktree_id: Some(worktree.worktree_id.clone()),
            })),
        ));
        tokio::time::timeout(Duration::from_secs(3), async {
            while client.mock_requests().await.is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();

        git::remove_worktree_admin_entries(&checkout.path, &checkout.common_dir).unwrap();
        git::restore_attached_worktree(&checkout.common_dir, &checkout.path, &checkout.branch_name)
            .unwrap();
        fs::write(checkout.path.join("dirty.txt"), "must stay").unwrap();

        release.send(()).unwrap();
        assert!(
            matches!(deleting.await.unwrap(), Err(ApiError::Diagnostic(ref body)) if body.code == "managed_worktree_not_broken")
        );
        assert!(state.task_store.get(id).unwrap().is_some());
        assert_eq!(
            fs::read_to_string(checkout.path.join("dirty.txt")).unwrap(),
            "must stay"
        );
        assert_eq!(client.mock_requests().await.len(), 1);
    }

    #[tokio::test]
    async fn broken_delete_keeps_files_and_rows_when_provider_deletion_fails_or_turn_is_active() {
        for (status, fail_describe, fail_delete) in [
            ("active", false, false),
            ("idle", true, false),
            ("idle", false, true),
        ] {
            let root = tempfile::tempdir().unwrap();
            let source = root.path().join("source");
            initialize_git_repository(&source);
            let id = "broken-refused";
            let description = if fail_describe {
                MockCodexResponse::error("thread/read", CodexThreadError::ProcessUnavailable)
            } else {
                MockCodexResponse::ok(
                    "thread/read",
                    json!({"thread": broken_thread(id, &source, status)}),
                )
            };
            let mut responses = vec![description];
            if fail_delete {
                responses.push(MockCodexResponse::error(
                    "thread/delete",
                    CodexThreadError::ProcessUnavailable,
                ));
            }
            let client = CodexThreadClient::mock(responses);
            let state =
                task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone())
                    .await;
            manage_test_thread(&state, id, &source).await;
            let worktree = isolate_broken_fixture(&state, id, &source).await;
            let checkout = inspect_ready_worktree(&worktree).unwrap();
            fs::remove_dir_all(&checkout.git_dir).unwrap();

            let result = task_delete(
                State(state.clone()),
                AxumPath(id.to_string()),
                Some(Json(TaskDeleteRequest {
                    confirm_broken_worktree_deletion: true,
                    expected_worktree_id: Some(worktree.worktree_id.clone()),
                })),
            )
            .await;
            if fail_describe || fail_delete {
                assert!(matches!(result, Err(ApiError::Agent(_))));
            } else {
                assert!(matches!(
                    result,
                    Err(ApiError::BadRequest {
                        code: "task_active",
                        ..
                    })
                ));
            }
            assert!(checkout.path.exists());
            assert!(state.task_store.get(id).unwrap().is_some());
            assert!(state.task_store.worktree_for_task(id).unwrap().is_some());
            assert_eq!(
                client.mock_requests().await.len(),
                if fail_delete { 2 } else { 1 }
            );
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn broken_delete_retries_after_native_contents_are_gone_and_filesystem_cleanup_failed() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "broken-partial-files";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/read",
                json!({"thread": broken_thread(id, &source, "idle")}),
            ),
            MockCodexResponse::ok("thread/delete", json!({})),
            MockCodexResponse::error(
                "thread/read",
                CodexThreadError::ThreadUnavailable("already deleted".to_string()),
            ),
            MockCodexResponse::error(
                "thread/delete",
                CodexThreadError::ThreadUnavailable("already deleted".to_string()),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, &source).await;
        let worktree = isolate_broken_fixture(&state, id, &source).await;
        let checkout = inspect_ready_worktree(&worktree).unwrap();
        fs::remove_dir_all(&checkout.git_dir).unwrap();

        let parent = checkout.path.parent().unwrap();
        let original = fs::metadata(parent).unwrap().permissions();
        fs::set_permissions(parent, fs::Permissions::from_mode(0o555)).unwrap();
        let request = || {
            Some(Json(TaskDeleteRequest {
                confirm_broken_worktree_deletion: true,
                expected_worktree_id: Some(worktree.worktree_id.clone()),
            }))
        };
        let first = task_delete(State(state.clone()), AxumPath(id.to_string()), request()).await;
        let parent_mode = fs::metadata(parent).unwrap().permissions().mode() & 0o777;
        fs::set_permissions(parent, original).unwrap();
        assert!(first.is_err());
        assert_eq!(parent_mode, 0o555);
        assert!(checkout.path.exists());
        assert!(state.task_store.get(id).unwrap().is_some());
        assert!(state.task_store.worktree_for_task(id).unwrap().is_some());
        assert_eq!(
            state
                .lifecycle
                .preflight_broken_deletion(id.to_string(), worktree.worktree_id.clone())
                .await
                .unwrap()
                .task_id
                .as_deref(),
            Some(id)
        );
        assert_eq!(client.mock_requests().await.len(), 2);

        let deleted = task_delete(State(state.clone()), AxumPath(id.to_string()), request())
            .await
            .unwrap()
            .0;
        assert_eq!(deleted.task_id, id);
        assert!(!checkout.path.exists());
        assert!(state.task_store.get(id).unwrap().is_none());
        assert!(state.task_store.worktree_for_task(id).unwrap().is_none());
        assert!(git_branch_exists(&source, &checkout.branch_name));
        assert_eq!(client.mock_requests().await.len(), 4);
    }

    /// Where the stand-in agent keeps a conversation for a Task in `cwd`.
    fn written_down(root: &Path, thread_id: &str, cwd: &Path) -> PathBuf {
        let slug: String = cwd
            .display()
            .to_string()
            .chars()
            .map(
                |character| match character.is_ascii_alphanumeric() || character == '-' {
                    true => character,
                    false => '-',
                },
            )
            .collect();
        root.join(".caffold-test/projects")
            .join(slug)
            .join(format!("{thread_id}.jsonl"))
    }

    /// A Claude Task, claimed the way one really is, with the conversation the
    /// agent would have written for it.
    async fn manage_claude_task(state: &TaskState, thread_id: &str, cwd: &Path) {
        let written = written_down(cwd, thread_id, cwd);
        fs::create_dir_all(written.parent().expect("a project directory")).unwrap();
        fs::write(&written, "{}\n").unwrap();
        fs::create_dir_all(written.with_extension("").join("subagents")).unwrap();

        state
            .task_store
            .claim(
                task_store::ManagedTask {
                    run_by: task_store::RunBy::Claude {
                        cwd: cwd.display().to_string(),
                        config_dir: None,
                    },
                    display_name: "A Claude Task".to_string(),
                    ..task_store::ManagedTask::new(
                        thread_id,
                        task_store::RunBy::Codex,
                        Some(1_000),
                        None,
                        None,
                    )
                },
                1,
            )
            .unwrap();
    }

    #[tokio::test]
    async fn broken_claude_delete_uses_the_native_transcript_path_and_is_idempotent() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "claude-broken";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_claude_task(&state, id, root.path()).await;
        let worktree = isolate_broken_fixture(&state, id, &source).await;
        let checkout = inspect_ready_worktree(&worktree).unwrap();
        let written = written_down(root.path(), id, &checkout.path);
        fs::create_dir_all(written.parent().unwrap()).unwrap();
        fs::rename(written_down(root.path(), id, root.path()), &written).unwrap();
        fs::remove_dir_all(&checkout.git_dir).unwrap();

        // Simulate a prior successful native delete followed by another failed
        // cleanup: the row is still the authority for retrying this Task.
        state
            .task_runtime
            .claude()
            .driver(worktree.worktree_path.as_str(), None)
            .delete_conversation(id)
            .await
            .unwrap();

        let _ = task_delete(
            State(state.clone()),
            AxumPath(id.to_string()),
            Some(Json(TaskDeleteRequest {
                confirm_broken_worktree_deletion: true,
                expected_worktree_id: Some(worktree.worktree_id),
            })),
        )
        .await
        .unwrap();
        assert!(!written.exists());
        assert!(!checkout.path.exists());
        assert!(state.task_store.get(id).unwrap().is_none());
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn broken_grok_deletion_retains_native_references_for_retry_until_local_commit() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let codex = CodexThreadClient::mock(Vec::new());
        let (state, leader, _memory, _host) =
            task_state_with_grok(RootedFs::new(root.path()).unwrap(), codex.clone()).await;
        let response = router(state.clone()).oneshot(axum::http::Request::builder().method("POST").uri("/api/tasks")
            .header("content-type", "application/json")
            .body(Body::from(json!({"provider": "grok", "titleSource": "Broken Grok Task", "cwd": "source"}).to_string())).unwrap()).await.unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let created: JsonValue = serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), 32768)
                .await
                .unwrap(),
        )
        .unwrap();
        let id = created["detail"]["taskId"].as_str().unwrap();
        let worktree = isolate_broken_fixture(&state, id, &source).await;
        let checkout = inspect_ready_worktree(&worktree).unwrap();
        fs::remove_dir_all(&checkout.git_dir).unwrap();

        let managed = task_store_get(&state, id).await.unwrap().unwrap();
        let driver = task_provider_driver(&state, &managed)
            .await
            .unwrap()
            .unwrap();
        driver.delete_conversation_contents(id).await.unwrap();
        let binding = root
            .path()
            .join(".caffold-test/grok/bindings")
            .join(format!("{id}.json"));
        assert!(
            binding.is_file(),
            "native references survive a later cleanup failure"
        );
        assert_eq!(leader.requests("_x.ai/session/delete").len(), 1);

        let _ = task_delete(
            State(state.clone()),
            AxumPath(id.to_string()),
            Some(Json(TaskDeleteRequest {
                confirm_broken_worktree_deletion: true,
                expected_worktree_id: Some(worktree.worktree_id),
            })),
        )
        .await
        .unwrap();
        assert_eq!(leader.requests("_x.ai/session/delete").len(), 2);
        assert!(!binding.exists());
        assert!(!checkout.path.exists());
        assert!(state.task_store.get(id).unwrap().is_none());
        assert!(codex.mock_requests().await.is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn committed_broken_grok_deletion_notifies_removal_even_if_private_reference_cleanup_fails()
     {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let codex = CodexThreadClient::mock(Vec::new());
        let (state, leader, _memory, _host) =
            task_state_with_grok(RootedFs::new(root.path()).unwrap(), codex.clone()).await;
        let response = router(state.clone()).oneshot(axum::http::Request::builder().method("POST").uri("/api/tasks")
            .header("content-type", "application/json")
            .body(Body::from(json!({"provider": "grok", "titleSource": "Broken Grok Task", "cwd": "source"}).to_string())).unwrap()).await.unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let created: JsonValue = serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), 32768)
                .await
                .unwrap(),
        )
        .unwrap();
        let id = created["detail"]["taskId"].as_str().unwrap();
        let worktree = isolate_broken_fixture(&state, id, &source).await;
        let checkout = inspect_ready_worktree(&worktree).unwrap();
        fs::remove_dir_all(&checkout.git_dir).unwrap();

        let bindings = root.path().join(".caffold-test/grok/bindings");
        let original = fs::metadata(&bindings).unwrap().permissions();
        fs::set_permissions(&bindings, fs::Permissions::from_mode(0o555)).unwrap();
        let (mut removals, _) = state.task_list_events.subscribe();
        let result = task_delete(
            State(state.clone()),
            AxumPath(id.to_string()),
            Some(Json(TaskDeleteRequest {
                confirm_broken_worktree_deletion: true,
                expected_worktree_id: Some(worktree.worktree_id),
            })),
        )
        .await;
        fs::set_permissions(&bindings, original).unwrap();
        assert_eq!(result.unwrap().0.task_id, id);
        let removal = removals.try_recv().unwrap();
        assert_eq!(removal.task_id, id);
        assert_eq!(removal.reason, "deleted");
        assert!(state.task_store.get(id).unwrap().is_none());
        assert!(state.task_store.worktree_for_task(id).unwrap().is_none());
        assert!(!checkout.path.exists());
        assert_eq!(leader.requests("_x.ai/session/delete").len(), 1);
        // Only the driver's private, now-orphaned reference remains. It does
        // not retain a native conversation or resurrect Caffold membership.
        assert!(bindings.join(format!("{id}.json")).is_file());
        assert!(codex.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn broken_confirmation_does_not_fall_through_to_ordinary_archived_deletion() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, "changed-membership", root.path()).await;
        task_store_archive(&state, "changed-membership")
            .await
            .unwrap();

        let result = task_delete(
            State(state.clone()),
            AxumPath("changed-membership".to_string()),
            Some(Json(TaskDeleteRequest {
                confirm_broken_worktree_deletion: true,
                expected_worktree_id: Some("old-id".to_string()),
            })),
        )
        .await;
        assert!(matches!(
            result,
            Err(ApiError::Conflict {
                code: "broken_worktree_confirmation_stale",
                ..
            })
        ));
        assert!(
            state
                .task_store
                .get_archived("changed-membership")
                .unwrap()
                .is_some()
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn managed_worktree_permanent_delete_preserves_the_local_branch() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let thread_id = "thread-delete-managed-worktree";
        let thread = || {
            json!({
                "id": thread_id,
                "preview": "Delete managed worktree task",
                "status": { "type": "idle" },
                "cwd": source.display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 1.0,
                "turns": []
            })
        };
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({ "thread": thread() })),
            MockCodexResponse::ok("thread/archive", json!({})),
            MockCodexResponse::ok("thread/delete", json!({})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, &source).await;
        state
            .lifecycle
            .isolate_current_task(
                source.clone(),
                thread_id.to_string(),
                "Delete managed worktree task".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap();
        let worktree = state
            .task_store
            .worktree_for_task(thread_id)
            .unwrap()
            .unwrap();
        let branch_name = inspect_ready_worktree(&worktree).unwrap().branch_name;

        let _ = task_archive(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("archive succeeds");
        assert!(git_branch_exists(&source, &branch_name));

        let response = task_delete(State(state.clone()), AxumPath(thread_id.to_string()), None)
            .await
            .expect("delete succeeds");

        assert_eq!(response.0.task_id, thread_id);
        assert!(state.task_store.get_archived(thread_id).unwrap().is_none());
        assert!(
            state
                .task_store
                .worktree_for_task(thread_id)
                .unwrap()
                .is_none()
        );
        assert!(git_branch_exists(&source, &branch_name));
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/read", "thread/archive", "thread/delete"]
        );
    }

    #[tokio::test]
    async fn deleting_a_claude_task_asks_no_server_to_forget_it() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "claude-delete";
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_claude_task(&state, thread_id, root.path()).await;
        let _archived = task_archive(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("archived first, as deleting requires");

        let deleted = task_delete(State(state.clone()), AxumPath(thread_id.to_string()), None)
            .await
            .expect("a Claude Task can be deleted")
            .0;

        assert_eq!(deleted.task_id, thread_id);
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_none(),
            "the row is gone"
        );
        let written = written_down(root.path(), thread_id, root.path());
        assert!(!written.exists(), "and so is what the agent wrote");
        assert!(
            !written.with_extension("").exists(),
            "and what was filed beside it"
        );
    }

    #[tokio::test]
    async fn archived_delete_can_be_retried_after_codex_times_out_and_removes_the_rollout() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-unavailable-delete";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::error(
                "thread/delete",
                CodexThreadError::RequestTimeout {
                    method: "thread/delete",
                    request_id: 1,
                    timeout_ms: 30_000,
                },
            ),
            MockCodexResponse::error(
                "thread/read",
                CodexThreadError::ThreadUnavailable(
                    "no rollout found for thread id thread-unavailable-delete".to_string(),
                ),
            ),
            MockCodexResponse::error(
                "thread/delete",
                CodexThreadError::MissingRollout(thread_id.to_string()),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        task_store_archive(&state, thread_id)
            .await
            .unwrap()
            .unwrap();
        state
            .task_sessions
            .restore_managed_composer_settings(thread_id, "default", None)
            .await;
        assert_eq!(state.task_sessions.diagnostics().await.tracked_sessions, 1);

        assert!(matches!(
            task_delete(State(state.clone()), AxumPath(thread_id.to_string()), None).await,
            Err(ApiError::Timeout { .. })
        ));

        let archived =
            list_archived_tasks(State(state.clone()), Query(TasksQuery { cursor: None }))
                .await
                .expect("unavailable conversation remains listable");
        assert_eq!(archived.0.tasks.len(), 1);
        assert_eq!(archived.0.tasks[0].task_id, thread_id);
        assert!(!archived.0.tasks[0].conversation_available);

        state.task_events.publish_local(TaskEventRecord {
            scope: TaskEventScope::History,
            id: "cached-event".to_string(),
            task_id: thread_id.to_string(),
            event_type: "agent_message".to_string(),
            summary: "cached".to_string(),
            payload: None,
            position: TaskEventPosition::at(1),
            observed_ms: Some(1),
            activity_status: None,
            generated_image: None,
        });
        assert_eq!(state.task_events.for_thread(thread_id).len(), 1);

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("DELETE")
                    .uri(format!("/api/tasks/{thread_id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .expect("delete response");

        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .expect("delete body");
        let body: JsonValue = serde_json::from_slice(&body).expect("delete response json");
        assert_eq!(body["taskId"], thread_id);
        assert!(state.task_store.get_archived(thread_id).unwrap().is_none());
        assert!(state.task_events.for_thread(thread_id).is_empty());
        assert_eq!(state.task_sessions.diagnostics().await.tracked_sessions, 0);
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/delete", "thread/read", "thread/delete"]
        );
    }

    #[tokio::test]
    async fn failed_codex_delete_keeps_the_archived_membership_for_retry() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-delete-failure";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(
            "thread/delete",
            CodexThreadError::ProcessUnavailable,
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        task_store_archive(&state, thread_id)
            .await
            .unwrap()
            .unwrap();

        assert!(matches!(
            task_delete(State(state.clone()), AxumPath(thread_id.to_string()), None).await,
            Err(ApiError::Agent(_))
        ));
        assert!(state.task_store.get_archived(thread_id).unwrap().is_some());
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/delete"]
        );
    }

    #[tokio::test]
    async fn archiving_a_task_that_is_already_archived_says_so() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-archived-twice";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        task_store_archive(&state, thread_id)
            .await
            .unwrap()
            .unwrap();

        assert!(matches!(
            task_archive(State(state.clone()), AxumPath(thread_id.to_string())).await,
            Err(ApiError::Conflict {
                code: "task_archived",
                ..
            })
        ));
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn dirty_managed_worktree_blocks_the_task_archive_before_codex_changes_state() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let thread_id = "thread-dirty-managed-worktree";
        let thread = || {
            json!({
                "id": thread_id,
                "preview": "Dirty managed worktree task",
                "status": { "type": "idle" },
                "cwd": source.display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 1.0,
                "turns": []
            })
        };
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({ "thread": thread() }),
        )]);
        let (state, terminals) =
            task_state_with_terminals(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, &source).await;
        state
            .lifecycle
            .isolate_current_task(
                source,
                thread_id.to_string(),
                "Dirty managed worktree task".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap();
        let worktree = state
            .task_store
            .worktree_for_task(thread_id)
            .unwrap()
            .unwrap();
        fs::write(
            Path::new(&worktree.worktree_path).join("uncommitted.txt"),
            "keep me\n",
        )
        .unwrap();
        terminals
            .open_for_test(thread_id, Path::new(&worktree.worktree_path))
            .await;

        let result = task_archive(State(state.clone()), AxumPath(thread_id.to_string())).await;
        let terminal_kept = terminals.is_open(thread_id);
        terminals.close(thread_id);

        assert!(matches!(
            result,
            Err(ApiError::Diagnostic(body)) if body.code == "managed_worktree_dirty"
                && body.allowed_actions == Some(vec!["forceArchive"])
        ));
        assert_eq!(
            state
                .task_store
                .worktree_for_task(thread_id)
                .unwrap()
                .unwrap()
                .state,
            task_store::ManagedWorktreeState::Ready
        );
        assert!(state.task_store.get(thread_id).unwrap().is_some());
        assert!(Path::new(&worktree.worktree_path).is_dir());
        assert!(terminal_kept, "a refused Archive leaves the terminal open");
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            Vec::<String>::new()
        );
    }

    #[tokio::test]
    async fn unavailable_provider_acquisition_still_moves_caffold_membership() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-provider-held-archive";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state.task_runtime.hold_codex_readiness_for_tests().await;

        let archived = task_archive(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("provider acquisition failure does not block Caffold archive")
            .0;

        assert_eq!(archived.task_id, thread_id);
        assert!(!archived.conversation_available);
        assert!(task_store_get(&state, thread_id).await.unwrap().is_none());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_some()
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn active_tasks_cannot_be_archived() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-active-archive";
        let mut thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        thread["status"] = json!({ "type": "active", "activeFlags": [] });
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({ "thread": thread }),
        )]);
        let (state, terminals) =
            task_state_with_terminals(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .transaction(|t| t.set_task_subscription("pm", thread_id, true))
            .unwrap();
        terminals.open_for_test(thread_id, root.path()).await;

        let result = task_archive(State(state.clone()), AxumPath(thread_id.to_string())).await;
        let terminal_kept = terminals.is_open(thread_id);
        terminals.close(thread_id);

        assert!(matches!(
            result,
            Err(ApiError::BadRequest {
                code: "task_active",
                ..
            })
        ));
        assert!(
            state
                .task_store
                .read(|t| t.subscribed_bots(thread_id))
                .unwrap()
                .contains("pm")
        );
        assert!(terminal_kept, "a refused Archive leaves the terminal open");
        assert!(task_store_get(&state, thread_id).await.unwrap().is_some());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/read"]
        );
    }

    #[tokio::test]
    async fn provider_read_and_archive_failures_return_the_cached_archived_task() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-provider-unavailable-archive";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::error(
                "thread/read",
                CodexThreadError::ThreadUnavailable(format!(
                    "no rollout found for thread id {thread_id}"
                )),
            ),
            MockCodexResponse::error("thread/archive", CodexThreadError::ProcessUnavailable),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .update_display_name(thread_id, "Cached task name")
            .unwrap();

        let archived = task_archive(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("provider failures do not block Caffold archive")
            .0;

        assert_eq!(archived.task_id, thread_id);
        assert_eq!(archived.title, "Cached task name");
        assert!(!archived.conversation_available);
        assert!(task_store_get(&state, thread_id).await.unwrap().is_none());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_some()
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/read", "thread/archive"]
        );
    }

    #[tokio::test]
    async fn provider_archive_failure_still_moves_caffold_membership() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-archive-failure";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({ "thread": thread })),
            MockCodexResponse::error("thread/archive", CodexThreadError::ProcessUnavailable),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let cached_title = task_store_get(&state, thread_id)
            .await
            .unwrap()
            .unwrap()
            .display_name;

        let archived = task_archive(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("provider archive failure does not block Caffold archive")
            .0;

        assert_eq!(archived.task_id, thread_id);
        assert_eq!(archived.title, cached_title);
        assert!(archived.conversation_available);
        assert!(task_store_get(&state, thread_id).await.unwrap().is_none());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_some()
        );
    }

    #[tokio::test]
    async fn failed_provider_archive_still_archives_a_clean_managed_worktree() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let thread_id = "thread-failed-archive";
        let thread = || {
            json!({
                "id": thread_id,
                "preview": "Archive rollback",
                "status": { "type": "idle" },
                "cwd": source.display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 1.0,
                "turns": []
            })
        };
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({ "thread": thread() })),
            MockCodexResponse::error("thread/archive", CodexThreadError::ProcessUnavailable),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, &source).await;
        state
            .lifecycle
            .isolate_current_task(
                source,
                thread_id.to_string(),
                "Archive rollback".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap();
        let worktree = state
            .task_store
            .worktree_for_task(thread_id)
            .unwrap()
            .unwrap();

        let archived = task_archive(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("provider archive failure does not block Caffold archive")
            .0;

        assert_eq!(archived.task_id, thread_id);
        assert!(state.task_store.get(thread_id).unwrap().is_none());
        assert!(state.task_store.get_archived(thread_id).unwrap().is_some());
        assert_eq!(
            state
                .task_store
                .worktree_for_task(thread_id)
                .unwrap()
                .unwrap()
                .state,
            task_store::ManagedWorktreeState::Archived
        );
        assert!(!Path::new(&worktree.worktree_path).exists());
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/read", "thread/archive"]
        );
    }

    #[tokio::test]
    async fn antigravity_closure_failure_keeps_active_membership() {
        let root = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4().to_string();
        let client = CodexThreadClient::mock(vec![]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        state
            .task_store
            .claim(
                ManagedTask::new(
                    &id,
                    RunBy::Antigravity {
                        cwd: root.path().display().to_string(),
                    },
                    Some(1_000),
                    None,
                    None,
                ),
                1,
            )
            .unwrap();

        let error = task_archive(State(state.clone()), AxumPath(id.clone()))
            .await
            .unwrap_err();

        assert!(matches!(error, ApiError::Agent(_)), "{error}");
        assert!(state.task_store.get(&id).unwrap().is_some());
        assert!(state.task_store.get_archived(&id).unwrap().is_none());
    }

    #[tokio::test]
    async fn edits_during_provider_archive_survive_and_roll_back_the_provider() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "editing";
        let thread = task_thread_list(id, &source)["data"][0].clone();
        let (archive, release) = MockCodexResponse::gated_ok("thread/archive", json!({}));
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({"thread":thread})),
            archive,
            MockCodexResponse::ok("thread/unarchive", json!({"thread":thread})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, &source).await;
        state
            .lifecycle
            .isolate_current_task(source, id.into(), "Editing".into(), None, None, false)
            .await
            .unwrap();
        let worktree = state.task_store.worktree_for_task(id).unwrap().unwrap();
        let edit = Path::new(&worktree.worktree_path).join("draft");

        let pending = tokio::spawn(task_archive(State(state.clone()), AxumPath(id.into())));
        wait_for_mock_method(&client, "thread/archive").await;
        fs::write(&edit, "keep").unwrap();
        release.send(()).unwrap();
        let error = pending.await.unwrap().unwrap_err();

        assert_eq!(error.into_error_body().code, "managed_worktree_dirty");
        assert_eq!(fs::read_to_string(edit).unwrap(), "keep");
        assert!(state.task_store.get(id).unwrap().is_some());
        let requests = client.mock_requests().await;
        assert_eq!(requests[2].0, "thread/unarchive");
        assert_eq!(requests[2].1["threadId"], id);
    }

    #[tokio::test]
    async fn managed_worktree_archive_and_restore_follow_the_task_route_lifecycle() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let thread_id = "thread-managed-worktree";
        let thread = || {
            json!({
                "id": thread_id,
                "preview": "Managed worktree task",
                "status": { "type": "idle" },
                "cwd": source.display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 1.0,
                "turns": []
            })
        };
        let responses = vec![
            MockCodexResponse::ok("thread/read", json!({ "thread": thread() })),
            MockCodexResponse::ok("thread/archive", json!({})),
            MockCodexResponse::ok("thread/unarchive", json!({ "thread": thread() })),
        ];
        let client = CodexThreadClient::mock(responses);
        let (state, terminals) =
            task_state_with_terminals(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, &source).await;
        terminals.open_for_test(thread_id, &source).await;

        state
            .lifecycle
            .isolate_current_task(
                source,
                thread_id.to_string(),
                "Managed worktree task".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap();
        let worktree = state
            .task_store
            .worktree_for_task(thread_id)
            .unwrap()
            .unwrap();
        assert!(Path::new(&worktree.worktree_path).is_dir());
        assert!(
            !terminals.is_open(thread_id),
            "the terminal started before the move closes with it"
        );
        terminals
            .open_for_test(thread_id, Path::new(&worktree.worktree_path))
            .await;

        let _ = task_archive(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .unwrap();
        assert!(!terminals.is_open(thread_id));
        assert!(!Path::new(&worktree.worktree_path).exists());
        assert_eq!(
            state
                .task_store
                .worktree_for_task(thread_id)
                .unwrap()
                .unwrap()
                .state,
            task_store::ManagedWorktreeState::Archived
        );

        let restored = task_restore(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .unwrap()
            .0;
        assert!(
            restored.task.worktree,
            "the Active list shows the restored Task back in its managed worktree"
        );
        assert!(Path::new(&worktree.worktree_path).is_dir());
        assert_eq!(
            state
                .task_store
                .worktree_for_task(thread_id)
                .unwrap()
                .unwrap()
                .state,
            task_store::ManagedWorktreeState::Ready
        );
        assert!(state.task_store.get(thread_id).unwrap().is_some());
        assert!(state.task_store.get_archived(thread_id).unwrap().is_none());
    }

    #[tokio::test]
    async fn interrupted_restore_reuses_the_checkout_and_serializes_bot_and_browser_retries() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "retry";
        let (active, release) =
            MockCodexResponse::gated_ok("thread/list", task_thread_list(id, &source));
        let client = CodexThreadClient::mock(vec![
            active,
            MockCodexResponse::ok("thread/list", json!({"data":[]})),
            MockCodexResponse::ok(
                "thread/read",
                json!({"thread":task_thread_list(id, &source)["data"][0]}),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let bot = ManagedTask::new("session", RunBy::Codex, None, None, None);
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_task(&bot)?;
                tables.insert_bot("bot", "session")
            })
            .unwrap();
        manage_test_thread(&state, id, &source).await;
        let record = isolate_broken_fixture(&state, id, &source).await;
        state.lifecycle.archive_worktree(id.into()).await.unwrap();
        state.task_store.archive(id, 2).unwrap().unwrap();
        state.lifecycle.restore_worktree(id.into()).await.unwrap();
        let checkout = inspect_ready_worktree(&record).unwrap();
        let pending = checkout.path.join("pending");
        fs::write(&pending, "keep").unwrap();

        let runtime = state.task_runtime.clone();
        let bot = tokio::spawn(async move {
            runtime
                .execute_mcp_tool("session", "restore_task", json!({"taskId":id}))
                .await
        });
        wait_for_mock_method(&client, "thread/list").await;
        {
            let reservation = state.task_sessions.reserve_mutation(id);
            tokio::pin!(reservation);
            assert!(futures_util::poll!(&mut reservation).is_pending());
        }

        let browser = task_restore(State(state.clone()), AxumPath(id.into()));
        let (browser, result) = tokio::join!(browser, async {
            release.send(()).unwrap();
            bot.await.unwrap().unwrap()
        });
        assert_eq!(
            serde_json::from_str::<JsonValue>(&result).unwrap(),
            json!({"taskId":id,"archived":false})
        );
        assert!(matches!(
            browser,
            Err(ApiError::BadRequest {
                code: "task_not_archived",
                ..
            })
        ));
        assert!(state.task_store.get(id).unwrap().is_some());
        assert!(state.task_store.get_archived(id).unwrap().is_none());
        assert_eq!(fs::read_to_string(&pending).unwrap(), "keep");
        assert_eq!(inspect_ready_worktree(&record).unwrap(), checkout);
        let calls = client.mock_requests().await;
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[0].1["archived"], false);
        assert_eq!(calls[1].1["archived"], true);
        assert_eq!(calls[2].0, "thread/read");
    }

    #[tokio::test]
    async fn interrupted_restore_unarchives_only_the_expected_provider_thread() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "retry-archived";
        let archived = task_thread_list(id, &source);
        let other = task_thread_list("other", &source);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/list", other.clone()),
            MockCodexResponse::ok("thread/list", archived.clone()),
            MockCodexResponse::ok("thread/unarchive", json!({"thread":other["data"][0]})),
            MockCodexResponse::ok("thread/list", other),
            MockCodexResponse::ok("thread/list", archived.clone()),
            MockCodexResponse::ok("thread/unarchive", json!({"thread":archived["data"][0]})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, &source).await;
        let record = isolate_broken_fixture(&state, id, &source).await;
        state.task_store.archive(id, 2).unwrap().unwrap();
        manage_test_thread(&state, "other", &source).await;
        state.task_store.archive("other", 2).unwrap().unwrap();
        let checkout = inspect_ready_worktree(&record).unwrap();

        let result = task_restore(State(state.clone()), AxumPath(id.into())).await;
        assert!(result.is_err());
        assert!(state.task_store.get_archived("other").unwrap().is_some());
        assert!(state.task_store.get_archived(id).unwrap().is_some());
        assert_eq!(inspect_ready_worktree(&record).unwrap(), checkout);

        let response = router(state.clone())
            .oneshot(
                Request::post(format!("/api/tasks/{id}/restore"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let restored: JsonValue = serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(restored["task"]["taskId"], id);
        assert_eq!(restored["task"]["worktree"], true);
        assert!(state.task_store.get_archived("other").unwrap().is_some());
        assert_eq!(inspect_ready_worktree(&record).unwrap(), checkout);
        let calls = client.mock_requests().await;
        assert_eq!(calls[5].1["threadId"], id);
    }

    #[tokio::test]
    async fn interrupted_restore_keeps_the_checkout_until_the_transcript_is_available() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "retry-transcript";
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_claude_task(&state, id, root.path()).await;
        let record = isolate_broken_fixture(&state, id, &source).await;
        state.task_store.archive(id, 2).unwrap().unwrap();
        let checkout = inspect_ready_worktree(&record).unwrap();
        let transcript = written_down(root.path(), id, root.path());
        fs::remove_file(&transcript).unwrap();

        let refused = task_restore(State(state.clone()), AxumPath(id.into())).await;
        assert!(matches!(refused, Err(ApiError::Agent(_))));
        assert!(state.task_store.get_archived(id).unwrap().is_some());
        assert_eq!(inspect_ready_worktree(&record).unwrap(), checkout);

        fs::write(transcript, "{}\n").unwrap();
        let restored = task_restore(State(state.clone()), AxumPath(id.into()))
            .await
            .unwrap()
            .0;
        assert_eq!(restored.task.task_id, id);
        assert!(restored.task.worktree);
        assert_eq!(inspect_ready_worktree(&record).unwrap(), checkout);
    }

    #[tokio::test]
    async fn interrupted_restore_rechecks_the_git_backlink_after_provider_io() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "retry-replaced";
        let (active, release) =
            MockCodexResponse::gated_ok("thread/list", task_thread_list(id, &source));
        let client = CodexThreadClient::mock(vec![
            active,
            MockCodexResponse::ok("thread/list", json!({"data":[]})),
            MockCodexResponse::ok(
                "thread/read",
                json!({"thread":task_thread_list(id, &source)["data"][0]}),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, &source).await;
        let record = isolate_broken_fixture(&state, id, &source).await;
        state.task_store.archive(id, 2).unwrap().unwrap();
        let checkout = inspect_ready_worktree(&record).unwrap();
        let pending = checkout.path.join("draft");
        fs::write(&pending, "keep").unwrap();

        let restore = tokio::spawn(task_restore(State(state.clone()), AxumPath(id.into())));
        wait_for_mock_method(&client, "thread/list").await;
        fs::write(
            checkout.git_dir.join("gitdir"),
            source.join(".git").to_str().unwrap(),
        )
        .unwrap();
        release.send(()).unwrap();
        assert!(restore.await.unwrap().is_err());
        assert!(state.task_store.get_archived(id).unwrap().is_some());

        let retry = task_restore(State(state.clone()), AxumPath(id.into())).await;
        assert!(retry.is_err());
        assert_eq!(client.mock_requests().await.len(), 3);
        assert_eq!(fs::read_to_string(pending).unwrap(), "keep");
        assert!(git_branch_exists(&source, &checkout.branch_name));
    }

    #[tokio::test]
    async fn interrupted_restore_refuses_a_lost_worktree_binding_during_provider_io() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "retry-owner";
        let active = task_thread_list(id, &source);
        let (read, release) =
            MockCodexResponse::gated_ok("thread/read", json!({"thread":active["data"][0]}));
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/list", active),
            MockCodexResponse::ok("thread/list", json!({"data":[]})),
            read,
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, &source).await;
        let record = isolate_broken_fixture(&state, id, &source).await;
        state.task_store.archive(id, 2).unwrap().unwrap();
        let checkout = inspect_ready_worktree(&record).unwrap();

        let restore = tokio::spawn(task_restore(State(state.clone()), AxumPath(id.into())));
        wait_for_mock_method(&client, "thread/read").await;
        state
            .task_store
            .delete_worktree(&record.worktree_id)
            .unwrap();
        release.send(()).unwrap();

        let error = restore.await.unwrap().unwrap_err();
        assert_eq!(
            error.into_error_body().code,
            "managed_worktree_ownership_changed"
        );
        assert!(state.task_store.get_archived(id).unwrap().is_some());
        assert_eq!(inspect_ready_worktree(&record).unwrap(), checkout);
        assert_eq!(client.mock_requests().await.len(), 3);
    }

    #[tokio::test]
    async fn interrupted_archive_is_reported_in_detail_and_finishes_through_normal_archive() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "interrupted-archive";
        let (state, runner) = task_state_with_agents(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        manage_claude_task(&state, id, root.path()).await;
        let worktree = isolate_broken_fixture(&state, id, &source).await;
        let path = Path::new(&worktree.worktree_path);
        let native = written_down(root.path(), id, path);
        fs::create_dir_all(native.parent().unwrap()).unwrap();
        fs::rename(written_down(root.path(), id, root.path()), &native).unwrap();

        // The checkout removal committed before the Task's membership changed.
        let ArchiveOutcome::Archived(removed) = state
            .lifecycle
            .archive_worktree(id.to_string())
            .await
            .unwrap()
        else {
            panic!("the fixture must remove its checkout");
        };
        assert!(!path.exists());
        assert!(state.task_store.get(id).unwrap().is_some());

        let app = router(state.clone());
        let response = app
            .clone()
            .oneshot(
                Request::get(format!("/api/tasks/{id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let body: JsonValue = serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), 8192)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(body["error"]["code"], "managed_worktree_archive_incomplete");
        assert_eq!(body["error"]["allowedActions"], json!(["archiveTask"]));

        let mut live = TaskLiveSource::new(&state).task_detail(id).await.unwrap();
        let initial = serde_json::to_value(live.next().await.unwrap().unwrap()).unwrap();
        assert_eq!(initial["type"], "task-sync");
        assert_eq!(initial["payload"]["reason"], "stream-bootstrap");
        assert_eq!(initial["payload"]["error"], body["error"]);
        let bootstrap = tokio::time::timeout(Duration::from_secs(2), live.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let bootstrap = serde_json::to_value(bootstrap).unwrap();
        assert_eq!(bootstrap["payload"]["error"], body["error"]);
        assert!(runner.spawned(id).await.is_none());
        drop(live);

        let retry = state
            .lifecycle
            .archive_worktree(id.to_string())
            .await
            .unwrap();
        assert_eq!(retry, ArchiveOutcome::AlreadyArchived);
        state.lifecycle.rollback_archived_worktree(id, &retry).await;
        assert!(!path.exists());

        let response = app
            .clone()
            .oneshot(
                Request::post(format!("/api/tasks/{id}/archive"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body: JsonValue = serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), 8192)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(body["taskId"], id);
        assert_eq!(body["conversationAvailable"], true);
        assert!(state.task_store.get(id).unwrap().is_none());
        assert!(state.task_store.get_archived(id).unwrap().is_some());

        let response = app
            .oneshot(
                Request::get(format!("/api/tasks/{id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let body: JsonValue = serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), 8192)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(body["error"]["code"], "task_archived");
        assert_eq!(
            state.task_store.worktree_for_task(id).unwrap().unwrap(),
            removed
        );
        assert!(!path.exists());
        let anchor = removed.checkout_anchor.unwrap();
        assert!(git_branch_exists(&source, &anchor.branch_name));
        assert_eq!(fs::read_to_string(native).unwrap(), "{}\n");
        assert!(runner.spawned(id).await.is_none());
    }

    #[tokio::test]
    async fn interrupted_archive_cannot_finish_when_its_path_is_occupied() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "interrupted-archive-occupied";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, &source).await;
        let worktree = isolate_broken_fixture(&state, id, &source).await;
        state
            .lifecycle
            .archive_worktree(id.to_string())
            .await
            .unwrap();

        let app = router(state.clone());
        let response = app
            .clone()
            .oneshot(
                Request::get(format!("/api/tasks/{id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let body: JsonValue = serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), 8192)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(body["error"]["allowedActions"], json!(["archiveTask"]));

        // The path can become occupied after the view has offered Archive.
        let path = Path::new(&worktree.worktree_path);
        fs::create_dir(path).unwrap();
        let sentinel = path.join("keep.txt");
        fs::write(&sentinel, "keep").unwrap();

        let response = app
            .clone()
            .oneshot(
                Request::get(format!("/api/tasks/{id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let body: JsonValue = serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), 8192)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(body["error"]["code"], "managed_worktree_archive_incomplete");
        assert_eq!(
            body["error"]["message"],
            "The archived worktree path is occupied."
        );
        assert_eq!(body["error"]["allowedActions"], json!([]));

        let response = app
            .oneshot(
                Request::post(format!("/api/tasks/{id}/archive"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let body: JsonValue = serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), 8192)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(body["error"]["code"], "managed_worktree_ownership_changed");
        assert!(body["error"]["allowedActions"].is_null());
        assert_eq!(fs::read_to_string(sentinel).unwrap(), "keep");
        assert!(state.task_store.get(id).unwrap().is_some());
        assert!(state.task_store.get_archived(id).unwrap().is_none());
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn a_claude_task_is_archived_and_restored_without_asking_codex_about_it() {
        // Codex has never heard of a Claude conversation, so a mock with no
        // answers in it is the assertion: any question put to Codex fails the
        // test rather than being quietly answered.
        let root = tempfile::tempdir().unwrap();
        let thread_id = "claude-archive";
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_claude_task(&state, thread_id, root.path()).await;

        let archived = task_archive(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("a Claude Task can be archived")
            .0;

        assert_eq!(archived.task_id, thread_id);
        assert_eq!(archived.title, "A Claude Task");
        assert!(task_store_get(&state, thread_id).await.unwrap().is_none());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_some(),
            "the row is kept, which is what archiving a Claude Task is"
        );

        let listed = list_archived_tasks(State(state.clone()), Query(TasksQuery { cursor: None }))
            .await
            .expect("the archived list does not ask Codex either")
            .0;
        assert_eq!(listed.tasks.len(), 1);
        assert_eq!(listed.tasks[0].task_id, thread_id);

        let restored = task_restore(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("a Claude Task can be restored")
            .0;

        assert_eq!(restored.task.task_id, thread_id);
        assert!(
            task_store_get(&state, thread_id).await.unwrap().is_some(),
            "and the row comes back to the active list"
        );
    }

    #[tokio::test]
    async fn a_section_stays_listed_until_its_last_task_is_deleted() {
        let root = tempfile::tempdir().unwrap();
        let id = "claude-last-task";
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        manage_claude_task(&state, id, root.path()).await;
        seed_section(&state, "section-root", "");
        state
            .task_store
            .transaction(|tables| tables.place_managed_task_at_top(id, "section-root"))
            .unwrap();
        let listed = async || {
            let list = list_managed_tasks(State(state.clone()), Query(TasksQuery { cursor: None }))
                .await
                .expect("the active list is read")
                .0;
            list.sections
                .into_iter()
                .map(|section| (section.id, section.tasks.len()))
                .collect::<Vec<_>>()
        };
        let path = || AxumPath(id.to_string());

        let _ = task_archive(State(state.clone()), path()).await.unwrap();
        assert_eq!(listed().await, [("section-root".to_string(), 0)]);

        let _ = task_restore(State(state.clone()), path()).await.unwrap();
        assert_eq!(listed().await, [("section-root".to_string(), 1)]);
        assert_eq!(state.task_list_events.refresh_count(), 1);

        let _ = task_archive(State(state.clone()), path()).await.unwrap();
        let _ = task_delete(State(state.clone()), path(), None)
            .await
            .unwrap();
        assert!(listed().await.is_empty());
        assert_eq!(
            state.task_list_events.refresh_count(),
            2,
            "every open list learns that the Section is gone"
        );
    }

    #[tokio::test]
    async fn archive_and_restore_keep_caffold_membership_in_separate_lists() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-archive-round-trip";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let responses = vec![
            MockCodexResponse::ok("thread/read", json!({ "thread": thread.clone() })),
            MockCodexResponse::ok("thread/archive", json!({})),
            MockCodexResponse::ok("thread/read", json!({ "thread": thread.clone() })),
            MockCodexResponse::ok("thread/unarchive", json!({ "thread": thread.clone() })),
        ];
        let client = CodexThreadClient::mock(responses);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        claim_cached_active(&state, "other-thread", "Other Task", 2, "section-root", "");

        let archived = task_archive(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("archive succeeds")
            .0;
        assert_eq!(archived.task_id, thread_id);
        assert!(task_store_get(&state, thread_id).await.unwrap().is_none());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_some()
        );

        let archived_page =
            list_archived_tasks(State(state.clone()), Query(TasksQuery { cursor: None }))
                .await
                .expect("archived list succeeds");
        assert_eq!(archived_page.0.tasks[0].task_id, thread_id);

        let restored = task_restore(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("restore succeeds")
            .0;
        assert_eq!(restored.task.task_id, thread_id);
        assert_eq!(restored.active_top_placement.section.id, "section-root");
        assert_eq!(
            restored.active_top_placement.before_task_id.as_deref(),
            Some("other-thread")
        );
        assert!(task_store_get(&state, thread_id).await.unwrap().is_some());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_none()
        );

        let active_page = list_managed_tasks(State(state), Query(TasksQuery { cursor: None }))
            .await
            .expect("active list succeeds");
        assert_eq!(projected_active_tasks(&active_page.0)[0].task_id, thread_id);
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            [
                "thread/read",
                "thread/archive",
                "thread/read",
                "thread/unarchive",
            ]
        );
    }

    #[tokio::test]
    async fn force_archive_http_discards_only_the_confirmed_checkout_and_keeps_the_task() {
        for missing_repository in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let source = root.path().join("source");
            initialize_git_repository(&source);
            let id = "force-archive-http";
            let client = CodexThreadClient::mock(vec![
                MockCodexResponse::ok(
                    "thread/read",
                    json!({"thread": broken_thread(id, &source, "idle")}),
                ),
                MockCodexResponse::ok("thread/archive", json!({})),
            ]);
            let state =
                task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone())
                    .await;
            manage_test_thread(&state, id, &source).await;
            let worktree = isolate_broken_fixture(&state, id, &source).await;
            fs::write(
                Path::new(&worktree.worktree_path).join("untracked.txt"),
                "discard",
            )
            .unwrap();
            if missing_repository {
                fs::rename(&source, root.path().join("moved")).unwrap();
            }

            let refused = router(state.clone())
                .oneshot(
                    axum::http::Request::post(format!("/api/tasks/{id}/archive"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(refused.status(), axum::http::StatusCode::CONFLICT);
            let body: JsonValue = serde_json::from_slice(
                &axum::body::to_bytes(refused.into_body(), 8192)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert!(
                body["error"]["allowedActions"]
                    .as_array()
                    .unwrap()
                    .contains(&json!("forceArchive"))
            );
            assert_eq!(body["error"]["worktreeId"], worktree.worktree_id);
            assert!(client.mock_requests().await.is_empty());

            let stale = router(state.clone())
                .oneshot(
                    axum::http::Request::post(format!("/api/tasks/{id}/archive/force"))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"expectedWorktreeId": "not-the-worktree"}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert!(!stale.status().is_success());
            assert!(Path::new(&worktree.worktree_path).exists());
            assert!(client.mock_requests().await.is_empty());

            let response = router(state.clone())
                .oneshot(
                    axum::http::Request::post(format!("/api/tasks/{id}/archive/force"))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"expectedWorktreeId": worktree.worktree_id}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), axum::http::StatusCode::OK);
            let body: JsonValue = serde_json::from_slice(
                &axum::body::to_bytes(response.into_body(), 8192)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(body["taskId"], id);
            assert_eq!(body["conversationAvailable"], false);
            assert_eq!(body.as_object().unwrap().len(), 12);
            for key in [
                "threadStatus",
                "backgroundWork",
                "activeTurn",
                "latestTurnStatus",
                "id",
                "preview",
                "lastEventSummary",
                "unseen",
            ] {
                assert!(
                    !body.as_object().unwrap().contains_key(key),
                    "force Archive leaked {key}"
                );
            }
            assert!(!Path::new(&worktree.worktree_path).exists());
            assert!(state.task_store.get(id).unwrap().is_none());
            let archived = state.task_store.get_archived(id).unwrap().unwrap();
            assert_eq!(archived.task_id, id);
            assert_eq!(
                state
                    .task_store
                    .worktree_for_task(id)
                    .unwrap()
                    .unwrap()
                    .state,
                ManagedWorktreeState::Archived
            );
            assert_eq!(
                client
                    .mock_requests()
                    .await
                    .iter()
                    .map(|(method, _)| method.as_str())
                    .collect::<Vec<_>>(),
                ["thread/read", "thread/archive"]
            );
            if missing_repository {
                assert!(root.path().join("moved/.git").is_dir());
            } else {
                assert!(source.join(".git").is_dir());
            }
        }
    }

    #[tokio::test]
    async fn force_archive_refuses_a_running_task_and_an_unmanaged_directory() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "force-archive-busy";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({"thread": broken_thread(id, &source, "active")}),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, &source).await;
        let worktree = isolate_broken_fixture(&state, id, &source).await;

        let result = task_force_archive(
            State(state.clone()),
            AxumPath(id.to_string()),
            Json(TaskForceArchiveRequest {
                expected_worktree_id: worktree.worktree_id,
            }),
        )
        .await;
        assert!(matches!(
            result,
            Err(ApiError::BadRequest {
                code: "task_active",
                ..
            })
        ));
        assert!(Path::new(&worktree.worktree_path).exists());
        assert!(state.task_store.get(id).unwrap().is_some());

        manage_test_thread(&state, "direct", &source).await;
        let result = task_force_archive(
            State(state.clone()),
            AxumPath("direct".into()),
            Json(TaskForceArchiveRequest {
                expected_worktree_id: "anything".into(),
            }),
        )
        .await;
        assert!(result.is_err());
        assert!(source.join(".git").is_dir());
        assert_eq!(client.mock_requests().await.len(), 1);
    }

    #[tokio::test]
    async fn restore_says_where_a_task_outside_the_archived_membership_is() {
        let root = tempfile::tempdir().unwrap();
        let active_id = "thread-active-restore";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, active_id, root.path()).await;

        assert!(matches!(
            task_restore(State(state.clone()), AxumPath(active_id.to_string())).await,
            Err(ApiError::BadRequest {
                code: "task_not_archived",
                ..
            })
        ));
        assert!(matches!(
            task_restore(
                State(state.clone()),
                AxumPath("thread-unknown-restore".to_string())
            )
            .await,
            Err(ApiError::NotFound {
                code: "task_not_found",
                ..
            })
        ));
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn a_claude_task_whose_conversation_is_gone_cannot_be_restored() {
        // Codex refuses to take back out a thread it no longer has. A Task
        // restored onto a conversation that is gone could never be opened.
        let root = tempfile::tempdir().unwrap();
        let thread_id = "claude-vanished";
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_claude_task(&state, thread_id, root.path()).await;
        let _archived = task_archive(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("archived first");
        fs::remove_file(written_down(root.path(), thread_id, root.path())).unwrap();

        let refused = task_restore(State(state.clone()), AxumPath(thread_id.to_string())).await;

        assert!(matches!(refused, Err(ApiError::Agent(_))), "{refused:?}");
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_some(),
            "and the Task stays archived rather than coming back broken"
        );
    }

    #[tokio::test]
    async fn restore_failure_keeps_the_task_in_the_archived_membership() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-restore-failure";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(
            "thread/unarchive",
            CodexThreadError::ProcessUnavailable,
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        task_store_archive(&state, thread_id)
            .await
            .unwrap()
            .unwrap();

        let result = task_restore(State(state.clone()), AxumPath(thread_id.to_string())).await;

        assert!(matches!(result, Err(ApiError::Agent(_))));
        assert!(task_store_get(&state, thread_id).await.unwrap().is_none());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_some()
        );
    }

    #[tokio::test]
    async fn failed_codex_restore_removes_the_recreated_worktree_and_keeps_the_task_archived() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let thread_id = "thread-failed-restore";
        let thread = || {
            json!({
                "id": thread_id,
                "preview": "Restore rollback",
                "status": { "type": "idle" },
                "cwd": source.display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 1.0,
                "turns": []
            })
        };
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({ "thread": thread() })),
            MockCodexResponse::ok("thread/archive", json!({})),
            MockCodexResponse::error("thread/unarchive", CodexThreadError::ProcessUnavailable),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, &source).await;
        state
            .lifecycle
            .isolate_current_task(
                source,
                thread_id.to_string(),
                "Restore rollback".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap();
        let worktree = state
            .task_store
            .worktree_for_task(thread_id)
            .unwrap()
            .unwrap();
        let _ = task_archive(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .unwrap();

        assert!(matches!(
            task_restore(State(state.clone()), AxumPath(thread_id.to_string())).await,
            Err(ApiError::Agent(_))
        ));
        assert!(state.task_store.get(thread_id).unwrap().is_none());
        assert!(state.task_store.get_archived(thread_id).unwrap().is_some());
        assert_eq!(
            state
                .task_store
                .worktree_for_task(thread_id)
                .unwrap()
                .unwrap()
                .state,
            task_store::ManagedWorktreeState::Archived
        );
        assert!(!Path::new(&worktree.worktree_path).exists());
    }

    #[tokio::test]
    async fn local_ledger_failure_rolls_a_restore_back_to_archived_membership() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-section-restore-failure";
        let mut thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        thread["cwd"] = json!(root.path().join("missing").display().to_string());
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/unarchive", json!({ "thread": thread })),
            MockCodexResponse::ok("thread/archive", json!({})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        task_store_archive(&state, thread_id)
            .await
            .unwrap()
            .expect("archived managed Thread");

        let result = task_restore(State(state.clone()), AxumPath(thread_id.to_string())).await;

        assert!(matches!(result, Err(ApiError::Internal(_))));
        assert!(task_store_get(&state, thread_id).await.unwrap().is_none());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_some()
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/unarchive", "thread/archive"]
        );
    }

    #[tokio::test]
    async fn reorder_mutates_only_the_local_section_order_and_notifies_after_commit() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_runtime
            .set_test_readiness(CodexReadiness::blocking(
                CodexReadinessState::Error,
                CodexReadinessReason::AppServerUnavailable,
                "Codex is unavailable for this test.",
                None,
            ))
            .await;
        for id in ["thread-c", "thread-b", "thread-a"] {
            claim_cached_active(&state, id, id, 1, "section-one", "/workspace/one");
        }

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/tasks/thread-c/reorder")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"beforeTaskId":"thread-a"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        let body: JsonValue = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["taskId"], "thread-c");
        assert_eq!(body["beforeTaskId"], "thread-a");
        assert_eq!(body["changed"], true);
        assert_eq!(state.task_list_events.refresh_count(), 1);
        let (_, mut threads) = cached_projection_rows(&state);
        threads.sort_by_key(|thread| thread.position_in_section());
        assert_eq!(
            threads
                .iter()
                .map(|thread| thread.task_id.as_str())
                .collect::<Vec<_>>(),
            ["thread-c", "thread-a", "thread-b"]
        );
        assert!(client.mock_requests().await.is_empty());

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/tasks/thread-c/reorder")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"beforeTaskId":"thread-a"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        assert_eq!(state.task_list_events.refresh_count(), 1);
    }

    #[tokio::test]
    async fn reorder_rejects_stale_cross_section_and_empty_anchors_without_writes() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        claim_cached_active(
            &state,
            "thread-one",
            "Thread one",
            1,
            "section-one",
            "/workspace/one",
        );
        claim_cached_active(
            &state,
            "thread-two",
            "Thread two",
            1,
            "section-two",
            "/workspace/two",
        );

        for (body, expected_status, expected_code) in [
            (
                r#"{"beforeTaskId":"missing"}"#,
                axum::http::StatusCode::CONFLICT,
                "task_reorder_conflict",
            ),
            (
                r#"{"beforeTaskId":"thread-two"}"#,
                axum::http::StatusCode::CONFLICT,
                "task_reorder_conflict",
            ),
            (
                r#"{"beforeTaskId":""}"#,
                axum::http::StatusCode::BAD_REQUEST,
                "task_reorder_anchor_invalid",
            ),
        ] {
            let response = router(state.clone())
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/api/tasks/thread-one/reorder")
                        .header(axum::http::header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), expected_status);
            let body = axum::body::to_bytes(response.into_body(), 4096)
                .await
                .unwrap();
            let body: JsonValue = serde_json::from_slice(&body).unwrap();
            assert_eq!(body["error"]["code"], expected_code);
        }
        assert_eq!(state.task_list_events.refresh_count(), 0);
        let (_, threads) = cached_projection_rows(&state);
        assert_eq!(
            threads
                .iter()
                .find(|thread| thread.task_id == "thread-one")
                .unwrap()
                .position_in_section(),
            Some(0)
        );
    }

    async fn post_pin_request(state: &TaskState, uri: &str) -> (axum::http::StatusCode, JsonValue) {
        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri(uri)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        (status, serde_json::from_slice(&body).unwrap())
    }

    #[tokio::test]
    async fn pin_and_unpin_move_a_task_and_refresh_the_list_only_when_it_moved() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        for id in ["thread-b", "thread-a"] {
            claim_cached_active(&state, id, id, 1, "section-one", "/workspace/one");
        }

        let (status, body) = post_pin_request(&state, "/api/tasks/thread-b/pin").await;
        assert_eq!(status, axum::http::StatusCode::OK);
        assert_eq!(
            body,
            serde_json::json!({ "taskId": "thread-b", "pinned": true, "changed": true })
        );
        assert_eq!(state.task_list_events.refresh_count(), 1);
        let (_, threads) = cached_projection_rows(&state);
        let pinned = threads
            .iter()
            .find(|thread| thread.task_id == "thread-b")
            .unwrap();
        assert!(pinned.pinned());
        assert_eq!(pinned.section_id(), Some("section-one"));

        let (status, body) = post_pin_request(&state, "/api/tasks/thread-b/pin").await;
        assert_eq!(status, axum::http::StatusCode::OK);
        assert_eq!(body["changed"], false);
        assert_eq!(state.task_list_events.refresh_count(), 1);

        let (status, body) = post_pin_request(&state, "/api/tasks/thread-b/unpin").await;
        assert_eq!(status, axum::http::StatusCode::OK);
        assert_eq!(
            body,
            serde_json::json!({ "taskId": "thread-b", "pinned": false, "changed": true })
        );
        assert_eq!(state.task_list_events.refresh_count(), 2);
        let (_, mut threads) = cached_projection_rows(&state);
        threads.sort_by_key(|thread| thread.position_in_section());
        assert_eq!(
            threads
                .iter()
                .map(|thread| thread.task_id.as_str())
                .collect::<Vec<_>>(),
            ["thread-b", "thread-a"]
        );
    }

    #[tokio::test]
    async fn pin_refuses_tasks_that_are_not_listed_in_a_section() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        state
            .task_store
            .claim(
                ManagedTask::new("thread-unplaced", RunBy::Codex, Some(1), None, None),
                1,
            )
            .unwrap();

        for uri in [
            "/api/tasks/thread-unplaced/pin",
            "/api/tasks/missing/pin",
            "/api/tasks/missing/unpin",
        ] {
            let (status, body) = post_pin_request(&state, uri).await;
            assert_eq!(status, axum::http::StatusCode::CONFLICT);
            assert_eq!(body["error"]["code"], "task_pin_unavailable");
        }
        assert_eq!(state.task_list_events.refresh_count(), 0);
    }

    #[tokio::test]
    async fn section_reorder_persists_canonical_order_and_refreshes_after_commit() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        for id in ["section-a", "section-b", "section-c"] {
            seed_section(&state, id, &format!("/workspace/{id}"));
        }

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/tasks/sections/section-c/reorder")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"beforeSectionId":"section-a"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        let body: JsonValue = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["sectionId"], "section-c");
        assert_eq!(body["beforeSectionId"], "section-a");
        assert_eq!(body["changed"], true);
        assert_eq!(state.task_list_events.refresh_count(), 1);
        let (sections, _) = cached_projection_rows(&state);
        assert_eq!(
            sections
                .iter()
                .map(|section| section.section_id.as_str())
                .collect::<Vec<_>>(),
            ["section-c", "section-a", "section-b"]
        );

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/tasks/sections/section-c/reorder")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"beforeSectionId":"section-a"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        assert_eq!(state.task_list_events.refresh_count(), 1);
    }

    #[tokio::test]
    async fn section_reorder_rejects_missing_self_and_empty_anchors_without_writes() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        seed_section(&state, "section-one", "/workspace/one");

        for (path, body, expected_status, expected_code) in [
            (
                "/api/tasks/sections/missing/reorder",
                r#"{"beforeSectionId":null}"#,
                axum::http::StatusCode::CONFLICT,
                "section_reorder_unavailable",
            ),
            (
                "/api/tasks/sections/section-one/reorder",
                r#"{"beforeSectionId":"section-one"}"#,
                axum::http::StatusCode::CONFLICT,
                "section_reorder_conflict",
            ),
            (
                "/api/tasks/sections/section-one/reorder",
                r#"{"beforeSectionId":""}"#,
                axum::http::StatusCode::BAD_REQUEST,
                "section_reorder_anchor_invalid",
            ),
        ] {
            let response = router(state.clone())
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(path)
                        .header(axum::http::header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), expected_status);
            let body = axum::body::to_bytes(response.into_body(), 4096)
                .await
                .unwrap();
            let body: JsonValue = serde_json::from_slice(&body).unwrap();
            assert_eq!(body["error"]["code"], expected_code);
        }
        assert_eq!(state.task_list_events.refresh_count(), 0);
    }

    #[tokio::test]
    async fn explicit_recovery_recheck_classifies_codex_archived_without_mutating_the_projection() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recheck-archived";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(recovery_location_responses(vec![thread]));
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .update_display_name(thread_id, "Stable archived name")
            .unwrap();
        let before = cached_projection_rows(&state);

        let recovery = task_recovery_recheck(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .unwrap()
            .0;

        assert_eq!(recovery.title, "Stable archived name");
        assert_eq!(
            recovery.recovery.reason,
            ActiveTaskRecoveryReason::CodexArchived
        );
        assert_eq!(
            recovery.recovery.actions,
            [
                ActiveTaskRecoveryAction::RestoreToActive,
                ActiveTaskRecoveryAction::MoveToArchived,
                ActiveTaskRecoveryAction::Recheck,
            ]
        );
        assert_eq!(cached_projection_rows(&state), before);
        assert_eq!(client.mock_requests().await.len(), 2);
    }

    #[tokio::test]
    async fn explicit_recovery_recheck_classifies_missing_without_mutating_the_projection() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recheck-missing";
        let client = CodexThreadClient::mock(recovery_location_responses(Vec::new()));
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let before = cached_projection_rows(&state);

        let recovery = task_recovery_recheck(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .unwrap()
            .0;

        assert_eq!(
            recovery.recovery.reason,
            ActiveTaskRecoveryReason::ThreadMissing
        );
        assert_eq!(
            recovery.recovery.actions,
            [
                ActiveTaskRecoveryAction::Recheck,
                ActiveTaskRecoveryAction::RemoveFromCaffold,
            ]
        );
        assert!(!recovery.worktree);
        assert_eq!(cached_projection_rows(&state), before);
    }

    #[tokio::test]
    async fn explicit_recovery_recheck_keeps_the_managed_worktree_mark() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recheck-isolated";
        let client = CodexThreadClient::mock(recovery_location_responses(Vec::new()));
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        record_managed_worktree(&state.task_store, thread_id, ManagedWorktreeState::Ready);

        let recovery = task_recovery_recheck(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .unwrap()
            .0;

        assert_eq!(
            recovery.recovery.reason,
            ActiveTaskRecoveryReason::ThreadMissing
        );
        assert!(recovery.worktree);
    }

    #[tokio::test]
    async fn explicit_recovery_recheck_classifies_an_active_thread_as_awaiting_placement() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recheck-active";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(active_recovery_location_responses(vec![thread]));
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let recovery = task_recovery_recheck(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .unwrap()
            .0;

        assert_eq!(
            recovery.recovery.reason,
            ActiveTaskRecoveryReason::SectionPlacementPending
        );
        assert!(!recovery.worktree);
    }

    #[tokio::test]
    async fn explicit_recovery_recheck_keeps_the_mark_of_an_active_task_whose_worktree_is_gone() {
        // The record still holds the Task, but nothing is on disk to describe
        // it from. The Task is reported unavailable and keeps its mark.
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recheck-active-gone";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(active_recovery_location_responses(vec![thread]));
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        record_managed_worktree(&state.task_store, thread_id, ManagedWorktreeState::Ready);

        let recovery = task_recovery_recheck(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .unwrap()
            .0;

        assert_eq!(
            recovery.recovery.reason,
            ActiveTaskRecoveryReason::TemporarilyUnavailable
        );
        assert!(recovery.worktree);
    }

    #[tokio::test]
    async fn explicit_recovery_recheck_keeps_the_mark_of_an_archived_task_whose_worktree_is_gone() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recheck-archived-gone";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(recovery_location_responses(vec![thread]));
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        record_managed_worktree(&state.task_store, thread_id, ManagedWorktreeState::Ready);

        let recovery = task_recovery_recheck(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .unwrap()
            .0;

        assert_eq!(
            recovery.recovery.reason,
            ActiveTaskRecoveryReason::TemporarilyUnavailable
        );
        assert!(recovery.worktree);
    }

    #[tokio::test]
    async fn recovery_restore_unarchives_places_at_top_and_keeps_active_membership() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recovery-restore";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let mut responses = recovery_location_responses(vec![thread.clone()]);
        responses.push(MockCodexResponse::ok(
            "thread/unarchive",
            json!({ "thread": thread }),
        ));
        let client = CodexThreadClient::mock(responses);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        claim_cached_active(&state, "other-thread", "Other Task", 2, "section-root", "");

        let restored = task_recovery_restore(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("recovery restore succeeds")
            .0;

        assert_eq!(restored.task.task_id, thread_id);
        assert_eq!(restored.active_top_placement.section.id, "section-root");
        assert!(task_store_get(&state, thread_id).await.unwrap().is_some());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/list", "thread/list", "thread/unarchive",]
        );
    }

    #[tokio::test]
    async fn recovery_restore_places_an_active_unsectioned_task_in_the_existing_section() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recovery-active-existing-section";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(active_recovery_location_responses(vec![thread]));
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new(thread_id, RunBy::Codex, Some(1), None, None),
                1,
            )
            .unwrap();
        seed_section(&state, "section-root", "");

        let restored = task_recovery_restore(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("active unsectioned recovery restore succeeds")
            .0;

        assert_eq!(restored.active_top_placement.section.id, "section-root");
        let (sections, threads) = cached_projection_rows(&state);
        assert_eq!(sections.len(), 1);
        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].section_id(), Some("section-root"));
        assert_eq!(threads[0].position_in_section(), Some(0));
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/list"]
        );
    }

    #[tokio::test]
    async fn recovery_restore_creates_a_section_for_an_active_unsectioned_task() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recovery-active-new-section";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(active_recovery_location_responses(vec![thread]));
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new(thread_id, RunBy::Codex, Some(1), None, None),
                1,
            )
            .unwrap();

        let restored = task_recovery_restore(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("active unsectioned recovery restore succeeds")
            .0;

        let (sections, threads) = cached_projection_rows(&state);
        assert_eq!(sections.len(), 1);
        assert_eq!(sections[0].logical_path, "");
        assert_eq!(
            sections[0].section_id,
            restored.active_top_placement.section.id
        );
        assert_eq!(threads.len(), 1);
        assert_eq!(
            threads[0].section_id(),
            Some(restored.active_top_placement.section.id.as_str())
        );
        assert_eq!(threads[0].position_in_section(), Some(0));
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/list"]
        );
    }

    #[tokio::test]
    async fn recovery_restore_rearchives_codex_when_local_placement_fails() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recovery-restore-rollback";
        let mut thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        thread["cwd"] = json!(root.path().join("missing").display().to_string());
        let mut responses = recovery_location_responses(vec![thread.clone()]);
        responses.extend([
            MockCodexResponse::ok("thread/unarchive", json!({ "thread": thread })),
            MockCodexResponse::ok("thread/archive", json!({})),
        ]);
        let client = CodexThreadClient::mock(responses);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        assert!(matches!(
            task_recovery_restore(State(state.clone()), AxumPath(thread_id.to_string())).await,
            Err(ApiError::Internal(_))
        ));
        assert!(task_store_get(&state, thread_id).await.unwrap().is_some());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            [
                "thread/list",
                "thread/list",
                "thread/unarchive",
                "thread/archive",
            ]
        );
    }

    #[tokio::test]
    async fn recovery_archive_reconciles_membership_without_archiving_codex_again() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recovery-archive";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(recovery_location_responses(vec![thread]));
        let (state, terminals) =
            task_state_with_terminals(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        terminals.open_for_test(thread_id, root.path()).await;

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::post(format!("/api/tasks/{thread_id}/recovery/archive"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let archived: JsonValue = serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), 8192)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(archived.as_object().unwrap().len(), 12);
        for key in [
            "threadStatus",
            "backgroundWork",
            "activeTurn",
            "latestTurnStatus",
            "id",
            "preview",
            "lastEventSummary",
            "unseen",
        ] {
            assert!(
                !archived.as_object().unwrap().contains_key(key),
                "Recovery Archive leaked {key}"
            );
        }

        assert!(!terminals.is_open(thread_id));
        assert_eq!(archived["taskId"], thread_id);
        assert_eq!(archived["conversationAvailable"], false);
        assert!(task_store_get(&state, thread_id).await.unwrap().is_none());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_some()
        );
        assert!(
            client
                .mock_requests()
                .await
                .iter()
                .all(|(method, _)| method != "thread/archive")
        );
    }

    #[tokio::test]
    async fn a_refused_recovery_archive_or_removal_leaves_the_terminal_open() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let thread_id = "thread-recovery-dirty";
        let thread = task_thread_list(thread_id, &source)["data"][0].clone();
        let mut responses = recovery_location_responses(vec![thread]);
        responses.extend(recovery_location_responses(Vec::new()));
        let (state, terminals) = task_state_with_terminals(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(responses),
        )
        .await;
        manage_test_thread(&state, thread_id, &source).await;
        let IsolateOutcome::Isolated { worktree, .. } = state
            .lifecycle
            .isolate_current_task(
                source,
                thread_id.to_string(),
                "Dirty recovery task".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("the Task moves into a new worktree");
        };
        let worktree_path = PathBuf::from(&worktree.worktree_path);
        fs::write(worktree_path.join("uncommitted.txt"), "keep me\n").unwrap();
        terminals.open_for_test(thread_id, &worktree_path).await;

        let archived =
            task_recovery_archive(State(state.clone()), AxumPath(thread_id.to_string())).await;
        let kept_by_archive = terminals.is_open(thread_id);
        let removed =
            task_recovery_remove(State(state.clone()), AxumPath(thread_id.to_string())).await;
        let kept_by_removal = terminals.is_open(thread_id);
        terminals.close(thread_id);

        assert!(matches!(
            archived,
            Err(ApiError::BadRequest {
                code: "managed_worktree_dirty",
                ..
            })
        ));
        assert!(matches!(
            removed,
            Err(ApiError::BadRequest {
                code: "managed_worktree_dirty",
                ..
            })
        ));
        assert!(
            kept_by_archive,
            "a refused recovery Archive leaves the terminal open"
        );
        assert!(
            kept_by_removal,
            "a refused recovery removal leaves the terminal open"
        );
        assert!(worktree_path.is_dir());
    }

    #[tokio::test]
    async fn recovery_remove_rejects_a_thread_that_reappeared_without_changing_membership() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recovery-reappeared";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok_for(
            "thread/list",
            json!({
                "limit": 100,
                "sortKey": "recency_at",
                "sortDirection": "desc",
                "archived": false,
                "useStateDbOnly": true,
            }),
            task_thread_list(thread_id, root.path()),
        )]);
        let (state, terminals) =
            task_state_with_terminals(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        terminals.open_for_test(thread_id, root.path()).await;

        let result =
            task_recovery_remove(State(state.clone()), AxumPath(thread_id.to_string())).await;
        let terminal_kept = terminals.is_open(thread_id);
        terminals.close(thread_id);

        assert!(matches!(
            result,
            Err(ApiError::BadRequest {
                code: "task_recovery_changed",
                ..
            })
        ));
        assert!(task_store_get(&state, thread_id).await.unwrap().is_some());
        assert!(terminal_kept, "a refused removal leaves the terminal open");
    }

    #[tokio::test]
    async fn recovery_remove_requires_codex_absence_and_deletes_active_membership() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recovery-remove";
        let client = CodexThreadClient::mock(recovery_location_responses(Vec::new()));
        let (state, terminals) =
            task_state_with_terminals(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        terminals.open_for_test(thread_id, root.path()).await;

        let removed = task_recovery_remove(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("missing recovery removal succeeds")
            .0;

        assert!(!terminals.is_open(thread_id));
        assert_eq!(removed.task_id, thread_id);
        assert!(task_store_get(&state, thread_id).await.unwrap().is_none());
        assert!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            client
                .mock_requests()
                .await
                .iter()
                .all(|(method, _)| method != "thread/delete")
        );
    }

    #[tokio::test]
    async fn a_task_terminal_closes_only_when_isolation_moves_the_task() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let plain = root.path().join("plain");
        fs::create_dir(&plain).unwrap();
        let (state, terminals) = task_state_with_terminals(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let isolate = |thread_id: &str, source: &Path| {
            state.lifecycle.isolate_current_task(
                source.to_path_buf(),
                thread_id.to_string(),
                "Isolated task".to_string(),
                None,
                None,
                false,
            )
        };

        // Outside a repository isolation fails, and the Task stays where it was.
        manage_test_thread(&state, "thread-plain", &plain).await;
        terminals.open_for_test("thread-plain", &plain).await;
        assert!(isolate("thread-plain", &plain).await.is_err());
        assert!(terminals.is_open("thread-plain"));
        terminals.close("thread-plain");

        manage_test_thread(&state, "thread-repository", &source).await;
        terminals.open_for_test("thread-repository", &source).await;
        let moved = isolate("thread-repository", &source).await.unwrap();
        assert!(matches!(moved, IsolateOutcome::Isolated { .. }));
        assert!(!terminals.is_open("thread-repository"));

        // Asking again leaves the Task in the worktree it already has.
        let IsolateOutcome::Isolated { worktree, .. } = moved else {
            unreachable!();
        };
        let worktree_path = PathBuf::from(&worktree.worktree_path);
        terminals
            .open_for_test("thread-repository", &worktree_path)
            .await;
        let again = isolate("thread-repository", &worktree_path).await.unwrap();
        let terminal_kept = terminals.is_open("thread-repository");
        terminals.close("thread-repository");
        assert!(matches!(again, IsolateOutcome::AlreadyReady { .. }));
        assert!(terminal_kept);
    }

    #[tokio::test]
    async fn isolating_a_task_marks_its_list_row_at_the_next_publication() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let thread_id = "thread-isolated-list-row";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/list",
            task_thread_list(thread_id, &source),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, &source).await;
        state.task_runtime.spawn_test_bridge(client.clone(), 1);

        let mut list = TaskLiveSource::new(&state).task_list().await.unwrap();
        let snapshot = tokio::time::timeout(Duration::from_secs(1), list.next())
            .await
            .expect("the Task list sends its snapshot")
            .expect("the Task list remains open");
        let snapshot = serde_json::to_value(snapshot).unwrap();
        assert_eq!(snapshot["payload"]["tasks"][0]["taskId"], thread_id);
        assert_eq!(snapshot["payload"]["tasks"][0]["worktree"], false);

        state
            .lifecycle
            .isolate_current_task(
                source.clone(),
                thread_id.to_string(),
                "Isolated list row".to_string(),
                None,
                None,
                false,
            )
            .await
            .unwrap();

        // Isolation publishes nothing itself. The turn that asked for it goes
        // on, and its next event publishes the Task again.
        let thread: CodexThread =
            serde_json::from_value(task_thread_list(thread_id, &source)["data"][0].clone())
                .unwrap();
        let mut detail = loading_detail(thread_id, 2, None);
        detail.task = Some(task_record_from_conversation(
            &Conversation::from(&thread),
            &[],
            None,
        ));
        state
            .task_sync
            .publish(TaskDetailPublication::Sync(Box::new(TaskDetailSync {
                task_id: thread_id.to_string(),
                revision: 2,
                detail,
                reason: "app-server-notification",
                error: None,
            })));

        let sync = tokio::time::timeout(Duration::from_secs(1), list.next())
            .await
            .expect("the Task list carries the publication")
            .expect("the Task list remains open");
        let sync = serde_json::to_value(sync).unwrap();
        assert_eq!(sync["type"], "task-sync");
        assert_eq!(sync["payload"]["task"]["worktree"], true);
    }
}
