#[cfg(test)]
use super::detail::DetailLiveStream;
use super::push;
#[cfg(test)]
use crate::app::error::ApiError;
use crate::app::tasks::TaskDetailResponse;
#[cfg(test)]
use crate::task_store::ManagedTask;
#[cfg(test)]
use crate::task_store::RunBy;
#[cfg(test)]
use axum::Json;
#[cfg(test)]
use axum::extract::Path as AxumPath;
#[cfg(test)]
use axum::extract::Query;
#[cfg(test)]
use axum::extract::State;

mod agent;
mod antigravity;
mod bots;
mod browser;
mod calls;
mod claude;
mod codex;
mod commands;
mod conversation;
mod copilot;
mod fork;
mod goose;
mod grok;
mod handoff;
mod list;
mod membership;
mod muse;
mod previews;
mod sections;
mod settings;
mod store;
mod uploads;

use super::archived::ArchivedTaskRecord;
use agent::{agent_installations, agent_models, agent_permissions};
#[cfg(test)]
use commands::managed_task_from_task_record;
use commands::{create_task, task_approval, task_interrupt, task_prompt};
use conversation::{mark_task_seen, task_command_output, task_detail, task_generated_image};
use list::{list_archived_tasks, list_managed_tasks, task_reference_detail};
use membership::{
    section_reorder, task_archive, task_delete, task_force_archive, task_pin,
    task_recovery_archive, task_recovery_recheck, task_recovery_remove, task_recovery_restore,
    task_reorder, task_restore, task_unpin,
};
use settings::update_task_settings;
#[cfg(test)]
use store::{task_store_claim, task_store_get, task_store_update_composer_settings};
use uploads::{task_upload, task_upload_discard};

#[cfg(test)]
use super::TaskRecord;
use super::TaskState;
use super::active_list::ActiveTask;
use super::lifecycle::ActiveTaskTopPlacement;
#[cfg(test)]
use super::live::{TaskListEvents, TaskListUpdate};
use axum::{
    Router,
    extract::DefaultBodyLimit,
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
#[cfg(test)]
use tokio::sync::broadcast;

use crate::agent::{NORMAL_SPEED, TurnOptions};

pub(super) fn router(state: TaskState) -> Router {
    Router::new()
        .merge(push::router())
        .merge(browser::routes())
        .merge(bots::routes())
        .merge(calls::routes())
        .merge(previews::routes())
        .merge(fork::routes())
        .merge(codex::router())
        .merge(claude::router())
        .merge(grok::router())
        .merge(copilot::router())
        .merge(muse::router())
        .merge(antigravity::router())
        .merge(goose::router())
        .route("/api/tasks/{task_id}/handoff", post(handoff::create))
        .route("/api/agent/models", get(agent_models))
        .route("/api/agent/permissions", get(agent_permissions))
        .route("/api/agent/installations", get(agent_installations))
        .route(
            "/api/tasks",
            get(list_managed_tasks)
                .post(create_task)
                .layer(DefaultBodyLimit::max(MAX_TASK_REQUEST_BYTES)),
        )
        .route("/api/tasks/archived", get(list_archived_tasks))
        .route("/api/tasks/{task_id}", get(task_detail).delete(task_delete))
        .route("/api/tasks/{task_id}/reference", get(task_reference_detail))
        .route(
            "/api/tasks/{task_id}/seen",
            axum::routing::put(mark_task_seen),
        )
        .route(
            "/api/tasks/{task_id}/generated-images/{item_id}",
            get(task_generated_image),
        )
        .route(
            "/api/tasks/{task_id}/commands/{item_id}/output",
            get(task_command_output),
        )
        .route("/api/tasks/{task_id}/archive", post(task_archive))
        .route(
            "/api/tasks/{task_id}/archive/force",
            post(task_force_archive),
        )
        .route("/api/tasks/{task_id}/restore", post(task_restore))
        .route("/api/tasks/{task_id}/reorder", post(task_reorder))
        .route("/api/tasks/{task_id}/pin", post(task_pin))
        .route("/api/tasks/{task_id}/unpin", post(task_unpin))
        .route(
            "/api/tasks/sections/{section_id}/reorder",
            post(section_reorder),
        )
        .route(
            "/api/tasks/sections/{section_id}/directory",
            get(sections::directory),
        )
        .route(
            "/api/tasks/sections/{section_id}/reconnect",
            post(sections::reconnect),
        )
        .route(
            "/api/tasks/{task_id}/recovery/recheck",
            post(task_recovery_recheck),
        )
        .route(
            "/api/tasks/{task_id}/recovery/restore",
            post(task_recovery_restore),
        )
        .route(
            "/api/tasks/{task_id}/recovery/archive",
            post(task_recovery_archive),
        )
        .route(
            "/api/tasks/{task_id}/recovery/remove",
            post(task_recovery_remove),
        )
        .route("/api/tasks/{task_id}/settings", patch(update_task_settings))
        .route(
            "/api/tasks/{task_id}/prompts",
            post(task_prompt).layer(DefaultBodyLimit::max(MAX_TASK_REQUEST_BYTES)),
        )
        .route(
            "/api/tasks/{task_id}/uploads/{folder}",
            axum::routing::delete(task_upload_discard),
        )
        .route(
            "/api/tasks/{task_id}/uploads/{folder}/{name}",
            axum::routing::put(task_upload).layer(DefaultBodyLimit::disable()),
        )
        .route("/api/tasks/{task_id}/interrupt", post(task_interrupt))
        .route(
            "/api/tasks/{task_id}/approvals/{approval_id}",
            post(task_approval),
        )
        .with_state(state)
}

const MAX_TASK_IMAGES: usize = 10;
const MAX_TASK_REQUEST_BYTES: usize = 64 * 1024 * 1024;
const TASK_LIST_PAGE_SIZE: usize = 30;
const TASK_CANONICAL_READ_CONCURRENCY: usize = 8;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TasksQuery {
    cursor: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskDetailQuery {
    cursor: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTaskRequest {
    #[serde(default)]
    title_source: String,
    cwd: Option<String>,
    /// Which agent should run this Task, named as the model list named it.
    /// Absent means Codex, which is what every Task was before there was a
    /// second agent.
    provider: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    #[serde(default = "normal_speed")]
    speed: String,
    permission_mode: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskPromptRequest {
    workspace_id: Option<String>,
    prompt: String,
    #[serde(default)]
    setup_only: bool,
    /// Uploaded pictures to show the agent, as `.caffold/uploads/...` paths
    /// under its working directory.
    #[serde(default)]
    image_paths: Vec<String>,
    model: Option<String>,
    effort: Option<String>,
    speed: Option<String>,
    permission_mode: Option<String>,
    expected: Option<TurnOptions>,
    active_turn_id: Option<String>,
}

/// New conversations start at normal speed when omitted.
fn normal_speed() -> String {
    NORMAL_SPEED.to_string()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskPromptResponse {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    queued: bool,
    task_id: String,
    turn_id: String,
    user_message_id: String,
    steered: bool,
    /// The session revision that recorded this prompt, none when the agent's
    /// connection changed first.
    revision: Option<u64>,
}

/// The Task once its agent took the stop, and the messages the stop cancelled
/// before the agent took them in, for whoever stopped it to send again.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskInterruptResponse {
    #[serde(flatten)]
    detail: TaskDetailResponse,
    cancelled_prompts: Vec<CancelledPromptResponse>,
}

#[derive(Debug, Serialize)]
struct CancelledPromptResponse {
    prompt: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct TaskApprovalRequest {
    /// One of the decisions the approval request offered.
    ///
    /// How far a grant reaches is part of the decision rather than a separate
    /// field, because each agent decides for itself what allowing something
    /// always covers.
    decision: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskListResponse {
    tasks: Vec<ArchivedTaskRecord>,
    next_cursor: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskDeleteResponse {
    task_id: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TaskDeleteRequest {
    #[serde(default)]
    confirm_broken_worktree_deletion: bool,
    expected_worktree_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TaskForceArchiveRequest {
    expected_worktree_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskReorderRequest {
    before_task_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskReorderResponse {
    task_id: String,
    before_task_id: Option<String>,
    changed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskPinResponse {
    task_id: String,
    pinned: bool,
    changed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SectionReorderRequest {
    before_section_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SectionReorderResponse {
    section_id: String,
    before_section_id: Option<String>,
    changed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskRestoreResponse {
    task: ActiveTask,
    active_top_placement: ActiveTaskTopPlacement,
}

/// A new Task, answered once for each surface that takes it in.
///
/// Task Detail opens `detail`; the Active list places `active_task` where
/// `active_top_placement` says.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CreatedTaskResponse {
    detail: TaskDetailResponse,
    active_task: ActiveTask,
    active_top_placement: ActiveTaskTopPlacement,
}

#[cfg(test)]
pub(super) async fn test_wait_for_task_list_refresh(events: TaskListEvents) {
    let (_, mut updates) = events.subscribe();
    loop {
        match updates.recv().await {
            Ok(TaskListUpdate::Refresh) => return,
            Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => continue,
            Err(broadcast::error::RecvError::Closed) => {
                panic!("Task list update channel closed before a refresh")
            }
        }
    }
}

#[cfg(test)]
pub(super) async fn test_task_detail(
    state: TaskState,
    task_id: String,
    cursor: Option<String>,
) -> Result<Json<TaskDetailResponse>, ApiError> {
    task_detail(
        State(state),
        AxumPath(task_id),
        Query(TaskDetailQuery { cursor }),
    )
    .await
}

#[cfg(test)]
pub(super) async fn test_task_stream(
    state: TaskState,
    task_id: String,
) -> Result<DetailLiveStream, ApiError> {
    state.detail.stream(&task_id).await
}

#[cfg(test)]
pub(super) async fn test_claim_task(state: &TaskState, task: &TaskRecord) -> Result<(), ApiError> {
    task_store_claim(
        state,
        managed_task_from_task_record(task, None, None, NORMAL_SPEED),
    )
    .await
    .map(|_| ())
}

#[cfg(test)]
pub(super) async fn test_store_get(
    state: &TaskState,
    task_id: &str,
) -> Result<Option<ManagedTask>, ApiError> {
    task_store_get(state, task_id).await
}

#[cfg(test)]
pub(super) async fn test_store_update_composer_settings(
    state: &TaskState,
    task_id: &str,
    model: Option<&str>,
    reasoning_effort: Option<&str>,
    speed: &str,
    permission_mode: Option<&str>,
) -> Result<Option<ManagedTask>, ApiError> {
    task_store_update_composer_settings(
        state,
        task_id,
        model,
        reasoning_effort,
        speed,
        permission_mode,
    )
    .await
}

#[cfg(test)]
pub(super) mod test_support {
    use crate::agent::codex::MockCodexResponse;
    use crate::app::tasks::active_list;
    use serde_json::{Value as JsonValue, json};

    use super::*;
    use crate::task_store::ManagedSection;

    pub(super) fn recovery_location_responses(
        archived_threads: Vec<JsonValue>,
    ) -> Vec<MockCodexResponse> {
        vec![
            MockCodexResponse::ok_for(
                "thread/list",
                json!({
                    "limit": 100,
                    "sortKey": "recency_at",
                    "sortDirection": "desc",
                    "archived": false,
                    "useStateDbOnly": true,
                }),
                json!({
                    "data": [],
                    "nextCursor": null,
                    "backwardsCursor": null,
                }),
            ),
            MockCodexResponse::ok_for(
                "thread/list",
                json!({
                    "limit": 100,
                    "sortKey": "recency_at",
                    "sortDirection": "desc",
                    "archived": true,
                    "useStateDbOnly": true,
                }),
                json!({
                    "data": archived_threads,
                    "nextCursor": null,
                    "backwardsCursor": null,
                }),
            ),
        ]
    }

    pub(super) fn active_recovery_location_responses(
        active_threads: Vec<JsonValue>,
    ) -> Vec<MockCodexResponse> {
        vec![MockCodexResponse::ok_for(
            "thread/list",
            json!({
                "limit": 100,
                "sortKey": "recency_at",
                "sortDirection": "desc",
                "archived": false,
                "useStateDbOnly": true,
            }),
            json!({
                "data": active_threads,
                "nextCursor": null,
                "backwardsCursor": null,
            }),
        )]
    }

    pub(super) fn projected_active_tasks(
        projection: &active_list::ActiveTaskProjection,
    ) -> Vec<&active_list::ActiveTask> {
        projection
            .pinned
            .iter()
            .map(|pinned| &pinned.task)
            .chain(
                projection
                    .sections
                    .iter()
                    .flat_map(|section| section.tasks.iter()),
            )
            .chain(projection.unsectioned.iter().map(|recovery| &recovery.task))
            .collect()
    }

    pub(super) fn claim_cached_active(
        state: &TaskState,
        task_id: &str,
        display_name: &str,
        recency_ms: u64,
        section_id: &str,
        logical_path: &str,
    ) {
        state
            .task_store
            .transaction(|tables| {
                let section = ManagedSection {
                    section_id: section_id.to_string(),
                    logical_path: logical_path.to_string(),
                    position: 0,
                    last_composer_settings: None,
                };
                tables.upsert_managed_section(&section)?;
                tables.claim_managed_task_at_top(
                    ManagedTask::new(task_id, RunBy::Codex, Some(recency_ms), None, None),
                    display_name,
                    &section.section_id,
                    recency_ms,
                )
            })
            .unwrap();
    }

    pub(super) fn seed_section(state: &TaskState, section_id: &str, logical_path: &str) {
        state
            .task_store
            .transaction(|tables| {
                tables.upsert_managed_section(&ManagedSection {
                    section_id: section_id.to_string(),
                    logical_path: logical_path.to_string(),
                    position: 0,
                    last_composer_settings: None,
                })
            })
            .unwrap();
    }

    pub(super) fn cached_projection_rows(
        state: &TaskState,
    ) -> (Vec<ManagedSection>, Vec<ManagedTask>) {
        state
            .task_store
            .read(|tables| Ok((tables.managed_sections()?, tables.active_managed_tasks()?)))
            .unwrap()
    }

    pub(super) fn current_model_list_response() -> JsonValue {
        json!({
            "data": [
                {
                    "id": "gpt-5.6-sol",
                    "model": "gpt-5.6-sol",
                    "displayName": "GPT-5.6-Sol",
                    "description": "Latest frontier agentic coding model.",
                    "hidden": false,
                    "supportedReasoningEfforts": [
                        { "reasoningEffort": "low", "description": "Fast responses" },
                        { "reasoningEffort": "medium", "description": "Balanced depth" },
                        { "reasoningEffort": "high", "description": "More depth" },
                        { "reasoningEffort": "xhigh", "description": "Extra depth" },
                        { "reasoningEffort": "max", "description": "Maximum depth" },
                        { "reasoningEffort": "ultra", "description": "Automatic delegation" }
                    ],
                    "defaultReasoningEffort": "low",
                    "serviceTiers": [
                        {
                            "id": "priority",
                            "name": "Fast",
                            "description": "1.5x speed, increased usage"
                        },
                        {
                            "id": "ultrafast",
                            "name": "Ultrafast",
                            "description": "The fastest available responses for latency-sensitive work."
                        }
                    ],
                    "defaultServiceTier": null,
                    "inputModalities": ["text", "image"],
                    "supportsPersonality": false,
                    "isDefault": true
                },
                {
                    "id": "gpt-5.6-luna",
                    "model": "gpt-5.6-luna",
                    "displayName": "GPT-5.6-Luna",
                    "description": "General purpose model.",
                    "hidden": false,
                    "supportedReasoningEfforts": [
                        { "reasoningEffort": "low", "description": "Fast responses" },
                        { "reasoningEffort": "medium", "description": "Balanced depth" },
                        { "reasoningEffort": "high", "description": "More depth" },
                        { "reasoningEffort": "xhigh", "description": "Extra depth" },
                        { "reasoningEffort": "max", "description": "Maximum depth" }
                    ],
                    "defaultReasoningEffort": "medium",
                    "serviceTiers": [{
                        "id": "priority",
                        "name": "Fast",
                        "description": "1.5x speed, increased usage"
                    }],
                    "defaultServiceTier": null,
                    "inputModalities": ["text", "image"],
                    "supportsPersonality": true,
                    "isDefault": false
                },
                {
                    "id": "gpt-5.4-mini",
                    "model": "gpt-5.4-mini",
                    "displayName": "GPT-5.4 Mini",
                    "description": "Fast model without a service tier override.",
                    "hidden": false,
                    "supportedReasoningEfforts": [
                        { "reasoningEffort": "low", "description": "Fast responses" }
                    ],
                    "defaultReasoningEffort": "low",
                    "serviceTiers": [],
                    "defaultServiceTier": null,
                    "inputModalities": ["text"],
                    "supportsPersonality": false,
                    "isDefault": false
                }
            ],
            "nextCursor": null
        })
    }

    pub(super) fn initialize_git_repository(path: &std::path::Path) {
        std::fs::create_dir_all(path).unwrap();
        for args in [
            vec!["init"],
            vec!["config", "user.email", "test@example.com"],
            vec!["config", "user.name", "Caffold Test"],
        ] {
            let output = std::process::Command::new("git")
                .arg("-C")
                .arg(path)
                .args(args)
                .output()
                .unwrap();
            assert!(output.status.success());
        }

        std::fs::write(path.join("README.md"), "initial\n").unwrap();
        for args in [vec!["add", "README.md"], vec!["commit", "-m", "Initial"]] {
            let output = std::process::Command::new("git")
                .arg("-C")
                .arg(path)
                .args(args)
                .output()
                .unwrap();
            assert!(output.status.success());
        }
    }

    pub(super) fn git_branch_exists(path: &std::path::Path, branch_name: &str) -> bool {
        std::process::Command::new("git")
            .arg("-C")
            .arg(path)
            .args(["show-ref", "--verify", &format!("refs/heads/{branch_name}")])
            .output()
            .unwrap()
            .status
            .success()
    }
}
