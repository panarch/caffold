#[cfg(test)]
use super::store::task_store_update_composer_settings;

use super::settings::check_prompt_settings;
use super::store::task_store_record_prompt;
use super::uploads::{check_workspace, uploaded_file};
use super::{
    CancelledPromptResponse, CreateTaskRequest, CreatedTaskResponse, MAX_TASK_IMAGES,
    TaskApprovalRequest, TaskInterruptResponse, TaskPromptRequest, TaskPromptResponse, TasksQuery,
};
use crate::agent::codex::{CodexConnection, CodexThreadError};
use crate::agent::{AgentError, ApprovalDecision, NORMAL_SPEED, PromptImage, TurnOptions};
use crate::app::error::ApiError;
use crate::app::tasks::lifecycle::CreateTask;
use crate::app::tasks::now_ms;
use crate::app::tasks::presence::active_record;
use crate::app::tasks::runtime::{PromptInput, PromptSource, SubmissionError};
use crate::app::tasks::sessions::SessionSnapshot;
#[cfg(test)]
use crate::app::tasks::task_activity_ms;

use crate::app::tasks::{ApprovalResolveError, TaskAgent, TaskDetailResponse, TaskState};
use crate::fs::MAX_IMAGE_BYTES;
use crate::task_store::RecentPrompt;
#[cfg(test)]
use crate::task_store::{ManagedWorktree, ManagedWorktreeState, RunBy};
#[cfg(test)]
use crate::{app::tasks::TaskRecord, task_store::ManagedTask};
use axum::Json;
use axum::extract::Path as AxumPath;
use axum::extract::{Query, State};
use std::io::Read;
use std::path::Path;

pub(super) async fn create_task(
    State(state): State<TaskState>,
    Json(request): Json<CreateTaskRequest>,
) -> Result<Json<CreatedTaskResponse>, ApiError> {
    // Once creation starts, finish initialization and claim (or rollback)
    // even if the browser disconnects while the provider is answering.
    tokio::spawn(create_task_owned(state, request))
        .await
        .map_err(|error| ApiError::Internal(format!("Task creation failed: {error}")))?
}

async fn create_task_owned(
    state: TaskState,
    request: CreateTaskRequest,
) -> Result<Json<CreatedTaskResponse>, ApiError> {
    let cwd = task_cwd(&state, request.cwd.as_deref())?;
    let agent = state
        .task_runtime
        .new_task_agent_by_name(request.provider.as_deref(), &cwd)
        .await?;
    let turn_options = TurnOptions {
        model: request.model,
        effort: request.effort,
        speed: request.speed,
        permission_mode: request.permission_mode,
    };

    let created = state
        .lifecycle
        .create_task(
            &agent,
            CreateTask {
                cwd,
                title: None,
                title_source: request.title_source,
                turn_options,
            },
        )
        .await?;
    let detail = state
        .detail
        .read(&agent, &created.task.task_id, None)
        .await?;
    Ok(Json(CreatedTaskResponse {
        detail,
        active_task: created.active_task,
        active_top_placement: created.placement,
    }))
}

pub(super) async fn task_prompt(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
    Query(_query): Query<TasksQuery>,
    Json(request): Json<TaskPromptRequest>,
) -> Result<Json<TaskPromptResponse>, ApiError> {
    // A dropped HTTP response cannot retract a submitted provider command.
    // Keep its request lease until acceptance or failure has been recorded.
    tokio::spawn(task_prompt_owned(state, task_id, request))
        .await
        .map_err(|error| ApiError::Internal(format!("Task prompt failed: {error}")))?
}

async fn task_prompt_owned(
    state: TaskState,
    task_id: String,
    request: TaskPromptRequest,
) -> Result<Json<TaskPromptResponse>, ApiError> {
    let observed_ms = now_ms();
    let runtime = &state.task_runtime;
    let recipient = runtime.reserve_prompt(&task_id).await?;
    check_workspace(
        request.workspace_id.as_deref(),
        recipient.cwd.as_deref().map(Path::new),
    )?;

    let prompt = normalize_task_input(&request.prompt, request.image_paths.len())?;
    let _ = request.active_turn_id;
    let agent = runtime.prepare_prompt_agent(&recipient.managed).await?;
    let generation = agent.generation();
    let (target, snapshot) = runtime.prompt_target(&agent, &recipient).await?;

    let images = if request.image_paths.is_empty() {
        Vec::new()
    } else {
        let directory = working_directory(recipient.cwd.as_deref(), snapshot.as_ref())?;
        prompt_images(state.fs.root(), &directory, &request.image_paths)?
    };

    check_prompt_settings(
        &recipient.managed,
        snapshot.as_ref(),
        request.expected.as_ref(),
    )?;

    // A caller supplying a different model leaves its defaults to the agent.
    let mut saved = recipient.managed.composer_settings();
    if request.model.is_some() && request.model != saved.model {
        saved.reasoning_effort = None;
        saved.speed = NORMAL_SPEED.into();
    }

    let options = TurnOptions {
        model: request.model.or(saved.model),
        effort: request.effort.or(saved.reasoning_effort),
        speed: request.speed.unwrap_or(saved.speed),
        permission_mode: request.permission_mode.or(saved.permission_mode),
    };

    let result = runtime
        .submit_prompt(
            &recipient,
            &agent,
            target,
            PromptInput {
                text: prompt,
                images: &images,
                source: PromptSource::Composer {
                    options,
                    setup_only: request.setup_only,
                },
            },
        )
        .await;
    let submitted = match result {
        Ok(submitted) => {
            runtime.cancel_worktree_continuation(&task_id);
            submitted
        }
        Err(SubmissionError::Driver(error)) => {
            if !matches!(
                error,
                AgentError::TurnRunning(_)
                    | AgentError::TurnGone(_)
                    | AgentError::Held(_)
                    | AgentError::CodexReadiness(_)
            ) {
                runtime.cancel_worktree_continuation(&task_id);
            }
            runtime.recover_connection_error_for(&agent, &error).await;
            return Err(error.into());
        }
        Err(SubmissionError::Rejected(error)) => return Err(error),
    };

    if !prompt.is_empty() {
        let human = RecentPrompt {
            turn_id: submitted.turn_id().to_owned(),
            prompt: prompt.to_owned(),
        };
        if let Err(error) = task_store_record_prompt(&state, &task_id, human).await {
            eprintln!("failed to keep the prompt sent to Task {task_id}: {error:?}");
        }
    }

    let accepted = runtime
        .record_submitted_prompt(&recipient, generation, submitted, observed_ms)
        .await;
    Ok(Json(TaskPromptResponse {
        queued: accepted.queued,
        task_id,
        turn_id: accepted.turn_id,
        user_message_id: accepted.user_message_id,
        steered: accepted.applied.is_none(),
        revision: accepted.revision,
    }))
}

#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct InterruptQuery {
    expected_turn_id: Option<String>,
    queued_turn_id: Option<String>,
}

pub(super) async fn task_interrupt(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
    Query(query): Query<InterruptQuery>,
) -> Result<Json<TaskInterruptResponse>, ApiError> {
    let _mutation = state.task_sessions.reserve_mutation(&task_id).await;
    let managed = active_record(&state.task_store, &task_id).await?;
    state.task_runtime.require_workspace_write(&managed).await?;

    if let Some(queued) = query.queued_turn_id {
        if query.expected_turn_id.is_some() {
            return Err(turn_missing("This Task has no such queued input.".into()));
        }

        let agent = state.task_runtime.agent_for(&managed).await?;
        match agent.driver().cancel_queued_input(&task_id, &queued).await {
            Ok(()) => state.task_runtime.forget_queued_push(&task_id, &queued),
            Err(AgentError::TurnGone(message)) => return Err(turn_missing(message)),
            Err(error) => return Err(error.into()),
        }

        return Ok(Json(TaskInterruptResponse {
            detail: state.detail.read(&agent, &task_id, None).await?,
            cancelled_prompts: Vec::new(),
        }));
    }

    state
        .task_sessions
        .restore_managed_composer_settings(
            &task_id,
            &managed.speed,
            managed.permission_mode.as_deref(),
        )
        .await;
    let agent = state.task_runtime.agent_for(&managed).await?;
    let turn_id = state
        .task_sessions
        .active_turn_id(&agent.driver(), agent.generation(), &task_id)
        .await?;
    if query.expected_turn_id.is_some() && turn_id != query.expected_turn_id {
        return Err(turn_missing("The requested turn already ended.".into()));
    }

    let cancelled_continuation = state.task_runtime.stop_worktree_continuation(&task_id);
    // Work the agent reports with no turn open, such as a subagent it sent to
    // the background, is stopped too.
    if turn_id.is_none() && !state.task_sessions.working(&task_id).await {
        if cancelled_continuation {
            return Ok(Json(TaskInterruptResponse {
                detail: state.detail.read(&agent, &task_id, None).await?,
                cancelled_prompts: Vec::new(),
            }));
        }
        return Err(turn_missing(
            "thread does not have an active turn to interrupt".to_string(),
        ));
    }

    let cancelled = match agent
        .driver()
        .interrupt_turn(&task_id, turn_id.as_deref())
        .await
    {
        Ok(cancelled) => cancelled,
        Err(AgentError::TurnGone(_)) if turn_id.is_none() && cancelled_continuation => Vec::new(),
        // An agent that stops only a running turn found none to stop.
        Err(AgentError::TurnGone(message)) if turn_id.is_none() => {
            return Err(turn_missing(message));
        }
        Err(error) => {
            recover_agent_connection(&state, &agent, &error).await;
            return Err(error.into());
        }
    };
    Ok(Json(TaskInterruptResponse {
        detail: state.detail.read(&agent, &task_id, None).await?,
        cancelled_prompts: cancelled
            .into_iter()
            .map(|sent| CancelledPromptResponse {
                prompt: sent.prompt,
            })
            .collect(),
    }))
}

pub(super) async fn task_approval(
    State(state): State<TaskState>,
    AxumPath((task_id, approval_id)): AxumPath<(String, String)>,
    Query(_query): Query<TasksQuery>,
    Json(request): Json<TaskApprovalRequest>,
) -> Result<Json<TaskDetailResponse>, ApiError> {
    let _mutation = state.task_sessions.reserve_mutation(&task_id).await;
    let managed = active_record(&state.task_store, &task_id).await?;
    state.task_runtime.require_workspace_write(&managed).await?;
    let agent = state.task_runtime.task_agent(&task_id).await?;
    let decision = normalize_approval_decision(&request.decision)?;
    match state
        .task_runtime
        .resolve_approval(&agent, &task_id, &approval_id, decision)
        .await
    {
        Ok(()) => {}
        Err(ApprovalResolveError::NotFound | ApprovalResolveError::Withdrawn) => {
            return Err(ApiError::BadRequest {
                code: "approval_not_found",
                message: "approval request is no longer pending".to_string(),
            });
        }
        Err(ApprovalResolveError::ThreadMismatch) => {
            return Err(ApiError::BadRequest {
                code: "approval_task_mismatch",
                message: "approval request belongs to another thread".to_string(),
            });
        }
        Err(ApprovalResolveError::ResolutionMismatch) => {
            return Err(ApiError::BadRequest {
                code: "approval_resolution_mismatch",
                message: "approval decision does not match the pending request".to_string(),
            });
        }
        Err(ApprovalResolveError::Agent(error) | ApprovalResolveError::Unconfirmed(error)) => {
            return Err(error.into());
        }
    }

    Ok(Json(state.detail.read(&agent, &task_id, None).await?))
}

fn normalize_approval_decision(decision: &str) -> Result<ApprovalDecision, ApiError> {
    match decision {
        "allow" => Ok(ApprovalDecision::Allow),
        "allowForSession" => Ok(ApprovalDecision::AllowForSession),
        "cancel" => Ok(ApprovalDecision::Cancel),
        "allowAlways" => Ok(ApprovalDecision::AllowAlways),
        "deny" => Ok(ApprovalDecision::Deny),
        "denyAndStop" => Ok(ApprovalDecision::DenyAndStop),
        _ => Err(ApiError::BadRequest {
            code: "invalid_approval_decision",
            message: "approval decision is not supported".to_string(),
        }),
    }
}

pub(super) async fn require_codex_thread_connection(
    state: &TaskState,
) -> Result<CodexConnection, CodexThreadError> {
    state.detail.connection().await
}

/// Tell the runtime a connection failed, when the agent has one to lose.
/// A stop with nothing running to stop.
fn turn_missing(message: String) -> ApiError {
    ApiError::BadRequest {
        code: "task_turn_missing",
        message,
    }
}

async fn recover_agent_connection(state: &TaskState, agent: &TaskAgent, error: &AgentError) {
    state
        .task_runtime
        .recover_connection_error_for(agent, error)
        .await;
}

#[cfg(test)]
pub(super) fn managed_task_from_task_record(
    task: &TaskRecord,
    model: Option<String>,
    reasoning_effort: Option<String>,
    speed: &str,
) -> ManagedTask {
    let mut managed = ManagedTask::new(
        task.task_id.clone(),
        RunBy::Codex,
        Some(task_activity_ms(task)),
        model,
        reasoning_effort,
    );
    managed.speed = speed.to_string();
    managed.last_completed_at_ms = task.last_completed_ms;
    managed
}

pub(super) fn task_cwd(state: &TaskState, relative: Option<&str>) -> Result<String, ApiError> {
    let logical_path = normalize_logical_path(relative.unwrap_or(&state.default_cwd_path))?;
    let cwd = state.fs.absolute_directory_path(&logical_path)?;
    Ok(cwd.display().to_string())
}

pub(super) fn normalize_logical_path(path: &str) -> Result<String, ApiError> {
    let mut parts = Vec::new();
    for segment in path.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            return Err(ApiError::BadRequest {
                code: "invalid_task_cwd",
                message: "task cwd must stay inside the server root".to_string(),
            });
        }
        parts.push(segment);
    }
    Ok(parts.join("/"))
}

fn normalize_task_input(prompt: &str, image_count: usize) -> Result<&str, ApiError> {
    let prompt = prompt.trim();
    if prompt.is_empty() && image_count == 0 {
        return Err(ApiError::BadRequest {
            code: "empty_task_prompt",
            message: "task prompt or image cannot be empty".to_string(),
        });
    }
    if image_count > MAX_TASK_IMAGES {
        return Err(ApiError::BadRequest {
            code: "too_many_task_images",
            message: format!("a task turn can include at most {MAX_TASK_IMAGES} images"),
        });
    }
    Ok(prompt)
}

/// The directory the Task's agent works in: its managed worktree once that is
/// ready, otherwise the directory its conversation runs in.
pub(super) fn working_directory(
    managed_cwd: Option<&str>,
    snapshot: Option<&SessionSnapshot>,
) -> Result<String, ApiError> {
    if let Some(cwd) = managed_cwd {
        return Ok(cwd.to_string());
    }
    snapshot
        .and_then(|snapshot| snapshot.conversation.as_ref())
        .map(|conversation| conversation.cwd.clone())
        .filter(|cwd| !cwd.is_empty())
        .ok_or_else(|| ApiError::Conflict {
            code: "task_directory_unavailable",
            message: "the task's conversation is not open, so where its agent works is unknown; \
                      reopen the task and try again"
                .to_string(),
        })
}

/// The uploaded pictures a prompt shows its agent, each one of the raster
/// formats every agent reads.
fn prompt_images(
    root: &Path,
    working_directory: &str,
    image_paths: &[String],
) -> Result<Vec<PromptImage>, ApiError> {
    image_paths
        .iter()
        .map(|relative| {
            let path = uploaded_file(root, working_directory, relative)?;
            let media_type = raster_media_type(&path, relative)?;
            Ok(PromptImage {
                path: path.display().to_string(),
                media_type,
            })
        })
        .collect()
}

/// What the file's first bytes say it is. The browser judged by the name; the
/// agent is told what the bytes are.
fn raster_media_type(path: &Path, relative: &str) -> Result<&'static str, ApiError> {
    let unreadable =
        |error: std::io::Error| ApiError::Internal(format!("could not read {relative}: {error}"));
    let size = std::fs::metadata(path).map_err(unreadable)?.len();
    if size > MAX_IMAGE_BYTES {
        return Err(ApiError::BadRequest {
            code: "task_image_too_large",
            message: format!("task images must be at most {MAX_IMAGE_BYTES} bytes each"),
        });
    }

    let mut header = Vec::with_capacity(12);
    std::fs::File::open(path)
        .and_then(|file| file.take(12).read_to_end(&mut header))
        .map_err(unreadable)?;
    let header = header.as_slice();
    let media_type = if header.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if header.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if header.starts_with(b"GIF87a") || header.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if header.starts_with(b"RIFF") && header.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if header.get(4..8) == Some(b"ftyp")
        && matches!(header.get(8..12), Some(b"avif" | b"avis"))
    {
        Some("image/avif")
    } else {
        None
    };
    media_type.ok_or_else(|| ApiError::BadRequest {
        code: "invalid_task_image",
        message: format!("{relative} is not a PNG, JPEG, GIF, WebP, or AVIF image"),
    })
}

#[cfg(test)]
mod tests {
    use crate::task_store::RecentPrompt;

    use super::super::TaskListUpdate;
    use super::super::router;
    use super::super::store::{task_store_get, task_store_get_archived};
    use crate::agent::codex::{
        CodexReadiness, CodexReadinessReason, CodexReadinessState, CodexRuntimeEvent,
        CodexThreadClient, MockCodexResponse, decode_server_request,
    };
    use crate::app::tasks::active_list::ActiveTaskComposerSettings;
    use crate::app::tasks::push::PushService;
    use crate::app::tasks::runtime::{TaskRuntimeSignal, WorktreeContinuationStatus};
    use crate::git;
    use crate::task_store::{self, TaskProvider};
    use axum::body::Body;
    use serde_json::{Value as JsonValue, json};
    use std::time::Duration;
    use tokio::sync::broadcast;
    use tokio::time::timeout;
    use tower::ServiceExt;

    /// Decode a fixture the way the adapter decodes a real answer.
    use super::super::test_support::*;
    use super::*;
    use crate::{
        app::tasks::test_support::*,
        fs::RootedFs,
        task_store::{CheckoutAnchor, ManagedTask, RunBy},
    };

    async fn publish_permission_approval(
        state: &TaskState,
        client: &CodexThreadClient,
        thread_id: &str,
        request_id: i64,
    ) {
        let mut task_events = state.task_events.subscribe();
        state.task_runtime.spawn_test_bridge(client.clone(), 1);
        let request = decode_server_request(
            json!(request_id),
            "item/permissions/requestApproval",
            json!({
                "threadId": thread_id,
                "turnId": "turn-permission",
                "itemId": "item-permission",
                "cwd": "/workspace/project",
                "permissions": { "network": { "enabled": true } },
                "reason": "Fetch the remote release metadata",
                "startedAtMs": 1_750_000_000_000_i64
            }),
        )
        .unwrap();
        client.mock_publish_event(CodexRuntimeEvent::ServerRequest(request));

        let event = tokio::time::timeout(std::time::Duration::from_secs(1), task_events.recv())
            .await
            .expect("permission approval did not reach the Task runtime")
            .expect("Task event stream closed before permission approval")
            .event;
        assert_eq!(event.task_id, thread_id);
        assert_eq!(event.event_type, "approval_requested");
        assert_eq!(
            event.payload.as_ref().unwrap()["approvalId"],
            request_id.to_string()
        );
    }

    #[tokio::test]
    async fn canonical_readiness_blocks_task_creation_at_the_http_boundary() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let readiness = CodexReadiness::blocking(
            CodexReadinessState::UpdateRequired,
            CodexReadinessReason::VersionBelowMinimum,
            "Codex CLI 0.155.0 is older than the minimum supported version 0.155.1.",
            None,
        );
        state.task_runtime.set_test_readiness(readiness).await;

        let response = router(state)
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/tasks")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"titleSource":"must remain blocked"}"#))
                    .unwrap(),
            )
            .await
            .expect("Task creation response");

        assert_eq!(
            response.status(),
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        );
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .expect("Task creation error body");
        let body: JsonValue = serde_json::from_slice(&body).expect("Task creation error JSON");
        assert_eq!(body["error"]["code"], "codex_readiness_blocked");
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn failed_initial_history_never_publishes_or_claims_the_created_task() {
        let root = tempfile::tempdir().unwrap();
        let id = "thread-uninitialized";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/inject_items", json!({})),
            MockCodexResponse::ok("thread/start", created_thread(id, root.path())),
            MockCodexResponse::ok("thread/name/set", json!({})),
            MockCodexResponse::error(
                "thread/resume",
                CodexThreadError::ThreadUnavailable("missing rollout".into()),
            ),
            MockCodexResponse::ok("thread/delete", json!({})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let (_, mut updates) = state.task_list_events.subscribe();

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/tasks")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"titleSource":"Never publish this"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::BAD_GATEWAY);
        assert!(task_store_get(&state, id).await.unwrap().is_none());
        assert!(updates.try_recv().is_err());
        assert!(state.task_events.for_thread(id).is_empty());
        assert_eq!(state.task_sessions.diagnostics().await.request_leases, 0);
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            [
                "thread/start",
                "thread/name/set",
                "thread/inject_items",
                "thread/resume",
                "thread/delete"
            ]
        );
    }

    #[tokio::test]
    async fn failed_naming_persistence_never_publishes_or_claims_the_created_task() {
        let root = tempfile::tempdir().unwrap();
        let id = "thread-uninitialized";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/start", created_thread(id, root.path())),
            MockCodexResponse::ok("thread/name/set", json!({})),
            MockCodexResponse::error(
                "thread/inject_items",
                CodexThreadError::Protocol("could not persist instructions".into()),
            ),
            MockCodexResponse::ok("thread/delete", json!({})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let (_, mut updates) = state.task_list_events.subscribe();

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/tasks")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"titleSource":"Never publish this"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::BAD_GATEWAY);
        assert!(task_store_get(&state, id).await.unwrap().is_none());
        assert!(updates.try_recv().is_err());
        assert!(state.task_events.for_thread(id).is_empty());
        assert_eq!(state.task_sessions.diagnostics().await.request_leases, 0);
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            [
                "thread/start",
                "thread/name/set",
                "thread/inject_items",
                "thread/delete"
            ]
        );
    }

    #[tokio::test]
    async fn local_ledger_failure_rolls_back_a_new_thread_before_caffold_claims_it() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-section-setup-failure";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/inject_items", json!({})),
            MockCodexResponse::ok(
                "thread/start",
                json!({
                    "thread": {
                        "id": thread_id,
                        "preview": "Section setup rollback",
                        "status": { "type": "idle" },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 1.0,
                        "turns": []
                    }
                }),
            ),
            MockCodexResponse::ok("thread/resume", initial_history(thread_id, root.path())),
            MockCodexResponse::ok_for(
                "thread/name/set",
                json!({
                    "threadId": thread_id,
                    "name": "[REQ] Must not become managed",
                }),
                json!({}),
            ),
            MockCodexResponse::ok("thread/archive", json!({})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new(thread_id, RunBy::Codex, Some(1), None, None),
                1,
            )
            .unwrap();
        state.task_store.archive(thread_id, 2).unwrap().unwrap();

        let result = create_task(
            State(state.clone()),
            Json(CreateTaskRequest {
                provider: None,
                title_source: "Must not become managed".to_string(),
                cwd: None,
                model: None,
                effort: None,
                speed: NORMAL_SPEED.to_string(),
                permission_mode: None,
            }),
        )
        .await;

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
            [
                "thread/start",
                "thread/name/set",
                "thread/inject_items",
                "thread/resume",
                "thread/archive"
            ]
        );
    }

    #[tokio::test]
    async fn a_disconnected_creator_finishes_initialization_before_publishing_the_task() {
        let root = tempfile::tempdir().unwrap();
        let id = "thread-disconnected-creator";
        let (initializing, release) =
            MockCodexResponse::gated_ok("thread/resume", initial_history(id, root.path()));
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/inject_items", json!({})),
            MockCodexResponse::ok("thread/start", created_thread(id, root.path())),
            MockCodexResponse::ok("thread/name/set", json!({})),
            initializing,
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let (_, mut updates) = state.task_list_events.subscribe();

        let request = tokio::spawn(
            router(state.clone()).oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/tasks")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"titleSource":"Complete the submitted creation"}"#,
                    ))
                    .unwrap(),
            ),
        );
        wait_for_mock_method(&client, "thread/resume").await;
        assert!(task_store_get(&state, id).await.unwrap().is_none());
        assert!(updates.try_recv().is_err());
        request.abort();
        assert!(request.await.unwrap_err().is_cancelled());
        assert_eq!(state.task_sessions.diagnostics().await.request_leases, 1);

        release.send(()).unwrap();
        state.task_sessions.lapse_retention(id).await;
        wait_for_mock_method(&client, "thread/unsubscribe").await;
        assert!(task_store_get(&state, id).await.unwrap().is_some());
        assert!(updates.try_recv().is_ok());
        let diagnostics = state.task_sessions.diagnostics().await;
        assert_eq!(diagnostics.request_leases, 0);
        assert_eq!(diagnostics.runtime_leases, 0);
        assert!(state.task_events.for_thread(id).is_empty());
    }

    #[tokio::test]
    async fn create_only_accepts_an_empty_title_source_and_returns_zero_turns() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-empty-create-only";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/inject_items", json!({})),
            MockCodexResponse::ok("thread/start", created_thread(thread_id, root.path())),
            MockCodexResponse::ok("thread/name/set", json!({})),
            MockCodexResponse::ok("thread/resume", initial_history(thread_id, root.path())),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let response = create_task(
            State(state.clone()),
            Json(CreateTaskRequest {
                provider: None,
                title_source: String::new(),
                cwd: None,
                model: None,
                effort: None,
                speed: NORMAL_SPEED.to_string(),
                permission_mode: None,
            }),
        )
        .await
        .expect("create-only request succeeds");

        state.task_sessions.lapse_retention(thread_id).await;
        wait_for_mock_method(&client, "thread/unsubscribe").await;
        let created = response.0;
        let task = created.detail.task.expect("created Task");
        assert_eq!(task.task_id, thread_id);
        assert_eq!(task.title, "Thread thread-e");
        assert!(task.active_turn.is_none());
        assert!(created.detail.events.is_empty());
        assert!(state.task_events.for_thread(thread_id).is_empty());
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            [
                "thread/start",
                "thread/name/set",
                "thread/inject_items",
                "thread/resume",
                "thread/unsubscribe"
            ]
        );
    }

    #[tokio::test]
    async fn created_task_uses_the_ordinary_prompt_contract_for_its_first_message() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-explicit-permission";
        let mut responses = vec![
            MockCodexResponse::ok("thread/inject_items", json!({})),
            MockCodexResponse::ok(
                "thread/start",
                json!({
                "thread": {
                    "id": thread_id,
                    "preview": "Explicit permission regression",
                    "status": { "type": "idle" },
                    "cwd": root.path().display().to_string(),
                    "createdAt": 1.0,
                    "updatedAt": 1.0,
                    "turns": []
                },
                "approvalPolicy": "on-request",
                "approvalsReviewer": "user",
                "activePermissionProfile": {
                    "id": ":workspace"
                }
                }),
            ),
            MockCodexResponse::ok("thread/resume", initial_history(thread_id, root.path())),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
            MockCodexResponse::ok("thread/resume", initial_history(thread_id, root.path())),
        ];
        responses.push(MockCodexResponse::ok_for(
            "thread/name/set",
            json!({
                "threadId": thread_id,
                "name": "[REQ] Use the selected approval mode",
            }),
            json!({}),
        ));
        responses.push(MockCodexResponse::ok(
            "turn/start",
            json!({
                "turn": {
                    "id": "turn-explicit-permission",
                    "items": [],
                    "status": "inProgress"
                }
            }),
        ));
        let client = CodexThreadClient::mock(responses);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let creation = create_task(
            State(state.clone()),
            Json(CreateTaskRequest {
                provider: None,
                title_source: "Use the selected approval mode".to_string(),
                cwd: None,
                model: None,
                effort: None,
                speed: NORMAL_SPEED.to_string(),
                permission_mode: Some("approveForMe".to_string()),
            }),
        )
        .await
        .expect("task creation succeeds");

        state.task_sessions.lapse_retention(thread_id).await;
        wait_for_mock_method(&client, "thread/unsubscribe").await;
        let detail = &creation.0.detail;
        assert_eq!(detail.permission_mode, Some("approveForMe".to_string()));
        assert_eq!(
            detail.task.as_ref().map(|task| task.title.as_str()),
            Some("[REQ] Use the selected approval mode")
        );
        assert!(detail.task.as_ref().unwrap().active_turn.is_none());
        assert!(detail.events.is_empty());
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            [
                "thread/start",
                "thread/name/set",
                "thread/inject_items",
                "thread/resume",
                "thread/unsubscribe"
            ]
        );
        assert!(
            !state
                .task_sessions
                .snapshot(thread_id)
                .await
                .expect("created session")
                .runtime_lease
        );

        wait_for_mock_method(&client, "thread/unsubscribe").await;
        let observed_after_creation_ms = now_ms();
        let response = task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Use the selected approval mode".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: Some("approveForMe".to_string()),
                active_turn_id: None,
            }),
        )
        .await
        .expect("ordinary prompt accepts the first message");

        assert_eq!(response.0.task_id, thread_id);
        assert_eq!(&response.0.turn_id, "turn-explicit-permission");
        let requests = client.mock_requests().await;
        let requested_user_message_id = requests
            .iter()
            .find(|(method, _)| method == "turn/start")
            .and_then(|(_, request)| request["clientUserMessageId"].as_str())
            .expect("the adapter identifies the submitted user message");
        assert_eq!(
            response.0.user_message_id,
            requested_user_message_id.to_string()
        );
        let accepted = state
            .task_events
            .for_thread(thread_id)
            .into_iter()
            .find(|event| {
                event
                    .payload
                    .as_ref()
                    .and_then(|payload| payload["itemId"].as_str())
                    == Some(requested_user_message_id)
            })
            .expect("ordinary prompt publishes the accepted user message");
        assert!(accepted.position.anchor_ms >= observed_after_creation_ms);
        assert_eq!(requests[0].0, "thread/start");
        assert_eq!(requests[0].1["serviceTier"], "default");
        assert_eq!(requests[0].1["approvalsReviewer"], "auto_review");
        assert!(requests[0].1.get("developerInstructions").is_none());
        assert_eq!(requests[0].1.get("dynamicTools"), None);
        let naming = requests
            .iter()
            .find(|(method, _)| method == "thread/inject_items")
            .unwrap();
        assert_eq!(naming.1["items"][0]["role"], "developer");
        assert!(
            naming.1["items"][0]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("newly created Caffold task")
        );
        let prompt = requests
            .iter()
            .find(|(method, _)| method == "turn/start")
            .unwrap();
        assert_eq!(prompt.1["approvalsReviewer"], "auto_review");
    }

    fn initial_history(thread_id: &str, cwd: &std::path::Path) -> JsonValue {
        let mut response = created_thread(thread_id, cwd);
        response["cwd"] = json!(cwd.display().to_string());
        response["initialTurnsPage"] =
            json!({"data": [], "nextCursor": null, "backwardsCursor": null});
        response
    }

    /// The empty thread a creation answers with.
    fn created_thread(thread_id: &str, cwd: &std::path::Path) -> JsonValue {
        json!({
            "thread": {
                "id": thread_id,
                "preview": "Read the planner",
                "status": { "type": "idle" },
                "cwd": cwd.display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 1.0,
                "turns": []
            }
        })
    }

    #[tokio::test]
    async fn empty_task_survives_runtime_replacement_before_its_first_prompt() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-first-turn-pending";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/inject_items", json!({})),
            MockCodexResponse::ok("thread/start", created_thread(thread_id, root.path())),
            MockCodexResponse::ok("thread/resume", initial_history(thread_id, root.path())),
            MockCodexResponse::ok_for(
                "thread/name/set",
                json!({ "threadId": thread_id, "name": "[REQ] Read the planner" }),
                json!({}),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let response = create_task(
            State(state.clone()),
            Json(CreateTaskRequest {
                provider: None,
                title_source: "Read the planner".to_string(),
                cwd: None,
                model: None,
                effort: None,
                speed: NORMAL_SPEED.to_string(),
                permission_mode: None,
            }),
        )
        .await
        .expect("task creation succeeds");

        // The Task is already the durable unit: named, claimed at the top of
        // its Section, and carrying no submitted message or turn.
        assert_eq!(response.0.detail.task_id, thread_id);
        let task = response
            .0
            .detail
            .task
            .as_ref()
            .expect("created Task record");
        assert_eq!(task.title, "[REQ] Read the planner");
        assert!(task.active_turn.is_none());
        // The Active list takes its own row, which a Task this new cannot mark
        // as running in a worktree Caffold made.
        assert_eq!(response.0.active_task.task_id, thread_id);
        assert_eq!(response.0.active_task.title, "[REQ] Read the planner");
        assert!(!response.0.active_task.worktree);
        assert!(
            response
                .0
                .detail
                .events
                .iter()
                .all(|event| event.event_type != "user_message")
        );
        assert!(
            task_store_get(&state, thread_id).await.unwrap().is_some(),
            "the claimed Task is stored before its first turn begins"
        );

        let affected = state
            .task_sessions
            .codex_connection_lost(1, "backend replaced".to_string())
            .await;
        assert_eq!(affected, [thread_id]);
        assert!(state.task_events.for_thread(thread_id).is_empty());
        assert_eq!(
            state
                .task_store
                .read(|tables| tables.active_managed_tasks())
                .unwrap()
                .into_iter()
                .filter(|thread| thread.task_id == thread_id)
                .count(),
            1
        );

        let replacement = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(thread_id, root.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({
                    "turn": { "id": "turn-after-replacement", "items": [], "status": "inProgress" }
                }),
            ),
        ]);
        state
            .task_runtime
            .install_test_client(2, replacement.clone())
            .await;
        let prompt = task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Read the planner".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .expect("the replacement runtime accepts the ordinary first prompt");
        assert_eq!(&prompt.0.turn_id, "turn-after-replacement");
        assert_eq!(
            replacement
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/resume", "turn/start"]
        );
    }

    #[tokio::test]
    async fn late_prompt_acceptance_preserves_the_turn_start_time_in_task_detail() {
        use super::http_calls::{call, post};
        use crate::agent::codex::decode_notification;
        use axum::http::{Request, StatusCode};

        let root = tempfile::tempdir().unwrap();
        let id = "thread-turn-clock";
        let mut history = initial_history(id, root.path());
        history["initialTurnsPage"]["data"] = json!([{
            "id": "previous", "status": "completed", "startedAt": 1, "completedAt": 2
        }]);
        let (start, release) = MockCodexResponse::gated_ok(
            "turn/start",
            json!({"turn": {"id": "current", "status": "inProgress", "startedAt": null}}),
        );
        let client =
            CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/resume", history), start]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, root.path()).await;
        state.task_runtime.spawn_test_bridge(client.clone(), 1);

        let app = router(state.clone());
        let prompt = tokio::spawn(app.clone().oneshot(post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Continue"}),
        )));
        wait_for_mock_method(&client, "turn/start").await;

        let mut events = state.task_events.subscribe();
        let active = decode_notification(
            "thread/status/changed",
            json!({
                "threadId": id, "status": {"type": "active", "activeFlags": []}
            }),
        )
        .unwrap();
        client.mock_publish_event(CodexRuntimeEvent::Notification(active));
        let started = decode_notification(
            "turn/started",
            json!({
                "threadId": id, "turn": {"id": "current", "status": "inProgress", "startedAt": 3}
            }),
        )
        .unwrap();
        client.mock_publish_event(CodexRuntimeEvent::Notification(started));
        timeout(Duration::from_secs(5), async {
            while events.recv().await.unwrap().event.event_type != "turn_started" {}
        })
        .await
        .expect("the session processed the start notification before prompt acceptance");

        release.send(()).unwrap();
        assert_eq!(prompt.await.unwrap().unwrap().status(), StatusCode::OK);

        let (status, detail) = call(
            &app,
            Request::get(format!("/api/tasks/{id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            detail["task"]["activeTurn"],
            json!({"id": "current", "startedAtMs": 3000})
        );
    }

    #[tokio::test]
    async fn cancelling_the_http_prompt_keeps_ownership_until_provider_acceptance() {
        let root = tempfile::tempdir().unwrap();
        let id = "thread-cancelled-http";
        let (start, release) = MockCodexResponse::gated_ok(
            "turn/start",
            json!({
                "turn":{"id":"turn-accepted", "status":"inProgress", "items":[]}
            }),
        );
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", initial_history(id, root.path())),
            start,
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(ManagedTask::new(id, RunBy::Codex, Some(1), None, None), 1)
            .unwrap();

        let request = tokio::spawn(
            router(state.clone()).oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri(format!("/api/tasks/{id}/prompts"))
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"prompt":"Accepted despite a lost HTTP response"}"#,
                    ))
                    .unwrap(),
            ),
        );
        wait_for_mock_method(&client, "turn/start").await;
        request.abort();
        assert!(request.await.unwrap_err().is_cancelled());
        assert_eq!(state.task_sessions.diagnostics().await.request_leases, 1);

        release.send(()).unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            while state.task_sessions.diagnostics().await.request_leases != 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the completed command releases its request ownership");
        assert_eq!(state.task_sessions.diagnostics().await.runtime_leases, 1);
        assert_eq!(
            state
                .task_sessions
                .snapshot(id)
                .await
                .unwrap()
                .active_turn_id
                .as_deref(),
            Some("turn-accepted")
        );
        assert!(!state.task_events.for_thread(id).is_empty());
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume", "turn/start"]
        );
    }

    #[tokio::test]
    async fn a_prompt_to_an_archived_task_is_refused_as_archived_before_calling_codex() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-archived-prompt";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state.task_store.archive(thread_id, 2).unwrap().unwrap();

        let error = task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Is anyone there?".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .unwrap_err();

        assert!(matches!(
            error,
            ApiError::Conflict {
                code: "task_archived",
                ..
            }
        ));

        let invalid = task_prompt(
            State(state),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: String::new(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .unwrap_err();
        assert!(matches!(
            invalid,
            ApiError::Conflict {
                code: "task_archived",
                ..
            }
        ));
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn task_prompt_rejects_an_unavailable_ready_worktree_before_calling_codex() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-missing-ready-worktree";
        initialize_git_repository(root.path());
        let repository = git::managed_repository(root.path()).unwrap();
        let missing = root.path().join("managed/missing-worktree");
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .create_worktree(ManagedWorktree {
                worktree_id: "worktree-missing".to_string(),
                task_id: Some(thread_id.to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: missing.display().to_string(),
                state: ManagedWorktreeState::Ready,
                checkout_anchor: None,
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();

        let error = task_prompt(
            State(state),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Do not start in a missing directory".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .unwrap_err();

        assert!(matches!(
            error,
            ApiError::BadRequest {
                code: "managed_worktree_unavailable",
                message,
            } if message.contains(&missing.display().to_string())
        ));
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn task_prompt_blocks_a_transfer_that_requires_manual_recovery() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-recovery-required";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .create_worktree(ManagedWorktree {
                worktree_id: "worktree-recovery".to_string(),
                task_id: Some(thread_id.to_string()),
                repository_git_dir: root.path().join(".git").display().to_string(),
                worktree_path: root.path().join("managed/recovery").display().to_string(),
                state: ManagedWorktreeState::RecoveryRequired,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "caffold/recovery".to_string(),
                    head_sha: "deadbeef".to_string(),
                }),
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();

        let error = task_prompt(
            State(state),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Do not lose my work".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .unwrap_err();

        assert!(matches!(
            error,
            ApiError::BadRequest {
                code: "worktree_transfer_recovery_required",
                ..
            }
        ));
        assert!(client.mock_requests().await.is_empty());
    }

    #[test]
    fn task_input_needs_words_or_an_image() {
        assert!(matches!(
            normalize_task_input("   ", 0),
            Err(ApiError::BadRequest {
                code: "empty_task_prompt",
                ..
            })
        ));
    }

    #[test]
    fn task_input_limits_image_count() {
        assert!(normalize_task_input("inspect", MAX_TASK_IMAGES).is_ok());
        assert!(matches!(
            normalize_task_input("inspect", MAX_TASK_IMAGES + 1),
            Err(ApiError::BadRequest {
                code: "too_many_task_images",
                ..
            })
        ));
    }

    #[test]
    fn task_input_trims_text_and_accepts_an_image_without_text() {
        assert_eq!(
            normalize_task_input("  inspect this  ", 1).unwrap(),
            "inspect this"
        );
        assert_eq!(normalize_task_input("", 1).unwrap(), "");
    }

    #[tokio::test]
    async fn task_prompt_does_not_steer_the_isolation_turn_in_the_old_checkout() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-isolation-finishing";
        let managed_cwd = root
            .path()
            .canonicalize()
            .unwrap()
            .join(".caffold-test/worktrees/13f5b3f8-0020-4fe6-a86e-1d060748334f");
        initialize_git_repository(root.path());
        let checkout =
            git::create_attached_worktree(root.path(), &managed_cwd, "caffold/review", None)
                .unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "thread": {
                    "id": thread_id,
                    "preview": "Isolation finishing",
                    "status": { "type": "active", "activeFlags": [] },
                    "cwd": root.path().display().to_string(),
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": []
                },
                "cwd": root.path().display().to_string(),
                "initialTurnsPage": {
                    "data": [{
                        "id": "turn-isolation",
                        "items": [],
                        "status": "inProgress"
                    }],
                    "nextCursor": null,
                    "backwardsCursor": null
                }
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .create_worktree(ManagedWorktree {
                worktree_id: "13f5b3f8-0020-4fe6-a86e-1d060748334f".to_string(),
                task_id: Some(thread_id.to_string()),
                repository_git_dir: checkout.common_dir.display().to_string(),
                worktree_path: managed_cwd.display().to_string(),
                state: ManagedWorktreeState::Ready,
                checkout_anchor: None,
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();

        let error = task_prompt(
            State(state),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Do not steer the old turn".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: Some("turn-isolation".to_string()),
            }),
        )
        .await
        .unwrap_err();

        assert!(matches!(
            error,
            ApiError::BadRequest {
                code: "worktree_transfer_finishing",
                ..
            }
        ));
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume"]
        );
    }

    #[tokio::test]
    async fn task_prompt_steers_a_managed_turn_after_server_restart_with_stale_thread_cwd() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-restarted-managed-turn";
        let turn_id = "turn-after-isolation";
        let managed_cwd = root
            .path()
            .canonicalize()
            .unwrap()
            .join(".caffold-test/worktrees/13f5b3f8-0020-4fe6-a86e-1d060748334f");
        initialize_git_repository(root.path());
        let checkout =
            git::create_attached_worktree(root.path(), &managed_cwd, "caffold/review", None)
                .unwrap();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "thread": {
                        "id": thread_id,
                        "preview": "Managed turn survived a server restart",
                        "status": { "type": "active", "activeFlags": [] },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 3.0,
                        "turns": []
                    },
                    "cwd": managed_cwd.display().to_string(),
                    "initialTurnsPage": {
                        "data": [{
                            "id": turn_id,
                            "items": [],
                            "status": "inProgress",
                            "startedAt": 3.0
                        }],
                        "nextCursor": null,
                        "backwardsCursor": null
                    }
                }),
            ),
            MockCodexResponse::ok("turn/steer", json!({ "turnId": turn_id })),
        ]);
        // A fresh TaskState models the empty in-memory session state after the
        // Caffold server restarts. The canonical thread cwd remains the source
        // checkout even though this active turn started in the managed worktree.
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .create_worktree(ManagedWorktree {
                worktree_id: "13f5b3f8-0020-4fe6-a86e-1d060748334f".to_string(),
                task_id: Some(thread_id.to_string()),
                repository_git_dir: checkout.common_dir.display().to_string(),
                worktree_path: managed_cwd.display().to_string(),
                state: ManagedWorktreeState::Ready,
                checkout_anchor: None,
                created_at_ms: 2_000,
                updated_at_ms: 2_000,
            })
            .unwrap();

        let response = task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Steer the managed turn after restart".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: Some(turn_id.to_string()),
            }),
        )
        .await
        .expect("post-restart managed turn remains steerable");

        assert!(response.0.steered);
        let snapshot = state.task_sessions.snapshot(thread_id).await.unwrap();
        assert_eq!(snapshot.active_turn_id.as_deref(), Some(turn_id));
        assert_eq!(
            snapshot.active_turn_cwd.as_deref(),
            Some(managed_cwd.to_str().unwrap()),
            "restart recovery uses the app-server runtime cwd instead of stale thread metadata"
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume", "turn/steer"]
        );
    }

    /// The Task state viewers were told about for one Task, of what the
    /// runtime has signalled so far.
    fn announced_task_state(
        signals: &mut broadcast::Receiver<TaskRuntimeSignal>,
        thread_id: &str,
    ) -> Option<Box<SessionSnapshot>> {
        while let Ok(signal) = signals.try_recv() {
            if let TaskRuntimeSignal::TaskStateChanged {
                thread_id: signalled,
                snapshot,
            } = signal
                && signalled == thread_id
            {
                return Some(snapshot);
            }
        }
        None
    }

    #[tokio::test]
    async fn task_prompt_continues_after_isolation_using_the_same_task_and_workspace() {
        let root = tempfile::tempdir().unwrap();
        initialize_git_repository(root.path());
        let id = "thread-worktree-continuation";
        let source = root.path().canonicalize().unwrap();
        let (start, confirm_start) = MockCodexResponse::gated_ok(
            "turn/start",
            json!({"turn": {"id": "prepare", "status": "inProgress"}}),
        );
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(id, &source)),
            start,
            MockCodexResponse::ok("thread/read", resumed_task(id, &source)),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn": {"id": "write-plan", "status": "inProgress"}}),
            ),
        ]);
        let mut state =
            task_state_with_codex_client(RootedFs::new(&source).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, &source).await;
        state
            .task_store
            .upsert_push_installation(subscribed_installation(), 1_000)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(state.task_store.clone());
        state.task_runtime = state.task_runtime.with_push_service(push);
        state.task_runtime.spawn_test_bridge(client.clone(), 1);

        let first_prompt = tokio::spawn(task_prompt_owned(
            state.clone(),
            id.to_owned(),
            TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Create a worktree and write the plan there.".into(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.into()),
                permission_mode: None,
                active_turn_id: None,
            },
        ));
        wait_for_mock_method(&client, "turn/start").await;

        let mut isolation = std::pin::pin!(state.task_runtime.execute_mcp_tool(
            id,
            "isolate_current_task",
            json!({"continueWith": "Write the plan."}),
        ));
        // Receive the tool while the provider's turn receipt is still held.
        assert!(futures_util::poll!(&mut isolation).is_pending());
        confirm_start.send(()).unwrap();
        let accepted = first_prompt.await.unwrap().unwrap();
        assert_eq!(accepted.0.turn_id, "prepare");
        let answer = isolation.await.unwrap();
        assert!(answer.contains("automatically submit"), "{answer}");
        let worktree = state.task_store.worktree_for_task(id).unwrap().unwrap();
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .filter(|(method, _)| method == "turn/start")
                .count(),
            1
        );

        let mut events = state.task_runtime.subscribe();
        complete_turn(&client, id, "prepare");
        wait_for_mock_method_count(&client, "turn/start", 2).await;
        timeout(Duration::from_secs(5), async {
            while matches!(
                state.task_runtime.worktree_continuation_status(id),
                Some(WorktreeContinuationStatus::Pending)
            ) {
                events.recv().await.unwrap();
            }
        })
        .await
        .expect("automatic submission settled");
        assert!(
            state
                .task_runtime
                .worktree_continuation_status(id)
                .is_none()
        );
        assert!(deliveries.try_recv().is_err());

        complete_turn(&client, id, "write-plan");
        let delivery = timeout(Duration::from_secs(5), deliveries.recv())
            .await
            .unwrap()
            .unwrap();
        let payload: JsonValue = serde_json::from_slice(&delivery.payload).unwrap();
        assert_eq!(payload["turnId"], "write-plan");
        assert_eq!(payload["status"], "completed");
        assert!(deliveries.try_recv().is_err());

        let requests = client.mock_requests().await;
        let automatic = requests
            .iter()
            .filter(|(method, _)| method == "turn/start")
            .nth(1)
            .unwrap();
        assert_eq!(automatic.1["threadId"], id);
        assert_eq!(automatic.1["cwd"], worktree.worktree_path);
        assert_eq!(
            automatic.1["runtimeWorkspaceRoots"],
            json!([worktree.worktree_path])
        );
        let text = automatic.1["input"][0]["text"].as_str().unwrap();
        assert_eq!(
            text,
            r#"```caffold
type = "worktree-continuation"
instruction = "Caffold moved this Task into its managed worktree. Continue the request below in this directory."
```

Write the plan."#
        );
        assert_eq!(
            state.task_store.recent_prompts(id).unwrap(),
            vec![RecentPrompt {
                turn_id: "prepare".into(),
                prompt: "Create a worktree and write the plan there.".into(),
            }]
        );
    }

    #[tokio::test]
    async fn task_steering_preserves_a_worktree_follow_up_until_the_composer_supersedes_it() {
        use super::http_calls::{call, post};
        use crate::agent::{SessionEvent, SessionEventKind, ThreadStatus};

        let root = tempfile::tempdir().unwrap();
        initialize_git_repository(root.path());
        let task = "worker";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(task, root.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"prepare","status":"inProgress"}}),
            ),
            MockCodexResponse::ok("thread/read", resumed_task(task, root.path())),
            MockCodexResponse::ok("turn/steer", json!({"turnId":"prepare"})),
            MockCodexResponse::ok("turn/steer", json!({"turnId":"prepare"})),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, task, root.path()).await;
        manage_test_thread(&state, "caller", root.path()).await;
        state
            .lifecycle
            .isolate_current_task(
                root.path().into(),
                task.into(),
                "Worker".into(),
                None,
                None,
                false,
            )
            .await
            .unwrap();

        let app = router(state.clone());
        let path = "/api/tasks/worker/prompts";
        let (_, accepted) = call(
            &app,
            post(
                path,
                json!({"prompt":"Prepare the worktree and then write the plan."}),
            ),
        )
        .await;
        assert_eq!(accepted["turnId"], "prepare");

        state
            .task_sessions
            .apply_session_event_with_outcome(
                1,
                &SessionEvent {
                    thread_id: task.into(),
                    kind: SessionEventKind::StatusChanged {
                        status: ThreadStatus::Active {
                            active_flags: vec![],
                        },
                    },
                },
            )
            .await;
        let runtime = &state.task_runtime;
        runtime
            .execute_mcp_tool(
                task,
                "isolate_current_task",
                json!({"continueWith":"Write the plan."}),
            )
            .await
            .unwrap();

        let update = runtime
            .execute_mcp_tool(
                "caller",
                "send_task_prompt",
                json!({
                    "taskId":task, "prompt":"Include the release date."
                }),
            )
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<JsonValue>(&update).unwrap()["steered"],
            true
        );
        assert!(matches!(
            runtime.worktree_continuation_status(task),
            Some(WorktreeContinuationStatus::Pending)
        ));

        let (_, manual) = call(
            &app,
            post(path, json!({"prompt":"Change the plan before continuing."})),
        )
        .await;
        assert_eq!(manual["steered"], true);
        assert!(runtime.worktree_continuation_status(task).is_none());
    }

    #[tokio::test]
    async fn task_prompt_keeps_github_setup_only_even_when_the_agent_asks_to_continue() {
        let root = tempfile::tempdir().unwrap();
        initialize_git_repository(root.path());
        let id = "thread-github-worktree-setup";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(id, root.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn": {"id": "setup", "status": "inProgress"}}),
            ),
            MockCodexResponse::ok("thread/read", resumed_task(id, root.path())),
        ]);
        let mut state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, root.path()).await;
        state
            .task_store
            .upsert_push_installation(subscribed_installation(), 1_000)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(state.task_store.clone());
        state.task_runtime = state.task_runtime.with_push_service(push);
        state.task_runtime.spawn_test_bridge(client.clone(), 1);

        let accepted = task_prompt_owned(
            state.clone(),
            id.into(),
            TaskPromptRequest {
                workspace_id: None,
                setup_only: true,
                prompt: "Prepare the issue worktree.".into(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.into()),
                permission_mode: None,
                active_turn_id: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(accepted.0.turn_id, "setup");

        let error = state
            .task_runtime
            .execute_mcp_tool(
                id,
                "isolate_current_task",
                json!({"continueWith": "Implement the issue."}),
            )
            .await
            .unwrap_err();
        assert!(error.contains("setup only"), "{error}");
        assert!(state.task_store.worktree_for_task(id).unwrap().is_none());
        assert_eq!(client.mock_requests().await.len(), 2);

        state
            .task_runtime
            .execute_mcp_tool(id, "isolate_current_task", json!({}))
            .await
            .unwrap();

        complete_turn(&client, id, "setup");
        let delivery = timeout(Duration::from_secs(5), deliveries.recv())
            .await
            .unwrap()
            .unwrap();
        let payload: JsonValue = serde_json::from_slice(&delivery.payload).unwrap();
        assert_eq!(payload["turnId"], "setup");
        assert_eq!(payload["status"], "completed");
        assert!(deliveries.try_recv().is_err());
    }

    #[tokio::test]
    async fn delegated_worktree_continuation_runs_once_after_the_originating_turn_ends_during_preparation()
     {
        let root = tempfile::tempdir().unwrap();
        initialize_git_repository(root.path());
        let id = "thread-worktree-completion-race";
        let (read, finish_read) =
            MockCodexResponse::gated_ok("thread/read", resumed_task(id, root.path()));
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(id, root.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn": {"id": "prepare", "status": "inProgress"}}),
            ),
            read,
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn": {"id": "write-plan", "status": "inProgress"}}),
            ),
        ]);
        let mut state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, id, root.path()).await;
        state
            .task_store
            .upsert_push_installation(subscribed_installation(), 1_000)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(state.task_store.clone());
        state.task_runtime = state.task_runtime.with_push_service(push);
        state.task_runtime.spawn_test_bridge(client.clone(), 1);
        manage_test_thread(&state, "caller", root.path()).await;

        let accepted = state
            .task_runtime
            .execute_mcp_tool(
                "caller",
                "send_task_prompt",
                json!({"taskId":id, "prompt":"Prepare a worktree and write a plan."}),
            )
            .await
            .unwrap();
        let accepted: JsonValue = serde_json::from_str(&accepted).unwrap();
        assert_eq!(accepted["turnId"], "prepare");
        assert_eq!(accepted["steered"], false);
        assert!(state.task_store.recent_prompts(id).unwrap().is_empty());

        let runtime = state.task_runtime.clone();
        let mut signals = runtime.subscribe();
        let isolation = tokio::spawn(async move {
            runtime
                .execute_mcp_tool(
                    id,
                    "isolate_current_task",
                    json!({"continueWith": "Write the plan."}),
                )
                .await
        });
        wait_for_mock_method(&client, "thread/read").await;
        complete_turn(&client, id, "prepare");
        timeout(Duration::from_secs(5), async {
            while !matches!(signals.recv().await.unwrap(), TaskRuntimeSignal::SessionChanged { thread_id, snapshot }
                if thread_id == id && snapshot.active_turn_id.is_none())
            {}
        }).await.expect("observe the original turn's end before Git preparation");
        assert!(state.task_store.worktree_for_task(id).unwrap().is_none());
        assert!(deliveries.try_recv().is_err());

        finish_read.send(()).unwrap();
        assert!(
            isolation
                .await
                .unwrap()
                .unwrap()
                .contains("automatically submit")
        );
        wait_for_mock_method_count(&client, "turn/start", 2).await;
        assert!(deliveries.try_recv().is_err());
        let worktree = state.task_store.worktree_for_task(id).unwrap().unwrap();
        let requests = client.mock_requests().await;
        let automatic = requests
            .iter()
            .filter(|(method, _)| method == "turn/start")
            .nth(1)
            .unwrap();
        assert_eq!(automatic.1["cwd"], worktree.worktree_path);
        assert!(
            automatic.1["input"][0]["text"]
                .as_str()
                .unwrap()
                .ends_with("Write the plan.")
        );
        assert_eq!(
            requests
                .iter()
                .filter(|(method, _)| method == "turn/start")
                .count(),
            2
        );
    }

    fn complete_turn(client: &CodexThreadClient, task: &str, turn: &str) {
        use crate::agent::codex::decode_notification;
        let idle = decode_notification(
            "thread/status/changed",
            json!({"threadId": task, "status": {"type": "idle"}}),
        )
        .unwrap();
        client.mock_publish_event(CodexRuntimeEvent::Notification(idle));
        let ended = decode_notification(
            "turn/completed",
            json!({"threadId": task, "turn": {"id": turn, "status": "completed"}}),
        )
        .unwrap();
        client.mock_publish_event(CodexRuntimeEvent::Notification(ended));
    }

    #[tokio::test]
    async fn task_prompt_continues_the_same_thread_after_a_ready_branch_switch_without_writes() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-managed-follow-up";
        let managed_cwd = root
            .path()
            .canonicalize()
            .unwrap()
            .join(".caffold-test/worktrees/13f5b3f8-0020-4fe6-a86e-1d060748334f");
        initialize_git_repository(root.path());
        let checkout =
            git::create_attached_worktree(root.path(), &managed_cwd, "caffold/review", None)
                .unwrap();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(thread_id, root.path())),
            MockCodexResponse::ok("model/list", current_model_list_response()),
            MockCodexResponse::ok(
                "turn/start",
                json!({
                    "turn": {
                        "id": "turn-managed-follow-up",
                        "items": [],
                        "status": "inProgress"
                    }
                }),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .create_worktree(ManagedWorktree {
                worktree_id: "13f5b3f8-0020-4fe6-a86e-1d060748334f".to_string(),
                task_id: Some(thread_id.to_string()),
                repository_git_dir: checkout.common_dir.display().to_string(),
                worktree_path: managed_cwd.display().to_string(),
                state: ManagedWorktreeState::Ready,
                checkout_anchor: None,
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();

        let stored_before = state
            .task_store
            .worktree("13f5b3f8-0020-4fe6-a86e-1d060748334f")
            .unwrap()
            .unwrap();
        let switched = std::process::Command::new("git")
            .arg("-C")
            .arg(&managed_cwd)
            .args(["switch", "-c", "review/next"])
            .output()
            .unwrap();
        assert!(
            switched.status.success(),
            "{}",
            String::from_utf8_lossy(&switched.stderr)
        );

        let response = task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Review the issue now".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .expect("managed follow-up prompt succeeds");

        assert!(!response.0.steered);
        let requests = client.mock_requests().await;
        let turn_start = requests.last().unwrap();
        assert_eq!(turn_start.0, "turn/start");
        assert_eq!(turn_start.1["threadId"], thread_id);
        assert_eq!(turn_start.1["cwd"], managed_cwd.display().to_string());
        assert_eq!(
            state
                .task_sessions
                .snapshot(thread_id)
                .await
                .unwrap()
                .conversation
                .unwrap()
                .cwd,
            managed_cwd.display().to_string()
        );

        assert_eq!(
            state
                .task_store
                .worktree("13f5b3f8-0020-4fe6-a86e-1d060748334f")
                .unwrap()
                .unwrap(),
            stored_before
        );
    }

    #[tokio::test]
    async fn the_working_directory_is_the_managed_worktree_before_the_conversation_cwd() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-working-directory";
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        assert!(matches!(
            working_directory(None, state.task_sessions.snapshot(thread_id).await.as_ref()),
            Err(ApiError::Conflict {
                code: "task_directory_unavailable",
                ..
            })
        ));

        cache_and_manage_test_thread(&state, thread_id, root.path()).await;
        let snapshot = state.task_sessions.snapshot(thread_id).await;

        assert_eq!(
            working_directory(None, snapshot.as_ref()).unwrap(),
            root.path().display().to_string()
        );
        assert_eq!(
            working_directory(Some("/worktrees/one"), snapshot.as_ref()).unwrap(),
            "/worktrees/one"
        );
    }

    #[test]
    fn a_prompt_image_is_named_by_what_its_bytes_are() {
        let root = tempfile::tempdir().unwrap();
        let working_directory = root.path().display().to_string();
        let folder = root.path().join(".caffold/uploads/20260926-153012-a1b2");
        std::fs::create_dir_all(&folder).unwrap();
        let cases: [(&str, &[u8], &str); 6] = [
            ("a.png", b"\x89PNG\r\n\x1a\nrest", "image/png"),
            ("b.jpg", b"\xff\xd8\xff\xe0rest", "image/jpeg"),
            ("c.gif", b"GIF89arest", "image/gif"),
            ("d.webp", b"RIFF\0\0\0\0WEBPrest", "image/webp"),
            ("e.avif", b"\0\0\0\x1cftypavifrest", "image/avif"),
            // The browser went by the name; the bytes decide.
            ("f.jpg", b"\x89PNG\r\n\x1a\nrest", "image/png"),
        ];
        for (name, bytes, _) in &cases {
            std::fs::write(folder.join(name), bytes).unwrap();
        }
        let paths = cases
            .iter()
            .map(|(name, _, _)| format!(".caffold/uploads/20260926-153012-a1b2/{name}"))
            .collect::<Vec<_>>();

        let images = prompt_images(root.path(), &working_directory, &paths).unwrap();

        assert_eq!(
            images
                .iter()
                .map(|image| image.media_type)
                .collect::<Vec<_>>(),
            cases
                .iter()
                .map(|(_, _, media_type)| *media_type)
                .collect::<Vec<_>>()
        );
        assert!(
            images
                .iter()
                .all(|image| Path::new(&image.path).is_absolute())
        );
    }

    #[test]
    fn a_prompt_image_must_be_a_supported_raster_within_the_size_limit() {
        let root = tempfile::tempdir().unwrap();
        let working_directory = root.path().display().to_string();
        let folder = root.path().join(".caffold/uploads/20260926-153012-a1b2");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("vector.svg"), "<svg/>").unwrap();
        std::fs::write(folder.join("empty.png"), "").unwrap();
        let large = std::fs::File::create(folder.join("large.png")).unwrap();
        large.set_len(MAX_IMAGE_BYTES + 1).unwrap();

        for (name, code) in [
            ("vector.svg", "invalid_task_image"),
            ("empty.png", "invalid_task_image"),
            ("large.png", "task_image_too_large"),
        ] {
            let Err(ApiError::BadRequest { code: actual, .. }) = prompt_images(
                root.path(),
                &working_directory,
                &[format!(".caffold/uploads/20260926-153012-a1b2/{name}")],
            ) else {
                panic!("{name} was shown to the agent");
            };
            assert_eq!(actual, code, "{name}");
        }
    }

    #[tokio::test]
    async fn an_uploaded_picture_reaches_codex_as_a_file_it_opens_itself() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-uploaded-picture";
        let resume = json!({
            "thread": {
                "id": thread_id,
                "preview": "Uploaded picture",
                "status": { "type": "idle" },
                "cwd": root.path().display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 2.0,
                "turns": []
            },
            "cwd": root.path().display().to_string(),
            "initialTurnsPage": { "data": [], "nextCursor": null, "backwardsCursor": null }
        });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resume),
            MockCodexResponse::ok(
                "turn/start",
                json!({ "turn": { "id": "turn-picture", "items": [], "status": "inProgress" } }),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        cache_and_manage_test_thread(&state, thread_id, root.path()).await;

        let shot = ".caffold/uploads/20260926-153012-a1b2/shot.png";
        let uploaded = router(state.clone())
            .oneshot(
                axum::http::Request::put(format!(
                    "/api/tasks/{thread_id}/uploads/20260926-153012-a1b2/shot.png"
                ))
                .body(Body::from(b"\x89PNG\r\n\x1a\npicture".to_vec()))
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(uploaded.status(), axum::http::StatusCode::CREATED);

        let response = task_prompt(
            State(state),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: format!("What is this?\n\nAttached files:\n- {shot}"),
                image_paths: vec![shot.to_string()],
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .expect("the prompt starts a turn");
        assert!(!response.0.steered);

        let (_, params) = client
            .mock_requests()
            .await
            .into_iter()
            .find(|(method, _)| method == "turn/start")
            .expect("the turn is started");
        assert_eq!(
            params["input"][1],
            json!({
                "type": "localImage",
                "path": root
                    .path()
                    .canonicalize()
                    .unwrap()
                    .join(shot)
                    .display()
                    .to_string(),
            })
        );
    }

    #[tokio::test]
    async fn task_prompt_keeps_accepted_steer_visible_before_canonical_sync() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-running-prompt-reload";
        let turn_id = "turn-active";
        let prompt = "Keep this accepted steer visible after reload";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "thread": {
                        "id": thread_id,
                        "preview": "Running prompt reload regression",
                        "status": { "type": "active", "activeFlags": [] },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 2.0,
                        "turns": [{
                            "id": turn_id,
                            "items": [],
                            "status": "inProgress"
                        }]
                    },
                    "cwd": root.path().display().to_string()
                }),
            ),
            MockCodexResponse::ok("turn/steer", json!({ "turnId": turn_id })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        claim_cached_active(
            &state,
            thread_id,
            "Running prompt settings",
            1,
            "section-running-prompt",
            "",
        );
        task_store_update_composer_settings(
            &state,
            thread_id,
            Some("gpt-before-steer"),
            Some("medium"),
            NORMAL_SPEED,
            None,
        )
        .await
        .unwrap();

        let response = task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: prompt.to_string(),
                image_paths: Vec::new(),
                model: Some("gpt-not-applied-by-steer".to_string()),
                effort: Some("xhigh".to_string()),
                expected: None,
                speed: Some("priority".to_string()),
                permission_mode: None,
                active_turn_id: Some(turn_id.to_string()),
            }),
        )
        .await
        .expect("steering prompt succeeds");

        assert!(response.0.steered);
        let requested_user_message_id = client.mock_requests().await[1].1["clientUserMessageId"]
            .as_str()
            .expect("the adapter identifies the submitted user message")
            .to_string();
        assert_eq!(response.0.user_message_id, requested_user_message_id);
        let (detail, _) = state
            .detail
            .cached(thread_id)
            .await
            .expect("cached detail remains available during the active turn");
        assert!(detail.events.iter().any(|event| {
            event.event_type == "user_message"
                && event
                    .payload
                    .as_ref()
                    .and_then(|payload| payload["text"].as_str())
                    == Some(prompt)
                && event
                    .payload
                    .as_ref()
                    .and_then(|payload| payload["itemId"].as_str())
                    == Some(requested_user_message_id.as_str())
        }));
        let stored = task_store_get(&state, thread_id).await.unwrap().unwrap();
        assert_eq!(stored.model.as_deref(), Some("gpt-before-steer"));
        assert_eq!(stored.reasoning_effort.as_deref(), Some("medium"));
        assert_eq!(stored.speed, NORMAL_SPEED);
        let section_id = stored.section_id().unwrap();
        let section = state
            .task_store
            .read(|tables| tables.managed_sections())
            .unwrap()
            .into_iter()
            .find(|section| section.section_id == section_id)
            .unwrap();
        assert_eq!(
            section.last_composer_settings,
            Some(task_store::SectionComposerSettings {
                provider: TaskProvider::Codex,
                settings: task_store::ComposerSettings {
                    model: Some("gpt-before-steer".to_string()),
                    reasoning_effort: Some("medium".to_string()),
                    speed: NORMAL_SPEED.to_string(),
                    permission_mode: None,
                },
            })
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/resume", "turn/steer"]
        );
    }

    /// Codex resuming a thread it says is working, whose latest turn is
    /// `turn_id` in `turn_status`.
    fn active_thread_with_turn(
        thread_id: &str,
        turn_id: &str,
        turn_status: &str,
        cwd: &Path,
    ) -> JsonValue {
        json!({
            "thread": {
                "id": thread_id,
                "preview": "A Codex turn to stop",
                "status": { "type": "active", "activeFlags": [] },
                "cwd": cwd.display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 3.0,
                "turns": []
            },
            "cwd": cwd.display().to_string(),
            "initialTurnsPage": {
                "data": [{
                    "id": turn_id,
                    "items": [],
                    "status": turn_status,
                    "startedAt": 3.0
                }],
                "nextCursor": null,
                "backwardsCursor": null
            }
        })
    }

    #[tokio::test]
    async fn task_prompt_recovers_a_system_error_thread_with_a_new_turn() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-system-error-recovery";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "thread": {
                        "id": thread_id,
                        "preview": "Failed turn recovery regression",
                        "status": { "type": "systemError" },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 2.0,
                        "turns": [{
                            "id": "turn-failed",
                            "items": [],
                            "status": "failed"
                        }]
                    },
                    "cwd": root.path().display().to_string(),
                    "initialTurnsPage": {
                        "data": [{
                            "id": "turn-failed",
                            "items": [],
                            "status": "failed"
                        }],
                        "nextCursor": null,
                        "backwardsCursor": null
                    }
                }),
            ),
            MockCodexResponse::ok(
                "turn/start",
                json!({
                    "turn": {
                        "id": "turn-recovery",
                        "items": [],
                        "status": "inProgress"
                    }
                }),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let response = task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Retry after the failed turn".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .expect("system error follow-up starts a recovery turn");

        assert!(!response.0.steered);
        assert_eq!(&response.0.turn_id, "turn-recovery");
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/resume", "turn/start"]
        );
        assert_eq!(
            state
                .task_sessions
                .snapshot(thread_id)
                .await
                .expect("recovered session")
                .active_turn_id
                .as_deref(),
            Some("turn-recovery")
        );
    }

    #[tokio::test]
    async fn task_prompt_resumes_a_not_loaded_thread_before_starting_a_new_turn() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-not-loaded-recovery";
        let resume = |status: &str| {
            json!({
                "thread": {
                    "id": thread_id,
                    "preview": "Restored thread recovery regression",
                    "status": { "type": status },
                    "cwd": root.path().display().to_string(),
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": []
                },
                "cwd": root.path().display().to_string(),
                "initialTurnsPage": {
                    "data": [],
                    "nextCursor": null,
                    "backwardsCursor": null
                }
            })
        };
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resume("notLoaded")),
            MockCodexResponse::ok("thread/resume", resume("idle")),
            MockCodexResponse::ok(
                "turn/start",
                json!({
                    "turn": {
                        "id": "turn-after-restore",
                        "items": [],
                        "status": "inProgress"
                    }
                }),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let response = task_prompt(
            State(state),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Continue after restore".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .expect("not-loaded follow-up resumes and starts a turn");

        assert!(!response.0.steered);
        assert_eq!(&response.0.turn_id, "turn-after-restore");
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/resume", "thread/resume", "turn/start"]
        );
    }

    #[tokio::test]
    async fn rejected_prompt_options_release_the_request_and_subscription() {
        let root = tempfile::tempdir().unwrap();
        let id = "thread-rejected-options";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", initial_history(id, root.path())),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(ManagedTask::new(id, RunBy::Codex, Some(1), None, None), 1)
            .unwrap();

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri(format!("/api/tasks/{id}/prompts"))
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({"prompt":"Rejected before submission", "model":"x".repeat(129)})
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::BAD_REQUEST);
        state.task_sessions.lapse_retention(id).await;
        wait_for_mock_method(&client, "thread/unsubscribe").await;
        let diagnostics = state.task_sessions.diagnostics().await;
        assert_eq!(diagnostics.request_leases, 0);
        assert_eq!(diagnostics.runtime_leases, 0);
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume", "thread/unsubscribe"]
        );
    }

    #[tokio::test]
    async fn rejected_ordinary_first_prompt_leaves_the_created_task_empty() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-first-prompt-refused";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/inject_items", json!({})),
            MockCodexResponse::ok("thread/start", created_thread(thread_id, root.path())),
            MockCodexResponse::ok("thread/resume", initial_history(thread_id, root.path())),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
            MockCodexResponse::ok("thread/name/set", json!({})),
            MockCodexResponse::ok("thread/resume", initial_history(thread_id, root.path())),
            MockCodexResponse::error(
                "turn/start",
                CodexThreadError::Protocol("the agent could not be reached".to_string()),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({ "status": "unsubscribed" })),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let detail = create_task(
            State(state.clone()),
            Json(CreateTaskRequest {
                provider: None,
                title_source: "Read the planner".to_string(),
                cwd: None,
                model: None,
                effort: None,
                speed: NORMAL_SPEED.to_string(),
                permission_mode: None,
            }),
        )
        .await
        .expect("empty Task creation succeeds");
        assert_eq!(detail.0.detail.task_id, thread_id);

        state.task_sessions.lapse_retention(thread_id).await;
        wait_for_mock_method(&client, "thread/unsubscribe").await;
        let error = task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Read the planner".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .expect_err("ordinary prompt failure is returned to its caller");
        assert!(error.to_string().contains("the agent could not be reached"));
        state.task_sessions.lapse_retention(thread_id).await;
        wait_for_mock_method_count(&client, "thread/unsubscribe", 2).await;
        assert!(
            task_store_get(&state, thread_id).await.unwrap().is_some(),
            "the valid empty Task remains managed after prompt rejection"
        );
        let snapshot = state
            .task_sessions
            .snapshot(thread_id)
            .await
            .expect("empty Task session remains inspectable");
        assert!(snapshot.active_turn_id.is_none());
        assert!(
            state
                .task_events
                .for_thread(thread_id)
                .iter()
                .all(
                    |event| event.event_type != "task_failed" && event.event_type != "user_message"
                )
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            [
                "thread/start",
                "thread/name/set",
                "thread/inject_items",
                "thread/resume",
                "thread/unsubscribe",
                "thread/resume",
                "turn/start",
                "thread/unsubscribe"
            ]
        );
    }

    #[tokio::test]
    async fn stale_steer_refreshes_canonical_status_before_starting_a_follow_up() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-stale-steer-follow-up";
        let stale_turn_id = "turn-completed-before-steer";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "thread": {
                        "id": thread_id,
                        "preview": "Stale steer regression",
                        "status": { "type": "active", "activeFlags": [] },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 2.0,
                        "turns": [{
                            "id": stale_turn_id,
                            "items": [],
                            "status": "inProgress"
                        }]
                    },
                    "cwd": root.path().display().to_string(),
                    "initialTurnsPage": {
                        "data": [{
                            "id": stale_turn_id,
                            "items": [],
                            "status": "inProgress"
                        }],
                        "nextCursor": null,
                        "backwardsCursor": null
                    }
                }),
            ),
            MockCodexResponse::error(
                "turn/steer",
                CodexThreadError::TurnUnavailable("no active turn to steer".to_string()),
            ),
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "thread": {
                        "id": thread_id,
                        "preview": "Stale steer regression",
                        "status": { "type": "idle" },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 3.0,
                        "turns": [{
                            "id": stale_turn_id,
                            "items": [],
                            "status": "completed"
                        }]
                    },
                    "cwd": root.path().display().to_string(),
                    "initialTurnsPage": {
                        "data": [{
                            "id": stale_turn_id,
                            "items": [],
                            "status": "completed"
                        }],
                        "nextCursor": null,
                        "backwardsCursor": null
                    }
                }),
            ),
            MockCodexResponse::ok(
                "turn/start",
                json!({
                    "turn": {
                        "id": "turn-follow-up",
                        "items": [],
                        "status": "inProgress"
                    }
                }),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let response = task_prompt(
            State(state),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Start after the completed turn".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: Some(stale_turn_id.to_string()),
            }),
        )
        .await
        .expect("canonical refresh converts the stale steer into a new turn");

        assert!(!response.0.steered);
        assert_eq!(&response.0.turn_id, "turn-follow-up");
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/resume", "turn/steer", "thread/resume", "turn/start"]
        );
    }

    #[tokio::test]
    async fn task_prompt_dates_the_accepted_message_before_waiting_for_the_agent() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-prompt-observed-position";
        let turn_id = "turn-active";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                json!({
                    "thread": {
                        "id": thread_id,
                        "preview": "Prompt observation position",
                        "status": { "type": "active", "activeFlags": [] },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 2.0,
                        "turns": [{
                            "id": turn_id,
                            "items": [],
                            "status": "inProgress"
                        }]
                    },
                    "cwd": root.path().display().to_string()
                }),
            ),
            MockCodexResponse::delayed_ok(
                "turn/steer",
                json!({ "turnId": turn_id }),
                std::time::Duration::from_millis(50),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        claim_cached_active(
            &state,
            thread_id,
            "Prompt observation position",
            1,
            "section-prompt-observed",
            "",
        );

        let prompt = tokio::spawn(task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Keep the user before the answer".to_string(),
                image_paths: Vec::new(),
                model: None,
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: Some(turn_id.to_string()),
            }),
        ));
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                if client
                    .mock_requests()
                    .await
                    .iter()
                    .any(|(method, _)| method == "turn/steer")
                {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the agent begins accepting the prompt");
        let while_agent_is_accepting_ms = now_ms();

        let response = prompt
            .await
            .expect("prompt request task finishes")
            .expect("prompt request succeeds");
        let accepted = state
            .task_events
            .for_thread(thread_id)
            .into_iter()
            .find(|event| {
                event
                    .payload
                    .as_ref()
                    .and_then(|payload| payload["itemId"].as_str())
                    == Some(&response.0.user_message_id)
            })
            .expect("accepted user message is published");

        assert!(
            accepted.position.anchor_ms <= while_agent_is_accepting_ms,
            "the accepted projection must keep when Caffold observed the submission, not when the agent eventually answered"
        );
    }

    #[tokio::test]
    async fn ordinary_first_prompt_persists_applied_composer_settings_for_task_and_section() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-model-settings";
        let mut responses = vec![
            MockCodexResponse::ok("model/list", current_model_list_response()),
            MockCodexResponse::ok("thread/inject_items", json!({})),
            MockCodexResponse::ok(
                "thread/start",
                json!({
                    "thread": {
                        "id": thread_id,
                        "preview": "Model settings regression",
                        "status": { "type": "idle" },
                        "cwd": root.path().display().to_string(),
                        "createdAt": 1.0,
                        "updatedAt": 1.0,
                        "turns": []
                    },
                    "model": "gpt-5.6-luna",
                    "reasoningEffort": "medium"
                }),
            ),
            MockCodexResponse::ok("thread/resume", initial_history(thread_id, root.path())),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
            MockCodexResponse::ok("thread/resume", initial_history(thread_id, root.path())),
        ];
        responses.push(MockCodexResponse::ok_for(
            "thread/name/set",
            json!({ "threadId": thread_id, "name": "[REQ] Use xhigh" }),
            json!({}),
        ));
        responses.push(MockCodexResponse::ok(
            "model/list",
            current_model_list_response(),
        ));
        responses.push(MockCodexResponse::ok(
            "turn/start",
            json!({
                "turn": {
                    "id": "turn-model-settings",
                    "items": [],
                    "status": "inProgress"
                }
            }),
        ));
        let client = CodexThreadClient::mock(responses);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        seed_section(&state, "section-root", "");
        let (_, mut list_updates) = state.task_list_events.subscribe();

        let response = create_task(
            State(state.clone()),
            Json(CreateTaskRequest {
                provider: None,
                title_source: "Use xhigh".to_string(),
                cwd: None,
                model: Some("gpt-5.6-sol".to_string()),
                effort: Some("xhigh".to_string()),
                speed: "ultrafast".to_string(),
                permission_mode: None,
            }),
        )
        .await
        .expect("task creation succeeds");

        assert_eq!(response.0.detail.model.as_deref(), Some("gpt-5.6-sol"));
        assert_eq!(response.0.detail.reasoning_effort.as_deref(), Some("xhigh"));
        assert_eq!(response.0.detail.speed, "ultrafast");
        let placement = &response.0.active_top_placement;
        assert_eq!(placement.section.id, "section-root");
        assert!(placement.before_task_id.is_none());
        match tokio::time::timeout(std::time::Duration::from_secs(1), list_updates.recv())
            .await
            .expect("placement list update was not published")
            .expect("placement list update channel remains open")
        {
            TaskListUpdate::Placement(update) => {
                assert_eq!(update.task, response.0.active_task);
                assert_eq!(update.placement, *placement);
            }
            update => panic!("expected placement list update, got {update:?}"),
        }
        assert!(
            matches!(
                list_updates.try_recv(),
                Err(tokio::sync::broadcast::error::TryRecvError::Empty)
            ),
            "Task creation must not publish turn-applied Section settings"
        );
        let stored_after_creation = task_store_get(&state, thread_id)
            .await
            .unwrap()
            .expect("created Task settings");
        assert_eq!(stored_after_creation.model.as_deref(), Some("gpt-5.6-sol"));
        assert_eq!(
            stored_after_creation.reasoning_effort.as_deref(),
            Some("xhigh")
        );
        assert_eq!(stored_after_creation.speed, "ultrafast");

        state.task_sessions.lapse_retention(thread_id).await;
        wait_for_mock_method(&client, "thread/unsubscribe").await;
        let prompt = task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Use xhigh".to_string(),
                image_paths: Vec::new(),
                model: Some("gpt-5.6-sol".to_string()),
                effort: Some("xhigh".to_string()),
                expected: None,
                speed: Some("ultrafast".to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .expect("ordinary first prompt succeeds");
        assert!(!prompt.0.steered);

        match tokio::time::timeout(std::time::Duration::from_secs(1), list_updates.recv())
            .await
            .expect("Section composer settings update was not published")
            .expect("Section composer settings update channel remains open")
        {
            TaskListUpdate::SectionComposerSettings(update) => {
                assert_eq!(update.section_id, "section-root");
                assert_eq!(
                    update.composer_settings,
                    ActiveTaskComposerSettings {
                        provider: TaskProvider::Codex,
                        model: Some("gpt-5.6-sol".to_string()),
                        effort: Some("xhigh".to_string()),
                        speed: "ultrafast".to_string(),
                        permission_mode: Some("askForApproval".to_string()),
                    }
                );
            }
            update => panic!("expected Section settings update, got {update:?}"),
        }
        let stored = task_store_get(&state, thread_id)
            .await
            .unwrap()
            .expect("managed thread settings");
        assert_eq!(stored.model.as_deref(), Some("gpt-5.6-sol"));
        assert_eq!(stored.reasoning_effort.as_deref(), Some("xhigh"));
        assert_eq!(stored.speed, "ultrafast");
        assert_eq!(stored.permission_mode.as_deref(), Some("askForApproval"));
        let section = state
            .task_store
            .read(|tables| tables.managed_sections())
            .unwrap()
            .into_iter()
            .find(|section| section.section_id == "section-root")
            .unwrap();
        assert_eq!(
            section.last_composer_settings,
            Some(task_store::SectionComposerSettings {
                provider: TaskProvider::Codex,
                settings: task_store::ComposerSettings {
                    model: Some("gpt-5.6-sol".to_string()),
                    reasoning_effort: Some("xhigh".to_string()),
                    speed: "ultrafast".to_string(),
                    permission_mode: Some("askForApproval".to_string()),
                },
            })
        );
        assert_eq!(state.task_list_events.refresh_count(), 0);
        let requests = client.mock_requests().await;
        assert_eq!(requests[1].0, "thread/start");
        assert_eq!(requests[1].1["serviceTier"], "ultrafast");
        let prompt = requests
            .iter()
            .find(|(method, _)| method == "turn/start")
            .unwrap();
        assert_eq!(prompt.1["model"], "gpt-5.6-sol");
        assert_eq!(prompt.1["serviceTier"], "ultrafast");
        assert_eq!(prompt.1["effort"], "xhigh");
    }

    #[tokio::test]
    async fn task_prompt_persists_the_applied_composer_settings_for_the_task_and_section() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-follow-up-model-settings";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(thread_id, root.path())),
            MockCodexResponse::ok("model/list", current_model_list_response()),
            MockCodexResponse::ok(
                "turn/start",
                json!({
                    "turn": {
                        "id": "turn-follow-up-model-settings",
                        "items": [],
                        "status": "inProgress"
                    }
                }),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        claim_cached_active(
            &state,
            thread_id,
            "Follow-up settings",
            1,
            "section-follow-up-settings",
            "",
        );
        task_store_update_composer_settings(
            &state,
            thread_id,
            Some("gpt-5.6-luna"),
            Some("medium"),
            NORMAL_SPEED,
            None,
        )
        .await
        .unwrap();
        let (_, mut list_updates) = state.task_list_events.subscribe();
        let mut signals = state.task_runtime.subscribe();

        let response = task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Continue with xhigh".to_string(),
                image_paths: Vec::new(),
                model: Some("gpt-5.6-sol".to_string()),
                effort: Some("xhigh".to_string()),
                expected: None,
                speed: Some("priority".to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .expect("follow-up prompt succeeds");

        assert!(!response.0.steered);
        let session = state.task_sessions.snapshot(thread_id).await.unwrap();
        assert_eq!(response.0.revision, Some(session.revision));
        assert_eq!(session.model.as_deref(), Some("gpt-5.6-sol"));
        assert_eq!(session.reasoning_effort.as_deref(), Some("xhigh"));
        assert_eq!(session.speed, "priority");
        let announced = announced_task_state(&mut signals, thread_id)
            .expect("the recorded settings reach viewers as Task state");
        assert_eq!(Some(announced.revision), response.0.revision);
        assert_eq!(announced.model.as_deref(), Some("gpt-5.6-sol"));
        let stored = task_store_get(&state, thread_id).await.unwrap().unwrap();
        assert_eq!(stored.model.as_deref(), Some("gpt-5.6-sol"));
        assert_eq!(stored.reasoning_effort.as_deref(), Some("xhigh"));
        assert_eq!(stored.speed, "priority");
        assert_eq!(stored.permission_mode.as_deref(), Some("askForApproval"));
        match tokio::time::timeout(std::time::Duration::from_secs(1), list_updates.recv())
            .await
            .expect("Section composer settings update was not published")
            .expect("Section composer settings update channel remains open")
        {
            TaskListUpdate::SectionComposerSettings(update) => {
                assert_eq!(update.section_id, stored.section_id().unwrap());
                assert_eq!(
                    update.composer_settings.model.as_deref(),
                    Some("gpt-5.6-sol")
                );
                assert_eq!(update.composer_settings.effort.as_deref(), Some("xhigh"));
                assert_eq!(update.composer_settings.speed, "priority");
            }
            update => panic!("expected Section settings update, got {update:?}"),
        }
        let section_id = stored.section_id().unwrap();
        let section = state
            .task_store
            .read(|tables| tables.managed_sections())
            .unwrap()
            .into_iter()
            .find(|section| section.section_id == section_id)
            .unwrap();
        assert_eq!(
            section.last_composer_settings,
            Some(task_store::SectionComposerSettings {
                provider: TaskProvider::Codex,
                settings: task_store::ComposerSettings {
                    model: Some("gpt-5.6-sol".to_string()),
                    reasoning_effort: Some("xhigh".to_string()),
                    speed: "priority".to_string(),
                    permission_mode: Some("askForApproval".to_string()),
                },
            })
        );
        assert_eq!(state.task_list_events.refresh_count(), 0);
        let requests = client.mock_requests().await;
        assert_eq!(
            requests
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume", "model/list", "turn/start"]
        );
        assert_eq!(requests[2].1["model"], "gpt-5.6-sol");
        assert_eq!(requests[2].1["effort"], "xhigh");
        assert_eq!(requests[2].1["serviceTier"], "priority");
    }

    #[tokio::test]
    async fn task_prompt_announces_the_recorded_settings_when_the_turn_ended_first() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-turn-ended-first";
        // The agent's report that the turn ended was taken before the prompt
        // recorded the turn's start, so recording it publishes nothing itself.
        let mut resumed = resumed_task(thread_id, root.path());
        resumed["thread"]["turns"] = json!([{
            "id": "turn-ended-first",
            "items": [],
            "status": "completed"
        }]);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed),
            MockCodexResponse::ok("model/list", current_model_list_response()),
            MockCodexResponse::ok(
                "turn/start",
                json!({
                    "turn": {
                        "id": "turn-ended-first",
                        "items": [],
                        "status": "inProgress"
                    }
                }),
            ),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        claim_cached_active(
            &state,
            thread_id,
            "Turn ended first",
            1,
            "section-turn-ended-first",
            "",
        );
        let mut signals = state.task_runtime.subscribe();

        let response = task_prompt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(TasksQuery { cursor: None }),
            Json(TaskPromptRequest {
                workspace_id: None,
                setup_only: false,
                prompt: "Continue".to_string(),
                image_paths: Vec::new(),
                model: Some("gpt-5.6-sol".to_string()),
                effort: None,
                expected: None,
                speed: Some(NORMAL_SPEED.to_string()),
                permission_mode: None,
                active_turn_id: None,
            }),
        )
        .await
        .expect("follow-up prompt succeeds");

        let session = state.task_sessions.snapshot(thread_id).await.unwrap();
        assert_eq!(session.active_turn_id, None);
        assert_eq!(response.0.revision, Some(session.revision));
        let announced = announced_task_state(&mut signals, thread_id)
            .expect("the recorded settings reach viewers as Task state");
        assert_eq!(Some(announced.revision), response.0.revision);
        assert_eq!(announced.model.as_deref(), Some("gpt-5.6-sol"));
    }

    #[tokio::test]
    async fn a_codex_stop_with_no_turn_running_is_refused_without_reaching_codex() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-codex-working";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                active_thread_with_turn(thread_id, "turn-finished", "completed", root.path()),
            ),
            MockCodexResponse::ok(
                "thread/turns/list",
                json!({
                    "data": [{ "id": "turn-finished", "items": [], "status": "completed", "startedAt": 3.0 }],
                    "nextCursor": null,
                    "backwardsCursor": null
                }),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let refused = task_interrupt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(InterruptQuery::default()),
        )
        .await;

        assert!(
            matches!(
                refused,
                Err(ApiError::BadRequest {
                    code: "task_turn_missing",
                    ..
                })
            ),
            "{refused:?}"
        );
        assert!(
            client
                .mock_requests()
                .await
                .iter()
                .all(|(method, _)| method != "turn/interrupt")
        );
    }

    #[tokio::test]
    async fn a_codex_stop_that_fails_answers_with_the_failure() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-codex-stop-refused";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                active_thread_with_turn(
                    thread_id,
                    "turn-codex-stop-refused",
                    "inProgress",
                    root.path(),
                ),
            ),
            MockCodexResponse::error(
                "turn/interrupt",
                CodexThreadError::ThreadUnavailable("the turn is gone".into()),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let refused = task_interrupt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(InterruptQuery::default()),
        )
        .await;

        assert!(refused.is_err(), "the failed stop is not answered as done");
    }

    #[tokio::test]
    async fn a_codex_stop_answers_that_it_cancelled_nothing() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-codex-stop";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/resume",
                active_thread_with_turn(thread_id, "turn-codex-stop", "inProgress", root.path()),
            ),
            MockCodexResponse::ok("turn/interrupt", json!({})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;

        let response = task_interrupt(
            State(state.clone()),
            AxumPath(thread_id.to_string()),
            Query(InterruptQuery::default()),
        )
        .await
        .expect("the stop reaches Codex");

        assert!(response.0.cancelled_prompts.is_empty());
        assert!(
            client
                .mock_requests()
                .await
                .iter()
                .any(|(method, _)| method == "turn/interrupt")
        );
    }

    #[test]
    fn task_approval_recognizes_the_browser_decisions() {
        assert_eq!(
            normalize_approval_decision("allow").unwrap(),
            ApprovalDecision::Allow
        );
        assert_eq!(
            normalize_approval_decision("allowForSession").unwrap(),
            ApprovalDecision::AllowForSession
        );
        assert_eq!(
            normalize_approval_decision("cancel").unwrap(),
            ApprovalDecision::Cancel
        );
        assert_eq!(
            normalize_approval_decision("allowAlways").unwrap(),
            ApprovalDecision::AllowAlways
        );
        assert_eq!(
            normalize_approval_decision("deny").unwrap(),
            ApprovalDecision::Deny
        );
        assert_eq!(
            normalize_approval_decision("denyAndStop").unwrap(),
            ApprovalDecision::DenyAndStop
        );
    }

    #[test]
    fn a_decision_caffold_does_not_offer_is_refused() {
        // A card from an older page, or an agent's own vocabulary leaking
        // through, is a bad request rather than something to guess at.
        for sent in ["accept", "acceptForSession", "decline", "unknown", ""] {
            assert!(matches!(
                normalize_approval_decision(sent),
                Err(ApiError::BadRequest {
                    code: "invalid_approval_decision",
                    ..
                })
            ));
        }
    }

    #[tokio::test]
    async fn mcp_approval_http_route_validates_offered_scope_and_returns_exact_rpc_response() {
        for (decision, expected) in [
            ("allow", json!({"action":"accept","content":{}})),
            (
                "allowForSession",
                json!({"action":"accept","content":{},"_meta":{"persist":"session"}}),
            ),
            (
                "allowAlways",
                json!({"action":"accept","content":{},"_meta":{"persist":"always"}}),
            ),
            ("deny", json!({"action":"decline","content":null})),
            ("cancel", json!({"action":"cancel","content":null})),
        ] {
            let root = tempfile::tempdir().unwrap();
            let thread_id = "thread-mcp-approval";
            let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
                "thread/resume",
                resumed_task(thread_id, root.path()),
            )]);
            let state =
                task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone())
                    .await;
            manage_test_thread(&state, thread_id, root.path()).await;
            manage_test_thread(&state, "other-thread", root.path()).await;
            let mut events = state.task_events.subscribe();
            state.task_runtime.spawn_test_bridge(client.clone(), 1);

            let request = decode_server_request(json!("42"),"mcpServer/elicitation/request",json!({
                "threadId":thread_id,"turnId":null,"serverName":"docs","message":"Read document?",
                "mode":"form","requestedSchema":{"type":"object","properties":{}},
                "_meta":{"codex_approval_kind":"mcp_tool_call","persist":["session","always"],
                    "tool_params":{"id":42,"comments":false}},
            })).unwrap();
            client.mock_publish_event(CodexRuntimeEvent::ServerRequest(request));
            let event = tokio::time::timeout(std::time::Duration::from_secs(1), events.recv())
                .await
                .unwrap()
                .unwrap()
                .event;
            let payload = event.payload.unwrap();
            assert_eq!(payload["approvalId"], "mcp:\"42\"");
            assert_eq!(
                payload["decisions"],
                json!(["allow", "allowForSession", "allowAlways", "deny", "cancel"])
            );
            assert!(payload["itemId"].is_null());
            assert_eq!(payload["tool"]["serverName"], "docs");

            let app = router(state);
            for (target, answer, status) in [
                ("other-thread", "allow", axum::http::StatusCode::BAD_REQUEST),
                (
                    thread_id,
                    "denyAndStop",
                    axum::http::StatusCode::BAD_REQUEST,
                ),
                (thread_id, decision, axum::http::StatusCode::OK),
            ] {
                let response = app
                    .clone()
                    .oneshot(
                        axum::http::Request::builder()
                            .method("POST")
                            .uri(format!("/api/tasks/{target}/approvals/mcp%3A%2242%22"))
                            .header(axum::http::header::CONTENT_TYPE, "application/json")
                            .body(Body::from(json!({"decision":answer}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(response.status(), status);
                if status.is_success() {
                    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
                        .await
                        .unwrap();
                    let detail: JsonValue = serde_json::from_slice(&bytes).unwrap();
                    assert_eq!(detail["pendingApprovals"], json!([]));
                } else {
                    assert!(client.mock_server_responses().await.is_empty());
                }
            }
            assert_eq!(
                client.mock_server_responses().await,
                vec![(json!("42"), expected)]
            );
            assert!(
                client
                    .mock_requests()
                    .await
                    .iter()
                    .all(|(method, _)| method != "turn/interrupt")
            );
        }
    }

    #[tokio::test]
    async fn permission_approval_http_route_grants_only_the_server_requested_profile() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-permission-approval";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task(thread_id, root.path()),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        publish_permission_approval(&state, &client, thread_id, 71).await;

        let response = router(state)
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri(format!("/api/tasks/{thread_id}/approvals/71"))
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"decision":"allowForSession"}"#))
                    .unwrap(),
            )
            .await
            .expect("permission approval response");

        assert_eq!(response.status(), axum::http::StatusCode::OK);
        assert_eq!(
            client.mock_server_responses().await,
            [(
                json!(71),
                json!({
                    "permissions": { "network": { "enabled": true } },
                    "scope": "session"
                })
            )]
        );
        let body = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .expect("permission approval body");
        let body: JsonValue = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["pendingApprovals"], json!([]));
    }

    #[tokio::test]
    async fn an_approval_refuses_a_decision_it_did_not_offer() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-permission-mismatch";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        publish_permission_approval(&state, &client, thread_id, 72).await;

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri(format!("/api/tasks/{thread_id}/approvals/72"))
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"decision":"denyAndStop"}"#))
                    .unwrap(),
            )
            .await
            .expect("mismatched approval response");

        assert_eq!(response.status(), axum::http::StatusCode::BAD_REQUEST);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        let body: JsonValue = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["error"]["code"], "approval_resolution_mismatch");
        assert!(client.mock_server_responses().await.is_empty());
        assert_eq!(state.task_runtime.approval_events(thread_id).await.len(), 1);
    }
}

#[cfg(test)]
mod state_tests {
    use crate::agent;
    use std::{path::PathBuf, sync::Arc};

    use tokio::sync::broadcast;

    use super::*;
    use crate::{app::tasks::TaskState, fs::RootedFs, task_store::TaskStore};

    #[test]
    fn task_state_preserves_the_configured_default_cwd() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let (shutdown, _) = broadcast::channel(1);
        let (claude, _runner) = agent::claude::ClaudeClient::mock();
        let state = TaskState::new(
            Arc::new(RootedFs::new(root.path()).unwrap()),
            "project".to_string(),
            shutdown,
            TaskStore::memory().unwrap(),
            root.path().join("managed-worktrees"),
            claude,
            agent::grok::GrokClient::unreachable(),
        )
        .expect("task state");

        assert_eq!(
            PathBuf::from(task_cwd(&state, None).unwrap()),
            project.canonicalize().unwrap()
        );
    }
}

#[cfg(test)]
mod http_calls {
    //! Requests through the Task router, for the agent test modules below.

    use axum::body::{Body, to_bytes};
    use axum::http::{Request, StatusCode};
    use serde_json::Value;
    use tower::ServiceExt;

    pub(super) async fn call(app: &axum::Router, request: Request<Body>) -> (StatusCode, Value) {
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json = if body.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&body)
                .unwrap_or(Value::String(String::from_utf8_lossy(&body).into_owned()))
        };
        (status, json)
    }

    pub(super) fn post(path: &str, body: Value) -> Request<Body> {
        Request::post(path)
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    }
}

#[cfg(test)]
mod grok_tests {
    //! A Grok Task over the same HTTP surface every Task uses: the model list
    //! names the agent, creation chooses it, a prompt reaches the leader under
    //! the turn Caffold named, and the Task reads back through Detail.

    use std::time::Duration;

    use axum::body::Body;
    use axum::http::{Method, Request, StatusCode};
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use serde_json::{Value, from_str, json};
    use tokio::sync::broadcast::error::RecvError;
    use tokio::time::{Instant, sleep, timeout};

    use crate::agent::ThreadStatus;
    use crate::agent::codex::{CodexThreadClient, MockCodexResponse};
    use crate::agent::grok::test_support::{scripted_leader, update_frame};
    use crate::agent::grok::{GrokClient, GrokTurnOptions, MockLeader};
    use crate::app::tasks::events::TaskEventRecord;
    use crate::app::tasks::routes::{router, test_support::current_model_list_response};
    use crate::app::tasks::runtime::{TaskRuntime, TaskRuntimeSignal};
    use crate::app::tasks::test_support::{task_state_with_agents, task_state_with_grok};
    use crate::fs::RootedFs;
    use crate::task_store::{ManagedTask, RecentPrompt, RunBy};

    use super::http_calls::{call, post};

    #[tokio::test]
    async fn a_task_changes_its_model_in_the_open_directory_before_the_next_prompt() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let app = router(state.clone());

        let (status, created) = call(
            &app,
            post(
                "/api/tasks",
                json!({
                    "titleSource": "Check model selection",
                    "provider": "grok",
                    "model": "grok-4.5",
                    "effort": "low",
                    "permissionMode": "ask",
                }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{created}");

        let task = created["detail"]["taskId"].as_str().unwrap();
        let path = format!("/api/tasks/{task}/settings");
        let expected = json!({
            "model": "grok-4.5",
            "effort": "low",
            "speed": "default",
            "permissionMode": "ask",
        });
        let mut request = post(
            &path,
            json!({
                "expected": expected,
                "change": {"model": "grok-4.6"},
            }),
        );
        *request.method_mut() = Method::PATCH;

        let (status, reply) = call(&app, request).await;
        assert_eq!(status, StatusCode::OK, "{reply}");
        assert_eq!(reply["settings"]["model"], "grok-4.6");
        assert_eq!(reply["settings"]["effort"], "xhigh");
        assert!(leader.requests("session/prompt").is_empty());

        let saved = state.task_store.get(task).unwrap().unwrap();
        assert_eq!(saved.model.as_deref(), Some("grok-4.6"));
        let changes = leader.requests("session/set_config_option");

        let prompt = format!("/api/tasks/{task}/prompts");
        let old = post(&prompt, json!({"prompt": "old", "expected": expected}));
        assert_eq!(call(&app, old).await.0, StatusCode::CONFLICT);
        assert!(leader.requests("session/prompt").is_empty());

        let current = post(
            &prompt,
            json!({"prompt": "real", "expected": reply["settings"]}),
        );
        let (status, answer) = call(&app, current).await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert_eq!(leader.requests("session/set_config_option"), changes);
        assert_eq!(
            leader.wait_for("session/prompt").await["prompt"][0]["text"],
            "real"
        );
    }

    #[tokio::test]
    async fn a_bot_changes_model_without_a_prompt_and_the_next_turn_uses_the_saved_choice() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let app = router(state.clone());

        let (status, created) = call(
            &app,
            post(
                "/api/bots",
                json!({
                    "titleSource":"Research","workspaceName":"Planning","provider":"grok",
                    "model":"grok-4.5","effort":"low","permissionMode":"ask"
                }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{created}");

        let detail = &created["detail"];
        let task = detail["taskId"].as_str().unwrap();
        let bot = &detail["task"]["botId"];
        let path = format!("/api/tasks/{task}/settings");
        let before =
            json!({"model":"grok-4.5","effort":"low","speed":"default","permissionMode":"ask"});
        let after =
            json!({"model":"grok-4.6","effort":"xhigh","speed":"default","permissionMode":"ask"});

        let patch = |expected: &Value, change: Value| {
            let mut request = post(
                &path,
                json!({
                    "bot": {"botId": bot, "workspaceId": created["workspaceId"]},
                    "change": change,
                    "expected": expected,
                }),
            );
            *request.method_mut() = Method::PATCH;
            request
        };

        let command = "session/set_config_option";
        let initial = leader.requests(command).len();

        for (target, workspace) in [
            (json!("wrong-bot"), created["workspaceId"].clone()),
            (bot.clone(), json!("old-workspace")),
        ] {
            let mut request = post(
                &path,
                json!({
                    "bot": {"botId": target, "workspaceId": workspace},
                    "expected": before,
                    "change": {"model": "grok-4.6"},
                }),
            );
            *request.method_mut() = Method::PATCH;
            assert_eq!(call(&app, request).await.0, StatusCode::CONFLICT);
        }

        for choice in [
            json!({}),
            json!({"provider":"grok"}),
            json!({"model":" "}),
            json!({"effort":"unsupported"}),
            json!({"speed":"priority"}),
            json!({"permissionMode":"yoloMode"}),
            json!({"permissionMode":"caffold:decides"}),
            json!({"effort":"low","model":"grok-4.6"}),
        ] {
            let (status, body) = call(&app, patch(&before, choice)).await;
            assert!(!status.is_success(), "{body}");
        }
        assert_eq!(leader.requests(command).len(), initial);

        let (status, changed) = call(&app, patch(&before, json!({"model":"grok-4.6"}))).await;
        assert_eq!(status, StatusCode::OK, "{changed}");
        assert_eq!(changed["settings"], after);
        assert!(changed["revision"].as_u64().unwrap() > detail["revision"].as_u64().unwrap());

        let managed = state.task_store.get(task).unwrap().unwrap();
        assert_eq!(managed.model.as_deref(), Some("grok-4.6"));
        assert_eq!(managed.reasoning_effort.as_deref(), Some("xhigh"));
        assert_eq!(managed.permission_mode.as_deref(), Some("ask"));

        let recorded = state
            .task_runtime
            .execute_mcp_tool(task, "read_current_bot_agent_settings", json!({}))
            .await
            .unwrap();
        let recorded: Value = from_str(&recorded).unwrap();
        assert_eq!(recorded["model"], after["model"]);
        assert_eq!(recorded["reasoningEffort"], after["effort"]);

        let (status, stale) = call(&app, patch(&before, json!({"effort":"low"}))).await;
        assert_eq!(status, StatusCode::CONFLICT, "{stale}");

        let prompt = format!("/api/tasks/{task}/prompts");
        for (key, old) in [
            ("model", "grok-4.5"),
            ("effort", "low"),
            ("speed", "priority"),
            ("permissionMode", "yoloMode"),
        ] {
            let mut expected = after.clone();
            expected[key] = json!(old);
            let body = json!({"prompt": "stale", "expected": expected});
            let (status, stale) = call(&app, post(&prompt, body)).await;
            assert_eq!(status, StatusCode::CONFLICT, "{stale}");
        }

        assert!(leader.requests("session/prompt").is_empty());

        let applied = leader.requests(command);
        assert_eq!(applied.len(), initial + 2);
        assert_eq!(applied[initial]["value"], "grok-4.6");
        assert_eq!(applied[initial + 1]["value"], "xhigh");

        let (status, answer) = call(&app, post(&prompt, json!({"prompt":"real"}))).await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert_eq!(
            leader.wait_for("session/prompt").await["prompt"][0]["text"],
            "real"
        );
        assert_eq!(leader.requests(command), applied);

        let (status, busy) = call(&app, patch(&after, json!({"effort":"low"}))).await;
        assert_eq!(status, StatusCode::CONFLICT, "{busy}");
        assert_eq!(leader.requests(command), applied);
    }

    #[tokio::test]
    async fn the_model_list_names_grok_and_creation_prompting_and_detail_run_through_the_task_surface()
     {
        let root = tempfile::tempdir().unwrap();
        let codex = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "model/list",
            current_model_list_response(),
        )]);
        let (state, leader, _memory, _host) =
            task_state_with_grok(RootedFs::new(root.path()).unwrap(), codex).await;
        let sessions = state.task_sessions.clone();
        let store = state.task_store.clone();
        let app = router(state);

        let (status, models) = call(
            &app,
            Request::get("/api/agent/models?provider=grok")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{models}");
        let grok_models = models["models"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|model| model["provider"] == "grok")
            .collect::<Vec<_>>();
        assert_eq!(grok_models.len(), 2, "{models}");
        assert_eq!(grok_models[0]["model"], "grok-4.6");
        assert_eq!(grok_models[0]["isDefault"], true);
        assert_eq!(grok_models[0]["defaultEffort"], "xhigh");
        assert_eq!(grok_models[0]["speeds"], json!([]));

        let (status, modes) = call(
            &app,
            Request::get("/api/agent/permissions?provider=grok")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{modes}");
        assert_eq!(modes["defaultMode"], "ask");
        assert_eq!(
            modes["options"]
                .as_array()
                .unwrap()
                .iter()
                .map(|option| option["mode"].as_str().unwrap())
                .collect::<Vec<_>>(),
            // Grok's own three, with Caffold's reviewed mode among the ones
            // that keep a protection.
            ["ask", "autoMode", "caffold:decides", "yoloMode"]
        );
        assert_eq!(modes["fixedWhenConversationStarts"], true);

        let (status, created) = call(
            &app,
            post(
                "/api/tasks",
                json!({ "titleSource": "Investigate the Grok bridge", "provider": "grok", "model": "grok-4.5", "effort": "low", "permissionMode": "ask" }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{created}");
        let thread_id = created["detail"]["taskId"].as_str().unwrap().to_string();
        assert_eq!(created["detail"]["provider"], "grok");
        assert_eq!(created["detail"]["model"], "grok-4.5");
        assert_eq!(created["detail"]["reasoningEffort"], "low");
        let asked = leader.wait_for("session/new").await;
        assert_eq!(
            asked["_meta"]["sessionId"], thread_id,
            "the Task is the session Caffold named"
        );
        assert!(asked["_meta"].get("autoMode").is_none());
        assert!(asked["_meta"].get("yoloMode").is_none());
        assert_eq!(
            asked["cwd"],
            root.path().canonicalize().unwrap().display().to_string()
        );
        let managed = store.get(&thread_id).unwrap().expect("the Task is managed");
        assert!(
            matches!(managed.run_by, RunBy::Grok { .. }),
            "{:?}",
            managed.run_by
        );

        let (status, prompted) = call(
            &app,
            post(
                &format!("/api/tasks/{thread_id}/prompts"),
                json!({ "prompt": "List the files here." }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{prompted}");
        let turn_id = prompted["turnId"].as_str().unwrap().to_string();
        assert_eq!(prompted["steered"], false);
        let sent = leader.wait_for("session/prompt").await;
        assert_eq!(sent["sessionId"], thread_id);
        assert_eq!(sent["_meta"]["promptId"], turn_id);
        assert_eq!(sent["prompt"][0]["text"], "List the files here.");
        let snapshot = sessions
            .snapshot(&thread_id)
            .await
            .expect("a watched session");
        assert_eq!(snapshot.active_turn_id.as_deref(), Some(turn_id.as_str()));

        leader
            .notify(
                "session/update",
                update_frame(&thread_id, "e-9", &turn_id, json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "a.rs b.rs" } })),
            )
            .await;
        leader
            .notify(
                "_x.ai/session_notification",
                update_frame(&thread_id, "e-10", &turn_id, json!({ "sessionUpdate": "turn_completed", "prompt_id": turn_id, "stop_reason": "end_turn" })),
            )
            .await;
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let snapshot = sessions
                .snapshot(&thread_id)
                .await
                .expect("a watched session");
            if snapshot.active_turn_id.is_none() {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "the turn ends once the leader says so"
            );
            sleep(Duration::from_millis(10)).await;
        }

        let (status, detail) = call(
            &app,
            Request::get(format!("/api/tasks/{thread_id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{detail}");
        assert_eq!(detail["provider"], "grok");
        let events = detail["events"].as_array().unwrap();
        assert!(
            events
                .iter()
                .any(|event| event.to_string().contains("List the files here.")),
            "the prompt is part of the conversation: {detail}"
        );
        assert!(
            events
                .iter()
                .any(|event| event.to_string().contains("a.rs b.rs")),
            "and so is what the agent answered: {detail}"
        );
    }

    #[tokio::test]
    async fn a_grok_that_cannot_be_reached_is_named_without_hiding_the_other_agents() {
        let root = tempfile::tempdir().unwrap();
        let codex = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "model/list",
            current_model_list_response(),
        )]);
        let (state, _runner) =
            task_state_with_agents(RootedFs::new(root.path()).unwrap(), codex).await;
        let app = router(state);

        let (status, grok) = call(
            &app,
            Request::get("/api/agent/models?provider=grok")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{grok}");
        assert_eq!(grok["models"], json!([]), "{grok}");
        assert!(
            grok["unavailable"]
                .as_str()
                .is_some_and(|message| !message.is_empty()),
            "{grok}"
        );

        let (status, codex) = call(
            &app,
            Request::get("/api/agent/models?provider=codex")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{codex}");
        assert!(
            codex["models"]
                .as_array()
                .unwrap()
                .iter()
                .any(|model| model["provider"] == "codex"),
            "{codex}"
        );

        let (status, refused) = call(
            &app,
            post(
                "/api/tasks",
                json!({ "titleSource": "x", "provider": "grok" }),
            ),
        )
        .await;
        // An agent that cannot be reached answers as one, the way a lost
        // Codex connection or Claude runner does.
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{refused}");
    }

    /// A Grok Task created over HTTP, once the leader holds its session.
    async fn created_grok_task(app: &axum::Router, leader: &MockLeader) -> String {
        let (status, created) = call(
            app,
            post(
                "/api/tasks",
                json!({ "titleSource": "Investigate the Grok bridge", "provider": "grok", "model": "grok-4.5", "effort": "low", "permissionMode": "ask" }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{created}");
        leader.wait_for("session/new").await;
        created["detail"]["taskId"].as_str().unwrap().to_string()
    }

    #[tokio::test]
    async fn a_cold_grok_prompt_reapplies_the_tasks_saved_auto_mode() {
        let root = tempfile::tempdir().unwrap();
        let root_fs = RootedFs::new(root.path()).unwrap();
        let cwd = root_fs.root().display().to_string();
        let (original, bridges) = GrokClient::mock(&root_fs.root().join(".caffold-test"));
        let (original_leader, _) = scripted_leader(bridges);
        let conversation = original
            .start_conversation(
                &cwd,
                &GrokTurnOptions {
                    permission_mode: Some("autoMode".into()),
                    ..GrokTurnOptions::default()
                },
            )
            .await
            .unwrap();
        let thread_id = conversation.id;
        drop(original);
        drop(original_leader);

        let (state, leader, memory, _host) =
            task_state_with_grok(root_fs, CodexThreadClient::mock(Vec::new())).await;
        memory
            .lock()
            .unwrap()
            .cwds
            .insert(thread_id.clone(), cwd.clone());
        let mut task = ManagedTask::new(&thread_id, RunBy::Grok { cwd }, Some(2_000), None, None);
        task.permission_mode = Some("autoMode".into());
        state.task_store.claim(task, 2_000).unwrap();

        let (status, response) = call(
            &router(state.clone()),
            post(
                &format!("/api/tasks/{thread_id}/prompts"),
                json!({ "prompt": "Continue the Task" }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{response}");
        let load = leader.wait_for("session/load").await;
        assert_eq!(load["sessionId"], thread_id);
        assert_eq!(
            load["_meta"],
            json!({ "autoMode": true, "yoloMode": false })
        );
        assert_eq!(
            leader.wait_for("session/prompt").await["sessionId"],
            thread_id
        );
        let snapshot = state.task_sessions.snapshot(&thread_id).await.unwrap();
        assert_eq!(snapshot.permission_mode.as_deref(), Some("autoMode"));
    }

    #[tokio::test]
    async fn a_prompt_while_a_grok_turn_runs_is_steered_into_that_turn() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let app = router(state);
        let thread_id = created_grok_task(&app, &leader).await;
        let (status, first) = call(
            &app,
            post(
                &format!("/api/tasks/{thread_id}/prompts"),
                json!({ "prompt": "List the files here." }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{first}");
        leader.wait_for("session/prompt").await;

        let (status, second) = call(
            &app,
            post(
                &format!("/api/tasks/{thread_id}/prompts"),
                json!({ "prompt": "Only the Rust ones." }),
            ),
        )
        .await;

        assert_eq!(status, StatusCode::OK, "{second}");
        assert_eq!(second["steered"], true);
        assert_eq!(second["turnId"], first["turnId"]);
        let interjected = leader.wait_for("_x.ai/interject").await;
        assert!(
            interjected.to_string().contains("Only the Rust ones."),
            "{interjected}"
        );
        assert_eq!(leader.requests("session/prompt").len(), 1);
    }

    /// What the person says is kept for the approval model under whichever
    /// mode the turn runs, steering included, with the turn that took it. A
    /// picture sent without words adds nothing to read.
    #[tokio::test]
    async fn every_prompt_the_agent_takes_is_kept_with_its_turn() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let app = router(state.clone());
        let thread_id = created_grok_task(&app, &leader).await;

        let (status, first) = call(
            &app,
            post(
                &format!("/api/tasks/{thread_id}/prompts"),
                json!({ "prompt": "List the files here." }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{first}");
        leader.wait_for("session/prompt").await;

        let (status, uploaded) = call(
            &app,
            Request::put(format!(
                "/api/tasks/{thread_id}/uploads/20260926-153012-a1b2/shot.png"
            ))
            .body(Body::from(
                b"\x89PNG\r\n\x1a\nthe rest of the picture".to_vec(),
            ))
            .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{uploaded}");
        let (status, picture) = call(
            &app,
            post(
                &format!("/api/tasks/{thread_id}/prompts"),
                json!({
                    "prompt": "",
                    "imagePaths": [".caffold/uploads/20260926-153012-a1b2/shot.png"],
                }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{picture}");

        let (status, second) = call(
            &app,
            post(
                &format!("/api/tasks/{thread_id}/prompts"),
                json!({ "prompt": "Only the Rust ones." }),
            ),
        )
        .await;

        assert_eq!(status, StatusCode::OK, "{second}");
        assert_eq!(second["steered"], true);
        let turn_id = first["turnId"].as_str().unwrap().to_string();
        assert_eq!(
            state.task_store.recent_prompts(&thread_id).unwrap(),
            vec![
                RecentPrompt {
                    turn_id: turn_id.clone(),
                    prompt: "List the files here.".to_string(),
                },
                RecentPrompt {
                    turn_id,
                    prompt: "Only the Rust ones.".to_string(),
                },
            ]
        );
    }

    #[tokio::test]
    async fn an_uploaded_picture_reaches_grok_inside_the_prompt_that_names_it() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let app = router(state);
        let thread_id = created_grok_task(&app, &leader).await;
        let picture = b"\x89PNG\r\n\x1a\nthe rest of the picture".to_vec();
        let (status, uploaded) = call(
            &app,
            Request::put(format!(
                "/api/tasks/{thread_id}/uploads/20260926-153012-a1b2/shot.png"
            ))
            .body(Body::from(picture.clone()))
            .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{uploaded}");

        let (status, prompted) = call(
            &app,
            post(
                &format!("/api/tasks/{thread_id}/prompts"),
                json!({
                    "prompt": "What is this?",
                    "imagePaths": [".caffold/uploads/20260926-153012-a1b2/shot.png"],
                }),
            ),
        )
        .await;

        assert_eq!(status, StatusCode::OK, "{prompted}");
        let prompt = leader.wait_for("session/prompt").await;
        assert_eq!(
            prompt["prompt"][1],
            json!({
                "type": "image",
                "mimeType": "image/png",
                "data": STANDARD.encode(&picture),
            }),
            "{prompt}"
        );
    }

    #[tokio::test]
    async fn a_prompt_while_grok_says_it_is_working_without_a_turn_starts_one() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let sessions = state.task_sessions.clone();
        let app = router(state);
        let thread_id = created_grok_task(&app, &leader).await;
        leader
            .notify(
                "_x.ai/sessions/changed",
                json!({ "upserted": [{ "sessionId": thread_id, "activity": "working", "resident": true, "yolo": false }], "removed": [] }),
            )
            .await;
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let snapshot = sessions
                .snapshot(&thread_id)
                .await
                .expect("a watched session");
            if snapshot
                .conversation
                .is_some_and(|thread| matches!(thread.status, ThreadStatus::Active { .. }))
            {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "the Task reads as working once the leader says so"
            );
            sleep(Duration::from_millis(10)).await;
        }

        let (status, prompted) = call(
            &app,
            post(
                &format!("/api/tasks/{thread_id}/prompts"),
                json!({ "prompt": "List the files here." }),
            ),
        )
        .await;

        assert_eq!(status, StatusCode::OK, "{prompted}");
        assert_eq!(prompted["steered"], false);
        let sent = leader.wait_for("session/prompt").await;
        assert_eq!(sent["_meta"]["promptId"], prompted["turnId"]);
    }

    #[tokio::test]
    async fn a_grok_stop_while_it_works_without_a_turn_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let sessions = state.task_sessions.clone();
        let app = router(state);
        let thread_id = created_grok_task(&app, &leader).await;
        leader
            .notify(
                "_x.ai/sessions/changed",
                json!({ "upserted": [{ "sessionId": thread_id, "activity": "working", "resident": true, "yolo": false }], "removed": [] }),
            )
            .await;
        let deadline = Instant::now() + Duration::from_secs(5);
        while !sessions
            .snapshot(&thread_id)
            .await
            .and_then(|snapshot| snapshot.conversation)
            .is_some_and(|thread| matches!(thread.status, ThreadStatus::Active { .. }))
        {
            assert!(
                Instant::now() < deadline,
                "the Task reads as working once the leader says so"
            );
            sleep(Duration::from_millis(10)).await;
        }

        let (status, refused) = call(
            &app,
            post(&format!("/api/tasks/{thread_id}/interrupt"), json!({})),
        )
        .await;

        assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");
        assert_eq!(refused["error"]["code"], "task_turn_missing");
    }

    #[tokio::test]
    async fn a_grok_stop_answers_that_it_cancelled_nothing() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let app = router(state);
        let thread_id = created_grok_task(&app, &leader).await;
        let (status, started) = call(
            &app,
            post(
                &format!("/api/tasks/{thread_id}/prompts"),
                json!({ "prompt": "List the files here." }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{started}");
        leader.wait_for("session/prompt").await;

        let (status, stopped) = call(
            &app,
            post(&format!("/api/tasks/{thread_id}/interrupt"), json!({})),
        )
        .await;

        assert_eq!(status, StatusCode::OK, "{stopped}");
        assert_eq!(stopped["cancelledPrompts"], json!([]));
        leader.wait_for_notification("session/cancel").await;
    }

    /// The approvals a Task is waiting on, once there are `count` of them.
    async fn approvals_of(
        runtime: &TaskRuntime,
        thread_id: &str,
        count: usize,
    ) -> Vec<TaskEventRecord> {
        timeout(Duration::from_secs(5), async {
            loop {
                let waiting = runtime.approval_events(thread_id).await;
                if waiting.len() == count {
                    return waiting;
                }
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the waiting list settles")
    }

    /// The question outlives the bridge, the card does not: an approval the
    /// leader asked for is withdrawn while no bridge stands rather than left
    /// for an answer that could go nowhere, and once the Task is opened again
    /// the leader asks again under a new request id, which is what the answer
    /// goes back on.
    #[tokio::test]
    async fn an_approval_waits_across_a_lost_bridge_and_is_answered_on_the_next_one() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let runtime = state.task_runtime.clone();
        let mut signals = runtime.subscribe();
        let app = router(state);

        let (status, created) = call(
            &app,
            post(
                "/api/tasks",
                json!({ "titleSource": "Run the build", "provider": "grok" }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{created}");
        let thread_id = created["detail"]["taskId"].as_str().unwrap().to_string();
        leader.wait_for("session/new").await;
        let (status, prompted) = call(
            &app,
            post(
                &format!("/api/tasks/{thread_id}/prompts"),
                json!({ "prompt": "Build it." }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{prompted}");
        leader.wait_for("session/prompt").await;

        let permission = json!({
            "sessionId": thread_id,
            "toolCall": {
                "toolCallId": "call-9",
                "kind": "execute",
                "title": "Execute `cargo build`",
                "rawInput": { "variant": "Bash", "command": "cargo build" },
                "_meta": { "x.ai/tool": { "name": "run_terminal_command", "kind": "execute" } }
            },
            "options": [
                { "optionId": "allow-once", "name": "once", "kind": "allow_once" },
                { "optionId": "reject-once", "name": "no", "kind": "reject_once" }
            ]
        });
        leader
            .ask(7, "session/request_permission", permission.clone())
            .await;
        let waiting = approvals_of(&runtime, &thread_id, 1).await;
        let payload = waiting[0].payload.as_ref().unwrap();
        assert_eq!(payload["approvalId"], "call-9");
        assert_eq!(payload["command"], "cargo build");

        leader.drop_bridge();
        timeout(Duration::from_secs(5), async {
            loop {
                match signals.recv().await {
                    Ok(TaskRuntimeSignal::SessionUnavailable {
                        thread_id: lost, ..
                    }) if lost == thread_id => {
                        return;
                    }
                    Ok(_) | Err(RecvError::Lagged(_)) => {}
                    Err(RecvError::Closed) => {
                        panic!("the runtime went away")
                    }
                }
            }
        })
        .await
        .expect("the lost bridge is reported");

        approvals_of(&runtime, &thread_id, 0).await;
        let approve = || {
            post(
                &format!("/api/tasks/{thread_id}/approvals/call-9"),
                json!({ "decision": "allow" }),
            )
        };
        let (status, refused) = call(&app, approve()).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");
        assert!(
            refused.to_string().contains("approval_not_found"),
            "{refused}"
        );

        let (status, detail) = call(
            &app,
            Request::get(format!("/api/tasks/{thread_id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{detail}");
        leader.wait_for("session/load").await;
        leader
            .ask(9, "session/request_permission", permission)
            .await;
        approvals_of(&runtime, &thread_id, 1).await;

        let (status, answered) = call(&app, approve()).await;
        assert_eq!(status, StatusCode::OK, "{answered}");
        let reply = timeout(Duration::from_secs(5), async {
            loop {
                let reply = leader.wait_for_notification("<response>").await;
                if reply["id"] == 9 {
                    return reply;
                }
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the answer reaches the bridge that stands now");
        assert_eq!(reply["result"]["outcome"]["outcome"], "selected");
        assert_eq!(reply["result"]["outcome"]["optionId"], "allow-once");
        assert!(runtime.approval_events(&thread_id).await.is_empty());
    }
}

#[cfg(test)]
mod claude_tests {
    //! A Claude Task over the HTTP prompt surface while Claude says it is still
    //! working on something no Caffold turn asked for: a subagent it
    //! backgrounded, the turn it starts on its own to answer that subagent's
    //! report, and the turn it starts for a message that reached it after the
    //! turn it was sent into had ended. The frames are the ones Claude Code
    //! 2.1.274 wrote in each situation.

    use std::path::Path;
    use std::time::Duration;

    use axum::Router;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use serde_json::{Value, json};
    use tokio::time::{Instant, sleep, timeout};

    use crate::agent::claude::{ClaudeRuntimeEvent, ClaudeTurnOptions, MockRunnerHandle};
    use crate::agent::codex::CodexThreadClient;
    use crate::agent::{SessionEventKind, ThreadStatus};
    use crate::app::tasks::TaskState;
    use crate::app::tasks::routes::router;
    use crate::app::tasks::runtime::TaskRuntimeSignal;
    use crate::app::tasks::sessions::{SessionLifecycle, SessionSnapshot};
    use crate::app::tasks::test_support::task_state_with_agents;
    use crate::fs::RootedFs;
    use crate::task_store::{ManagedTask, RunBy};

    use super::http_calls::{call, post};

    const SESSION: &str = "claude-thread-1";
    const WAIT: Duration = Duration::from_secs(5);

    #[tokio::test(start_paused = true)]
    async fn a_claude_task_keeps_the_config_dir_it_was_created_under() {
        let root = tempfile::tempdir().unwrap();
        let config_dirs = tempfile::tempdir().unwrap();
        let work = config_dirs.path().join("work").display().to_string();
        let settings = config_dirs.path().join("settings").display().to_string();
        let (state, runner) = claude_task_under(root.path(), Some(&work)).await;
        let claude = state.task_runtime.claude();
        let cwd = root.path().display().to_string();
        let app = router(state.clone());

        claude.run_new_tasks_under(&settings).await;
        assert_eq!(
            state
                .task_runtime
                .new_task_agent_by_name(Some("claude"), &cwd)
                .await
                .unwrap()
                .run_by(&cwd),
            RunBy::Claude {
                cwd: cwd.clone(),
                config_dir: Some(settings.clone()),
            },
            "a new Task takes what Settings names"
        );

        let (status, started) = call(&app, prompt("Say hello.")).await;
        assert_eq!(status, StatusCode::OK, "{started}");

        claude
            .restart_runtime()
            .await
            .expect("the runtime restarts");
        until(&state, "the restart lets go of the Task", |snapshot| {
            snapshot.lifecycle != SessionLifecycle::Subscribed
        })
        .await;
        let (status, prompted) = call(&app, prompt("Are you still there?")).await;

        assert_eq!(status, StatusCode::OK, "{prompted}");
        let spawn = runner.spawned(SESSION).await.expect("a session again");
        assert_eq!(
            spawn.env.get("CLAUDE_CONFIG_DIR"),
            Some(&work),
            "the Task resumes where its conversation is kept, not where Settings points now"
        );
        let (status, read) = call(&app, detail()).await;
        assert_eq!(status, StatusCode::OK, "{read}");
        assert_eq!(read["task"]["claudeConfigDir"], work.as_str());
    }

    #[tokio::test(start_paused = true)]
    async fn an_uploaded_picture_reaches_claude_inside_the_prompt_that_names_it() {
        let root = tempfile::tempdir().unwrap();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let picture = b"\x89PNG\r\n\x1a\nthe rest of the picture".to_vec();
        let shot = ".caffold/uploads/20260926-153012-a1b2/shot.png";
        let (status, _) = call(&app, detail()).await;
        assert_eq!(status, StatusCode::OK);
        until_task_directory_is_ready(&state, root.path()).await;
        let (status, uploaded) = call(
            &app,
            Request::put(format!(
                "/api/tasks/{SESSION}/{}",
                shot.replace(".caffold/", "")
            ))
            .body(Body::from(picture.clone()))
            .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{uploaded}");
        let words = format!("What is this?\n\nAttached files:\n- {shot}");

        let (status, prompted) = call(
            &app,
            post(
                &format!("/api/tasks/{SESSION}/prompts"),
                json!({ "prompt": words, "imagePaths": [shot] }),
            ),
        )
        .await;

        assert_eq!(status, StatusCode::OK, "{prompted}");
        let heard = runner
            .heard(SESSION)
            .await
            .into_iter()
            .find(|frame| frame["message"]["content"][0]["text"] == words.as_str())
            .expect("the prompt reaches Claude with the path in its words");
        assert_eq!(heard["message"]["content"][1]["type"], "image");
        assert_eq!(
            heard["message"]["content"][1]["source"],
            json!({
                "type": "base64",
                "media_type": "image/png",
                "data": STANDARD.encode(&picture),
            })
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_that_names_a_file_as_a_picture_it_is_not_reaches_no_agent() {
        let root = tempfile::tempdir().unwrap();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let notes = ".caffold/uploads/20260926-153012-a1b2/notes.png";
        let (status, detail) = call(&app, detail()).await;
        assert_eq!(status, StatusCode::OK, "{detail}");
        until_task_directory_is_ready(&state, root.path()).await;
        let (status, uploaded) = call(
            &app,
            Request::put(format!(
                "/api/tasks/{SESSION}/{}",
                notes.replace(".caffold/", "")
            ))
            .body(Body::from("plain words"))
            .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{uploaded}");

        let (status, refused) = call(
            &app,
            post(
                &format!("/api/tasks/{SESSION}/prompts"),
                json!({ "prompt": "Look.", "imagePaths": [notes] }),
            ),
        )
        .await;

        assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");
        assert_eq!(refused["error"]["code"], "invalid_task_image");
        assert!(
            !runner
                .heard(SESSION)
                .await
                .iter()
                .any(|frame| frame["type"] == "user"),
            "nothing is sent"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_while_a_backgrounded_subagent_keeps_claude_working_starts_a_new_turn() {
        let root = tempfile::tempdir().unwrap();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (status, launched) = call(&app, prompt("Start the subagent.")).await;
        assert_eq!(status, StatusCode::OK, "{launched}");
        background_a_subagent(&runner).await;
        until(
            &state,
            "the launching turn ends while Claude still says it is working",
            ended_while_working,
        )
        .await;

        let (status, prompted) = call(&app, prompt("Meanwhile, list the files.")).await;

        assert_eq!(status, StatusCode::OK, "{prompted}");
        assert_eq!(prompted["steered"], false);
        assert_ne!(prompted["turnId"], launched["turnId"]);
        assert!(
            runner
                .heard(SESSION)
                .await
                .iter()
                .any(|frame| frame["type"] == "user" && frame["uuid"] == prompted["turnId"]),
            "the prompt reaches Claude under the turn it opened"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_during_the_turn_claude_starts_for_a_subagents_report_joins_that_turn() {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().display().to_string();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (status, launched) = call(&app, prompt("Start the subagent.")).await;
        assert_eq!(status, StatusCode::OK, "{launched}");
        background_a_subagent(&runner).await;
        until(
            &state,
            "the launching turn ends while Claude still says it is working",
            ended_while_working,
        )
        .await;
        answer_the_report_on_its_own(&state, &runner, &cwd, launched["turnId"].as_str().unwrap())
            .await;
        until(
            &state,
            "the turn Claude started for the report is the running turn",
            |snapshot| snapshot.active_turn_id.as_deref() == Some("report-1"),
        )
        .await;

        let (status, prompted) = call(&app, prompt("Also list the files.")).await;

        assert_eq!(status, StatusCode::OK, "{prompted}");
        assert_eq!(prompted["steered"], true);
        assert_eq!(prompted["turnId"], "report-1");
        assert!(
            runner
                .heard(SESSION)
                .await
                .iter()
                .any(|frame| frame["message"]["content"][0]["text"] == "Also list the files."),
            "the message reaches Claude"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_sent_while_claude_files_its_report_waits_and_joins_that_turn() {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().display().to_string();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (status, launched) = call(&app, prompt("Start the subagent.")).await;
        assert_eq!(status, StatusCode::OK, "{launched}");
        background_a_subagent(&runner).await;
        until(
            &state,
            "the launching turn ends while Claude still says it is working",
            ended_while_working,
        )
        .await;
        runner.say(SESSION, report_frame()).await;
        runner.say(SESSION, init_frame()).await;
        in_a_turn_of_its_own(&state).await;

        let mut prompting = tokio::spawn({
            let app = app.clone();
            async move { call(&app, prompt("Also list the files.")).await }
        });
        // On the paused clock this runs out only once the request can go no
        // further, so a request that has not yet started cannot pass for one
        // that is waiting.
        timeout(Duration::from_millis(50), &mut prompting)
            .await
            .expect_err("held while the report is not on disk");
        assert!(
            !runner
                .heard(SESSION)
                .await
                .iter()
                .any(|frame| frame["message"]["content"][0]["text"] == "Also list the files."),
            "nothing reaches Claude while the report is not on disk"
        );

        state.task_runtime.claude().write_test_transcript(
            &cwd,
            SESSION,
            &filed_report(launched["turnId"].as_str().unwrap()),
        );
        let (status, prompted) = prompting.await.expect("the prompt request finishes");

        assert_eq!(status, StatusCode::OK, "{prompted}");
        assert_eq!(prompted["steered"], true);
        assert_eq!(prompted["turnId"], "report-1");
        assert!(
            runner
                .heard(SESSION)
                .await
                .iter()
                .any(|frame| frame["message"]["content"][0]["text"] == "Also list the files."),
            "the message reaches Claude"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_during_the_turn_claude_starts_for_a_subagents_hand_back_joins_that_turn() {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().display().to_string();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (status, launched) = call(&app, prompt("Start the subagent.")).await;
        assert_eq!(status, StatusCode::OK, "{launched}");
        background_a_subagent(&runner).await;
        until(
            &state,
            "the launching turn ends while Claude still says it is working",
            ended_while_working,
        )
        .await;
        runner.say(SESSION, init_frame()).await;
        state.task_runtime.claude().write_test_transcript(
            &cwd,
            SESSION,
            &filed_hand_back(launched["turnId"].as_str().unwrap()),
        );
        runner
            .say(
                SESSION,
                json!({ "type": "assistant", "uuid": "answer-1", "session_id": SESSION, "parent_tool_use_id": null, "message": { "id": "message-3", "role": "assistant", "content": [{ "type": "text", "text": "It slept." }] } }),
            )
            .await;
        until(
            &state,
            "the turn Claude started for the hand-back is the running turn",
            |snapshot| snapshot.active_turn_id.as_deref() == Some("handback-1"),
        )
        .await;

        let (status, prompted) = call(&app, prompt("Also list the files.")).await;

        assert_eq!(status, StatusCode::OK, "{prompted}");
        assert_eq!(prompted["steered"], true);
        assert_eq!(prompted["turnId"], "handback-1");
        assert!(
            runner
                .heard(SESSION)
                .await
                .iter()
                .any(|frame| frame["message"]["content"][0]["text"] == "Also list the files."),
            "the message reaches Claude"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_during_the_turn_a_report_opens_after_the_hand_back_turn_joins_it() {
        // As Claude Code 2.1.274 does it: the report comes while the turn
        // taking the subagent's hand-back is working and not yet named, and
        // that turn ends before taking it in, so the report opens a turn of
        // its own at once.
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().display().to_string();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (status, launched) = call(&app, prompt("Start the subagent.")).await;
        assert_eq!(status, StatusCode::OK, "{launched}");
        let launch = launched["turnId"].as_str().unwrap().to_string();
        background_a_subagent(&runner).await;
        until(
            &state,
            "the launching turn ends while Claude still says it is working",
            ended_while_working,
        )
        .await;

        runner.say(SESSION, init_frame()).await;
        in_a_turn_of_its_own(&state).await;
        runner.say(SESSION, report_frame()).await;
        state
            .task_runtime
            .claude()
            .write_test_transcript(&cwd, SESSION, &filed_hand_back(&launch));
        runner
            .say(
                SESSION,
                json!({ "type": "assistant", "uuid": "answer-1", "session_id": SESSION, "parent_tool_use_id": null, "message": { "id": "message-3", "role": "assistant", "content": [{ "type": "text", "text": "It slept." }] } }),
            )
            .await;
        until(
            &state,
            "the turn Claude started for the hand-back is the running turn",
            |snapshot| snapshot.active_turn_id.as_deref() == Some("handback-1"),
        )
        .await;
        runner
            .say(
                SESSION,
                json!({ "type": "result", "subtype": "success", "is_error": false, "stop_reason": "end_turn", "session_id": SESSION }),
            )
            .await;
        until(&state, "the hand-back turn ends", |snapshot| {
            snapshot.active_turn_id.is_none()
        })
        .await;

        runner.say(SESSION, init_frame()).await;
        in_a_turn_of_its_own(&state).await;
        state.task_runtime.claude().write_test_transcript(
            &cwd,
            SESSION,
            &filed_hand_back_and_report(&launch),
        );
        runner
            .say(
                SESSION,
                json!({ "type": "assistant", "uuid": "answer-2", "session_id": SESSION, "parent_tool_use_id": null, "message": { "id": "message-4", "role": "assistant", "content": [{ "type": "text", "text": "Noted." }] } }),
            )
            .await;
        until(
            &state,
            "the turn the report opened is the running turn",
            |snapshot| snapshot.active_turn_id.as_deref() == Some("report-1"),
        )
        .await;

        let (status, prompted) = call(&app, prompt("Also list the files.")).await;

        assert_eq!(status, StatusCode::OK, "{prompted}");
        assert_eq!(prompted["steered"], true);
        assert_eq!(prompted["turnId"], "report-1");
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_during_a_turn_claude_began_with_nothing_to_name_it_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (status, launched) = call(&app, prompt("Start the subagent.")).await;
        assert_eq!(status, StatusCode::OK, "{launched}");
        background_a_subagent(&runner).await;
        until(
            &state,
            "the launching turn ends while Claude still says it is working",
            ended_while_working,
        )
        .await;
        runner.say(SESSION, init_frame()).await;
        in_a_turn_of_its_own(&state).await;
        // Speaking with nothing on disk to name the turn by is what leaves it
        // unnamed, while the backgrounded subagent could still hand back.
        runner
            .say(
                SESSION,
                json!({ "type": "assistant", "uuid": "answer-1", "session_id": SESSION, "parent_tool_use_id": null, "message": { "id": "message-3", "role": "assistant", "content": [{ "type": "text", "text": "Checking." }] } }),
            )
            .await;

        let (status, refused) = call(&app, prompt("Also list the files.")).await;

        assert_eq!(status, StatusCode::CONFLICT, "{refused}");
        assert!(
            refused.to_string().contains("began on its own"),
            "{refused}"
        );
        assert!(
            !runner
                .heard(SESSION)
                .await
                .iter()
                .any(|frame| frame["message"]["content"][0]["text"] == "Also list the files."),
            "nothing is sent beside Claude's turn"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_while_claude_answers_a_message_that_missed_its_turn_joins_that_turn() {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().display().to_string();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (story, late) = steer_too_late(&state, &app, &runner).await;
        runner.say(SESSION, init_frame()).await;
        in_a_turn_of_its_own(&state).await;
        state.task_runtime.claude().write_test_transcript(
            &cwd,
            SESSION,
            &filed_late_message(&story, &late),
        );

        let (status, prompted) = call(&app, prompt("And list the files.")).await;

        assert_eq!(status, StatusCode::OK, "{prompted}");
        assert_eq!(prompted["steered"], true);
        assert_eq!(prompted["turnId"], late.as_str());
        assert!(
            runner
                .heard(SESSION)
                .await
                .iter()
                .any(|frame| frame["message"]["content"][0]["text"] == "And list the files."),
            "the message reaches Claude"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_delegated_prompt_selected_while_idle_joins_the_turn_claude_has_started() {
        let root = tempfile::tempdir().unwrap();
        // The driver receives the first prompt, while its running event has
        // not yet reached the Task's cached session.
        let (state, runner) = open_claude_task(root.path(), None).await;
        let app = router(state.clone());
        let (status, first) = call(&app, prompt("Start the first turn.")).await;
        assert_eq!(status, StatusCode::OK, "{first}");
        let cached = state.task_sessions.snapshot(SESSION).await.unwrap();
        assert_eq!(cached.conversation.unwrap().status, ThreadStatus::Idle);

        let response = state
            .task_runtime
            .execute_mcp_tool(
                SESSION,
                "send_task_prompt",
                json!({"taskId": SESSION, "prompt": "Include the release date."}),
            )
            .await
            .unwrap();
        let accepted: Value = serde_json::from_str(&response).unwrap();
        assert_eq!(accepted["steered"], true);
        assert_eq!(accepted["turnId"], first["turnId"]);
        assert!(accepted.get("appliedSettings").is_none());
        let prompts = runner.prompts(SESSION).await;
        assert_eq!(prompts.len(), 2);
        let delivered = prompts[1]["message"]["content"][0]["text"]
            .as_str()
            .unwrap();
        assert!(delivered.contains(accepted["requestId"].as_str().unwrap()));
        assert!(delivered.ends_with("Include the release date."));
    }

    #[tokio::test(start_paused = true)]
    async fn a_follow_up_selected_for_a_finished_claude_turn_is_sent_once_to_a_new_turn() {
        let root = tempfile::tempdir().unwrap();
        let (state, runner) = open_claude_task(root.path(), None).await;
        let app = router(state.clone());
        let generation = state
            .task_runtime
            .task_agent(SESSION)
            .await
            .unwrap()
            .generation();
        let mut events = state.task_runtime.claude().subscribe();
        let (status, first) = call(&app, prompt("Start the first turn.")).await;
        assert_eq!(status, StatusCode::OK, "{first}");
        for frame in [
            running_frame(),
            init_frame(),
            json!({
                "type": "result",
                "subtype": "success",
                "is_error": false,
                "stop_reason": "end_turn",
                "session_id": SESSION,
            }),
            json!({
                "type": "system",
                "subtype": "session_state_changed",
                "state": "idle",
                "session_id": SESSION,
            }),
        ] {
            runner.say(SESSION, frame).await;
        }

        // Deliver the start to TaskSessions and hold back the end. The route
        // selects the first turn, while the native driver already sees idle.
        timeout(WAIT, async {
            let mut ended = false;
            loop {
                let ClaudeRuntimeEvent::Session(event) = events.recv().await.unwrap() else {
                    continue;
                };
                match &event.kind {
                    SessionEventKind::TurnEnded { .. } => ended = true,
                    SessionEventKind::ActivityChanged {
                        status: ThreadStatus::Idle,
                    }
                    | SessionEventKind::StatusChanged {
                        status: ThreadStatus::Idle,
                    } if ended => break,
                    _ if !ended => {
                        state
                            .task_sessions
                            .apply_session_event_with_outcome(generation, &event)
                            .await;
                    }
                    _ => {}
                }
            }
        })
        .await
        .expect("Claude finished before the follow-up reached it");
        let cached = state.task_sessions.snapshot(SESSION).await.unwrap();
        assert_eq!(cached.active_turn_id.as_deref(), first["turnId"].as_str());
        assert!(matches!(
            cached.conversation.unwrap().status,
            ThreadStatus::Active { .. }
        ));

        let (status, next) = call(&app, prompt("Continue in the next turn.")).await;
        assert_eq!(status, StatusCode::OK, "{next}");
        assert_eq!(next["steered"], false);
        assert_ne!(next["turnId"], first["turnId"]);
        let prompts = runner.prompts(SESSION).await;
        assert_eq!(prompts.len(), 2);
        assert_eq!(prompts[0]["uuid"], first["turnId"]);
        assert_eq!(prompts[1]["uuid"], next["turnId"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_message_that_missed_its_turn_shows_as_the_start_of_the_turn_that_answers_it() {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().display().to_string();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (story, late) = steer_too_late(&state, &app, &runner).await;
        answer_the_late_message(&state, &runner, &cwd, &story, &late).await;

        let deadline = Instant::now() + WAIT;
        loop {
            let (status, detail) = call(
                &app,
                Request::get(format!("/api/tasks/{SESSION}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{detail}");
            let messages = detail["events"]
                .as_array()
                .expect("the detail lists its events")
                .iter()
                .filter(|event| event["type"] == "user_message")
                .map(|event| {
                    (
                        event["payload"]["turnId"]
                            .as_str()
                            .unwrap_or_default()
                            .to_string(),
                        event["payload"]["itemId"]
                            .as_str()
                            .unwrap_or_default()
                            .to_string(),
                    )
                })
                .collect::<Vec<_>>();
            let late_messages = messages
                .iter()
                .filter(|(_, item)| item.starts_with(late.as_str()))
                .collect::<Vec<_>>();
            // A snapshot that claims its extent is one a page already showing
            // the message inside the earlier turn takes it out of.
            if late_messages == [&(late.clone(), format!("{late}:prompt"))]
                && detail["eventsRange"].is_object()
            {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "the late message shows once, opening its own turn, in a snapshot that claims \
                 its extent: {messages:?} {}",
                detail["eventsRange"]
            );
            sleep(Duration::from_millis(20)).await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_after_the_claude_runtime_restarted_resumes_the_task() {
        let root = tempfile::tempdir().unwrap();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (status, started) = call(&app, prompt("Say hello.")).await;
        assert_eq!(status, StatusCode::OK, "{started}");

        state
            .task_runtime
            .claude()
            .restart_runtime()
            .await
            .expect("the runtime restarts");
        until(&state, "the restart lets go of the Task", |snapshot| {
            snapshot.lifecycle != SessionLifecycle::Subscribed
        })
        .await;
        let (status, prompted) = call(&app, prompt("Are you still there?")).await;

        assert_eq!(status, StatusCode::OK, "{prompted}");
        let spawn = runner.spawned(SESSION).await.expect("a session again");
        assert!(
            spawn
                .argv
                .windows(2)
                .any(|pair| pair[0] == "--resume" && pair[1] == SESSION),
            "the conversation is resumed: {:?}",
            spawn.argv
        );
        assert!(
            runner
                .prompts(SESSION)
                .await
                .iter()
                .any(|frame| frame["uuid"] == prompted["turnId"]),
            "the prompt reaches the resumed session"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_after_the_task_was_archived_and_restored_resumes_it() {
        let root = tempfile::tempdir().unwrap();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (status, started) = call(&app, prompt("Tell me a story.")).await;
        assert_eq!(status, StatusCode::OK, "{started}");
        for frame in [
            running_frame(),
            init_frame(),
            json!({ "type": "result", "subtype": "success", "is_error": false, "stop_reason": "end_turn", "session_id": SESSION }),
            json!({ "type": "system", "subtype": "session_state_changed", "state": "idle", "session_id": SESSION }),
        ] {
            runner.say(SESSION, frame).await;
        }
        state.task_runtime.claude().write_test_transcript(
            &root.path().display().to_string(),
            SESSION,
            &filed_story(started["turnId"].as_str().unwrap()),
        );
        until(&state, "the turn ends and Claude is idle", |snapshot| {
            snapshot.active_turn_id.is_none()
                && snapshot
                    .conversation
                    .as_ref()
                    .is_some_and(|thread| !matches!(thread.status, ThreadStatus::Active { .. }))
        })
        .await;

        let (status, archived) = call(
            &app,
            post(&format!("/api/tasks/{SESSION}/archive"), json!({})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{archived}");
        let (status, restored) = call(
            &app,
            post(&format!("/api/tasks/{SESSION}/restore"), json!({})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{restored}");
        let (status, prompted) = call(&app, prompt("Are you still there?")).await;

        assert_eq!(status, StatusCode::OK, "{prompted}");
        let spawn = runner.spawned(SESSION).await.expect("a session again");
        assert!(
            spawn
                .argv
                .windows(2)
                .any(|pair| pair[0] == "--resume" && pair[1] == SESSION),
            "the conversation is resumed: {:?}",
            spawn.argv
        );
        assert!(
            runner
                .prompts(SESSION)
                .await
                .iter()
                .any(|frame| frame["uuid"] == prompted["turnId"]),
            "the prompt reaches the resumed session"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_stop_while_claude_is_idle_is_refused_without_reaching_it() {
        let root = tempfile::tempdir().unwrap();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (status, started) = call(&app, prompt("Say hello.")).await;
        assert_eq!(status, StatusCode::OK, "{started}");
        for frame in [
            running_frame(),
            init_frame(),
            json!({ "type": "result", "subtype": "success", "is_error": false, "stop_reason": "end_turn", "session_id": SESSION }),
            json!({ "type": "system", "subtype": "session_state_changed", "state": "idle", "session_id": SESSION }),
        ] {
            runner.say(SESSION, frame).await;
        }
        until(&state, "the turn ends and Claude is idle", |snapshot| {
            snapshot.active_turn_id.is_none()
                && snapshot
                    .conversation
                    .as_ref()
                    .is_some_and(|thread| !matches!(thread.status, ThreadStatus::Active { .. }))
        })
        .await;

        let (status, refused) = call(
            &app,
            post(&format!("/api/tasks/{SESSION}/interrupt"), json!({})),
        )
        .await;

        assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");
        assert_eq!(refused["error"]["code"], "task_turn_missing");
        assert!(
            runner
                .heard(SESSION)
                .await
                .iter()
                .all(|frame| frame["request"]["subtype"] != "interrupt")
        );
    }

    #[tokio::test(start_paused = true)]
    async fn stopping_while_claude_answers_a_message_that_missed_its_turn_stops_that_turn() {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().display().to_string();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (story, late) = steer_too_late(&state, &app, &runner).await;
        answer_the_late_message(&state, &runner, &cwd, &story, &late).await;
        until(
            &state,
            "the turn Claude runs for the late message is the running turn",
            |snapshot| snapshot.active_turn_id.as_deref() == Some(late.as_str()),
        )
        .await;

        let (status, stopped) = stop_the_task(&app, &runner, &[]).await;

        assert_eq!(status, StatusCode::OK, "{stopped}");
    }

    #[tokio::test(start_paused = true)]
    async fn a_stop_while_only_a_backgrounded_subagent_works_reaches_claude() {
        // As Claude Code 2.1.274 takes it: with no turn open, a stop ends the
        // subagent it sent to the background, and Claude goes idle.
        let root = tempfile::tempdir().unwrap();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (status, launched) = call(&app, prompt("Start the subagent.")).await;
        assert_eq!(status, StatusCode::OK, "{launched}");
        background_a_subagent(&runner).await;
        until(
            &state,
            "the launching turn ends while Claude still says it is working",
            ended_while_working,
        )
        .await;

        let (status, stopped) = stop_the_task(&app, &runner, &[]).await;

        assert_eq!(status, StatusCode::OK, "{stopped}");
        assert_eq!(stopped["cancelledPrompts"], json!([]));
    }

    #[tokio::test(start_paused = true)]
    async fn a_stop_answers_with_the_messages_it_cancelled_and_draws_them_no_more() {
        // As Claude Code 2.1.274 answers a stop that cancels what waits behind
        // the turn: by the uuids the cancelled messages went out with. The
        // turn never takes them in, so its transcript holds nothing of them.
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().display().to_string();
        let (state, runner) = claude_task(root.path()).await;
        let app = router(state.clone());
        let (status, started) = call(&app, prompt("Tell me a story.")).await;
        assert_eq!(status, StatusCode::OK, "{started}");
        let story = started["turnId"].as_str().unwrap().to_string();
        runner.say(SESSION, running_frame()).await;
        runner.say(SESSION, init_frame()).await;
        until(&state, "the story turn is running", |snapshot| {
            snapshot.active_turn_id.as_deref() == Some(story.as_str())
        })
        .await;
        let (status, steered) = call(&app, prompt("Also say pong.")).await;
        assert_eq!(status, StatusCode::OK, "{steered}");
        let late = runner
            .heard(SESSION)
            .await
            .into_iter()
            .find(|frame| frame["message"]["content"][0]["text"] == "Also say pong.")
            .expect("the message reaches Claude")["uuid"]
            .as_str()
            .unwrap()
            .to_string();

        let (status, stopped) = stop_the_task(&app, &runner, &[late.as_str()]).await;

        assert_eq!(status, StatusCode::OK, "{stopped}");
        let asked = runner
            .heard(SESSION)
            .await
            .into_iter()
            .find(|frame| frame["request"]["subtype"] == "interrupt")
            .expect("the stop reaches Claude");
        assert_eq!(
            asked["request"]["cancel_queued"], true,
            "nothing waiting behind the turn runs once it stops"
        );
        assert_eq!(
            stopped["cancelledPrompts"],
            json!([{ "prompt": "Also say pong." }])
        );

        state
            .task_runtime
            .claude()
            .write_test_transcript(&cwd, SESSION, &filed_story(&story));
        runner.say(SESSION, stopped_result_frame()).await;
        let deadline = Instant::now() + WAIT;
        loop {
            let (status, detail) = call(
                &app,
                Request::get(format!("/api/tasks/{SESSION}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{detail}");
            let messages = detail["events"]
                .as_array()
                .expect("the detail lists its events")
                .iter()
                .filter(|event| event["type"] == "user_message")
                .map(|event| {
                    event["payload"]["itemId"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string()
                })
                .collect::<Vec<_>>();
            if messages == [format!("{story}:prompt")] && detail["eventsRange"].is_object() {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "the cancelled message leaves the stopped turn, in a snapshot that claims its \
                 extent: {messages:?} {}",
                detail["eventsRange"]
            );
            sleep(Duration::from_millis(20)).await;
        }
    }

    /// A Claude Task whose session startup has recovered from the stand-in runner.
    async fn claude_task(root: &Path) -> (TaskState, MockRunnerHandle) {
        claude_task_under(root, None).await
    }

    /// Recover the stand-in runner's session for a Task created under `config_dir`.
    async fn claude_task_under(
        root: &Path,
        config_dir: Option<&str>,
    ) -> (TaskState, MockRunnerHandle) {
        let (state, runner) = open_claude_task(root, config_dir).await;
        // For this idle runner, startup recovery publishes SessionChanged.
        // A later context report can release the subscription before setup returns.
        let mut signals = state.task_runtime.subscribe();
        state.task_runtime.watch_claude();
        let recovered = timeout(WAIT, async {
            loop {
                let signal = signals.recv().await.expect("receive a Task runtime signal");
                if let TaskRuntimeSignal::SessionChanged {
                    thread_id,
                    snapshot,
                } = signal
                    && thread_id == SESSION
                {
                    break snapshot;
                }
            }
        })
        .await
        .expect("startup publishes the recovered Claude Task");
        assert_eq!(
            recovered.lifecycle,
            SessionLifecycle::Subscribed,
            "{recovered:?}"
        );
        (state, runner)
    }

    async fn open_claude_task(
        root: &Path,
        config_dir: Option<&str>,
    ) -> (TaskState, MockRunnerHandle) {
        let (state, runner) = task_state_with_agents(
            RootedFs::new(root).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let cwd = root.display().to_string();
        state
            .task_store
            .claim(
                ManagedTask {
                    run_by: RunBy::Claude {
                        cwd: cwd.clone(),
                        config_dir: config_dir.map(str::to_string),
                    },
                    ..ManagedTask::new(SESSION, RunBy::Codex, Some(1_000), None, None)
                },
                1,
            )
            .unwrap();
        state
            .task_runtime
            .claude()
            .open_conversation(SESSION, &cwd, config_dir, &ClaudeTurnOptions::default())
            .await
            .expect("the conversation opens");
        (state, runner)
    }

    /// The turn that backgrounds a subagent: Claude says it is running,
    /// launches the subagent, answers, and ends the turn without saying idle.
    async fn background_a_subagent(runner: &MockRunnerHandle) {
        for frame in [
            running_frame(),
            init_frame(),
            json!({ "type": "assistant", "uuid": "launch-1", "session_id": SESSION, "parent_tool_use_id": null, "message": { "id": "message-1", "role": "assistant", "content": [{ "type": "tool_use", "id": "toolu_agent", "name": "Agent", "input": { "description": "Sleep", "prompt": "Run `sleep 20`.", "run_in_background": true } }] } }),
            json!({ "type": "system", "subtype": "task_started", "task_id": "agent-task-1", "tool_use_id": "toolu_agent", "description": "Sleep", "task_type": "local_agent", "is_backgrounded": true, "session_id": SESSION }),
            json!({ "type": "user", "uuid": "launch-2", "session_id": SESSION, "parent_tool_use_id": null, "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "toolu_agent", "content": "Async agent launched successfully." }] } }),
            json!({ "type": "assistant", "uuid": "launch-3", "session_id": SESSION, "parent_tool_use_id": null, "message": { "id": "message-2", "role": "assistant", "content": [{ "type": "text", "text": "started" }] } }),
            json!({ "type": "result", "subtype": "success", "is_error": false, "stop_reason": "end_turn", "session_id": SESSION }),
        ] {
            runner.say(SESSION, frame).await;
        }
    }

    /// The subagent's report, answered the way Claude answers it on its own:
    /// it says the task finished, starts a turn, files the report as that
    /// turn's prompt, and begins answering. The prompt row lands in the
    /// transcript after `init`, before the first answer.
    async fn answer_the_report_on_its_own(
        state: &TaskState,
        runner: &MockRunnerHandle,
        cwd: &str,
        launch_turn: &str,
    ) {
        runner.say(SESSION, report_frame()).await;
        runner.say(SESSION, init_frame()).await;
        state
            .task_runtime
            .claude()
            .write_test_transcript(cwd, SESSION, &filed_report(launch_turn));
        runner
            .say(
                SESSION,
                json!({ "type": "assistant", "uuid": "answer-1", "session_id": SESSION, "parent_tool_use_id": null, "message": { "id": "message-3", "role": "assistant", "content": [{ "type": "tool_use", "id": "toolu_bash", "name": "Bash", "input": { "command": "sleep 4" } }] } }),
            )
            .await;
    }

    /// A turn Caffold opens and a message sent into it that Claude takes in
    /// only once that turn has ended: the turn writes its answer with no tool
    /// call after the message arrives, so the message has nowhere to join it.
    /// Answers that turn's id and the uuid the late message went out under.
    async fn steer_too_late(
        state: &TaskState,
        app: &Router,
        runner: &MockRunnerHandle,
    ) -> (String, String) {
        let (status, started) = call(app, prompt("Tell me a story.")).await;
        assert_eq!(status, StatusCode::OK, "{started}");
        let story = started["turnId"].as_str().unwrap().to_string();
        runner.say(SESSION, running_frame()).await;
        runner.say(SESSION, init_frame()).await;
        until(state, "the story turn is running", |snapshot| {
            snapshot.active_turn_id.as_deref() == Some(story.as_str())
        })
        .await;

        let (status, steered) = call(app, prompt("Also say pong.")).await;
        assert_eq!(status, StatusCode::OK, "{steered}");
        assert_eq!(
            steered["turnId"],
            story.as_str(),
            "sent into the story turn"
        );
        let late = runner
            .heard(SESSION)
            .await
            .into_iter()
            .find(|frame| frame["message"]["content"][0]["text"] == "Also say pong.")
            .expect("the message reaches Claude")["uuid"]
            .as_str()
            .unwrap()
            .to_string();

        for frame in [
            json!({ "type": "assistant", "uuid": "story-1", "session_id": SESSION, "parent_tool_use_id": null, "message": { "id": "message-1", "role": "assistant", "content": [{ "type": "text", "text": "Once upon a time." }] } }),
            json!({ "type": "result", "subtype": "success", "is_error": false, "stop_reason": "end_turn", "session_id": SESSION }),
        ] {
            runner.say(SESSION, frame).await;
        }
        until(state, "the story turn ends", |snapshot| {
            snapshot.active_turn_id.is_none()
        })
        .await;
        (story, late)
    }

    /// Claude answering the late message as a turn of its own: it starts the
    /// turn, files the message as that turn's prompt, and begins answering.
    async fn answer_the_late_message(
        state: &TaskState,
        runner: &MockRunnerHandle,
        cwd: &str,
        story: &str,
        late: &str,
    ) {
        runner.say(SESSION, init_frame()).await;
        state.task_runtime.claude().write_test_transcript(
            cwd,
            SESSION,
            &filed_late_message(story, late),
        );
        runner
            .say(
                SESSION,
                json!({ "type": "assistant", "uuid": "pong-1", "session_id": SESSION, "parent_tool_use_id": null, "message": { "id": "message-2", "role": "assistant", "content": [{ "type": "text", "text": "pong" }] } }),
            )
            .await;
    }

    /// What Claude has written down once it took in the late message: the
    /// story turn, and the message as the prompt of a turn of its own, filed
    /// under the uuid it was sent with.
    fn filed_late_message(story: &str, late: &str) -> String {
        [
            json!({ "type": "user", "uuid": story, "timestamp": "2026-09-19T12:27:40.000Z", "promptSource": "sdk", "promptId": "prompt-1", "parentUuid": null, "message": { "role": "user", "content": [{ "type": "text", "text": "Tell me a story." }] } }),
            json!({ "type": "assistant", "uuid": "story-1", "timestamp": "2026-09-19T12:27:58.635Z", "promptId": "prompt-1", "parentUuid": story, "message": { "id": "message-1", "role": "assistant", "content": [{ "type": "text", "text": "Once upon a time." }] } }),
            json!({ "type": "queue-operation", "operation": "dequeue", "timestamp": "2026-09-19T12:27:58.640Z", "sessionId": SESSION }),
            json!({ "type": "user", "uuid": late, "timestamp": "2026-09-19T12:27:58.643Z", "promptSource": "sdk", "promptId": "prompt-2", "parentUuid": "story-1", "message": { "role": "user", "content": [{ "type": "text", "text": "Also say pong." }] } }),
        ]
        .iter()
        .map(|row| format!("{row}\n"))
        .collect()
    }

    /// What Claude has written down of the story turn: its prompt, and
    /// nothing of a message a stop cancelled before the turn took it in.
    fn filed_story(story: &str) -> String {
        format!(
            "{}\n",
            json!({ "type": "user", "uuid": story, "timestamp": "2026-09-20T00:43:22.000Z", "promptSource": "sdk", "promptId": "prompt-1", "parentUuid": null, "message": { "role": "user", "content": [{ "type": "text", "text": "Tell me a story." }] } })
        )
    }

    fn running_frame() -> Value {
        json!({ "type": "system", "subtype": "session_state_changed", "state": "running", "session_id": SESSION })
    }

    /// Claude saying the subagent finished.
    fn report_frame() -> Value {
        json!({ "type": "system", "subtype": "task_notification", "task_id": "agent-task-1", "tool_use_id": "toolu_agent", "status": "completed", "output_file": "", "summary": "Sleep", "session_id": SESSION })
    }

    /// What Claude has written down once it filed the subagent's report: the
    /// launching prompt, and the report as a prompt of its own.
    fn filed_report(launch_turn: &str) -> String {
        [
            json!({ "type": "user", "uuid": launch_turn, "timestamp": "2026-09-19T02:58:32.562Z", "promptSource": "sdk", "promptId": "prompt-1", "parentUuid": null, "message": { "role": "user", "content": [{ "type": "text", "text": "Start the subagent." }] } }),
            json!({ "type": "assistant", "uuid": "launch-3", "timestamp": "2026-09-19T02:58:36.100Z", "promptId": "prompt-1", "parentUuid": launch_turn, "message": { "id": "message-2", "role": "assistant", "content": [{ "type": "text", "text": "started" }] } }),
            json!({ "type": "user", "uuid": "report-1", "timestamp": "2026-09-19T02:58:50.681Z", "promptSource": "sdk", "promptId": "prompt-2", "parentUuid": "launch-3", "origin": { "kind": "task-notification" }, "message": { "role": "user", "content": "<task-notification>\n<task-id>agent-task-1</task-id>\n<tool-use-id>toolu_agent</tool-use-id>\n<status>completed</status>\n<summary>Sleep</summary>\n</task-notification>" } }),
        ]
        .iter()
        .map(|row| format!("{row}\n"))
        .collect()
    }

    /// Press stop on the Task, and answer the interrupt the way Claude does,
    /// naming the `cancelled` messages it took off its queue.
    async fn stop_the_task(
        app: &Router,
        runner: &MockRunnerHandle,
        cancelled: &[&str],
    ) -> (StatusCode, Value) {
        runner.hold_next_stop_answer(SESSION).await;
        let stopping = tokio::spawn({
            let app = app.clone();
            async move {
                call(
                    &app,
                    post(&format!("/api/tasks/{SESSION}/interrupt"), json!({})),
                )
                .await
            }
        });

        let deadline = Instant::now() + WAIT;
        loop {
            if runner
                .heard(SESSION)
                .await
                .iter()
                .any(|frame| frame["request"]["subtype"] == "interrupt")
            {
                break;
            }
            if stopping.is_finished() {
                let answered = stopping.await;
                panic!("the stop was answered without reaching Claude: {answered:?}");
            }
            assert!(Instant::now() < deadline, "the stop reaches Claude");
            sleep(Duration::from_millis(10)).await;
        }

        runner
            .answer_held_stop(
                SESSION,
                json!({ "still_queued": [], "cancelled": cancelled }),
            )
            .await;
        stopping.await.expect("the stop request finishes")
    }

    /// Claude's result for a turn stopped by an interrupt, as CLI 2.1.274
    /// words it.
    fn stopped_result_frame() -> Value {
        json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "stop_reason": "tool_use", "session_id": SESSION })
    }

    /// The same as [`filed_hand_back`], once the report the subagent also
    /// sends has opened a turn of its own.
    fn filed_hand_back_and_report(launch_turn: &str) -> String {
        let report = json!({ "type": "user", "uuid": "report-1", "timestamp": "2026-09-19T15:07:11.302Z", "promptSource": "sdk", "promptId": "prompt-3", "parentUuid": "handback-1", "origin": { "kind": "task-notification" }, "message": { "role": "user", "content": "<task-notification>\n<task-id>agent-task-1</task-id>\n<tool-use-id>toolu_agent</tool-use-id>\n<status>completed</status>\n<summary>Sleep</summary>\n</task-notification>" } });
        format!("{}{report}\n", filed_hand_back(launch_turn))
    }

    /// What Claude has written down once the subagent handed its result back:
    /// the launching prompt, and the hand-back, filed under the subagent's
    /// task id, as a prompt of its own.
    fn filed_hand_back(launch_turn: &str) -> String {
        [
            json!({ "type": "user", "uuid": launch_turn, "timestamp": "2026-09-19T14:29:12.000Z", "promptSource": "sdk", "promptId": "prompt-1", "parentUuid": null, "message": { "role": "user", "content": [{ "type": "text", "text": "Start the subagent." }] } }),
            json!({ "type": "assistant", "uuid": "launch-3", "timestamp": "2026-09-19T14:29:16.000Z", "promptId": "prompt-1", "parentUuid": launch_turn, "message": { "id": "message-2", "role": "assistant", "content": [{ "type": "text", "text": "started" }] } }),
            json!({ "type": "user", "uuid": "handback-1", "timestamp": "2026-09-19T14:30:47.000Z", "promptSource": "sdk", "promptId": "prompt-2", "parentUuid": "launch-3", "origin": { "kind": "peer", "from": "agent-task-1", "senderTaskId": "agent-task-1", "body": "[Subagent hand-back] It slept.", "handback": true }, "message": { "role": "user", "content": "Another Claude session sent a message:\n<agent-message from=\"agent-task-1\">\n[Subagent hand-back] It slept.\n</agent-message>" } }),
        ]
        .iter()
        .map(|row| format!("{row}\n"))
        .collect()
    }

    fn init_frame() -> Value {
        json!({ "type": "system", "subtype": "init", "session_id": SESSION, "claude_code_version": "2.1.274", "model": "claude-opus-5", "permissionMode": "default" })
    }

    fn ended_while_working(snapshot: &SessionSnapshot) -> bool {
        snapshot.active_turn_id.is_none()
            && snapshot
                .conversation
                .as_ref()
                .is_some_and(|thread| matches!(thread.status, ThreadStatus::Active { .. }))
    }

    /// Detail starts the Claude session bootstrap in the background; an OK
    /// response does not yet mean uploads can resolve the Task directory.
    async fn until_task_directory_is_ready(state: &TaskState, cwd: &Path) {
        let cwd = cwd.display().to_string();
        until(
            state,
            "the Claude Task has a working directory",
            |snapshot| {
                snapshot
                    .conversation
                    .as_ref()
                    .is_some_and(|conversation| conversation.cwd == cwd)
            },
        )
        .await;
    }

    /// Wait until the Task's session reads the way `settled` says.
    async fn until(state: &TaskState, what: &str, settled: impl Fn(&SessionSnapshot) -> bool) {
        let deadline = Instant::now() + WAIT;
        loop {
            if state
                .task_sessions
                .snapshot(SESSION)
                .await
                .is_some_and(|snapshot| settled(&snapshot))
            {
                return;
            }
            assert!(Instant::now() < deadline, "{what}");
            sleep(Duration::from_millis(10)).await;
        }
    }

    /// Wait until the Claude client has noticed a turn Claude began on its own.
    async fn in_a_turn_of_its_own(state: &TaskState) {
        let deadline = Instant::now() + WAIT;
        while !state
            .task_runtime
            .claude()
            .is_in_a_turn_of_its_own(SESSION)
            .await
        {
            assert!(
                Instant::now() < deadline,
                "the turn Claude began on its own is noticed"
            );
            sleep(Duration::from_millis(10)).await;
        }
    }

    fn prompt(text: &str) -> Request<Body> {
        post(
            &format!("/api/tasks/{SESSION}/prompts"),
            json!({ "prompt": text }),
        )
    }

    fn detail() -> Request<Body> {
        Request::get(format!("/api/tasks/{SESSION}"))
            .body(Body::empty())
            .unwrap()
    }
}
