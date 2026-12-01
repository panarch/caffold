//! HTTP ownership for previewing and forking provider conversations.
//!
//! Both the managed-Task and external-ID routes resolve their source and target
//! here, then hand the provider mutation to the Task lifecycle. Preview remains
//! read-only; a Task is claimed only after the provider returns a child.

use axum::extract::Path as AxumPath;

use crate::agent::{AgentError, ItemKind, ThreadStatus, TurnPage};
use crate::app::error::ApiError;
use crate::app::tasks::TaskState;
use crate::app::tasks::lifecycle::{ForkTarget, ForkTask, ForkTaskSource};
use crate::app::tasks::runtime::TaskAgent;
use crate::task_store::{ManagedSection, ManagedThread, RunBy, TaskProvider};
use axum::extract::State;
use axum::routing::post;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use super::CreatedTaskResponse;
use super::commands::{new_task_agent, task_cwd};
use super::membership::task_store_join_error;
use super::store::task_store_api_error;
use crate::app::tasks::presence::moved_refusal;
use crate::app::tasks::projection;

pub(super) fn routes() -> Router<TaskState> {
    Router::new()
        .route("/api/task-forks/preview", post(preview_task_fork_source))
        .route("/api/task-forks", post(create_task_fork))
        .route("/api/tasks/{thread_id}/fork", post(fork_task))
}

const TASK_FORK_PREVIEW_MESSAGES: usize = 12;
const CODEX_THREAD_URI_PREFIX: &str = "codex://threads/";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskForkSourceRequest {
    provider: String,
    source_id: String,
}

/// A fork of a Caffold Task names the directory its child works in, as a path
/// below the server root like a new Task's.
#[derive(Debug, Deserialize)]
struct ForkTaskRequest {
    cwd: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTaskForkRequest {
    provider: String,
    source_id: String,
    section_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskForkSourcePreview {
    provider: String,
    source_id: String,
    display_name: String,
    summary: Option<String>,
    status: ThreadStatus,
    cwd: Option<String>,
    last_activity_ms: Option<u64>,
    recent_history: Vec<TaskForkPreviewMessage>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskForkPreviewMessage {
    role: &'static str,
    text: String,
}

async fn preview_task_fork_source(
    State(state): State<TaskState>,
    Json(request): Json<TaskForkSourceRequest>,
) -> Result<Json<TaskForkSourcePreview>, ApiError> {
    let source_id = task_fork_source_id(&request.provider, &request.source_id)?;
    let provider = request.provider.trim();
    let source = external_fork_source(&state, provider, &source_id).await?;
    let agent = fork_agent(&state, provider, source.owner(), "").await?;
    let source = source.read(&agent.driver(), true).await?;
    let conversation = source.conversation;
    let history = source.turns_page.unwrap_or_default();

    Ok(Json(TaskForkSourcePreview {
        provider: provider.to_owned(),
        source_id,
        display_name: projection::conversation_display_name(&conversation),
        summary: non_empty_fork_metadata(&conversation.preview),
        status: conversation.status,
        cwd: non_empty_fork_metadata(&conversation.cwd),
        last_activity_ms: conversation
            .recency_at_ms
            .filter(|value| *value > 0)
            .or((conversation.updated_at_ms > 0).then_some(conversation.updated_at_ms)),
        recent_history: task_fork_preview_history(&history),
    }))
}

async fn create_task_fork(
    State(state): State<TaskState>,
    Json(request): Json<CreateTaskForkRequest>,
) -> Result<Json<CreatedTaskResponse>, ApiError> {
    tokio::spawn(create_task_fork_owned(state, request))
        .await
        .map_err(|error| ApiError::Internal(format!("Task fork failed: {error}")))?
}

async fn create_task_fork_owned(
    state: TaskState,
    request: CreateTaskForkRequest,
) -> Result<Json<CreatedTaskResponse>, ApiError> {
    let source_id = task_fork_source_id(&request.provider, &request.source_id)?;
    let (section, cwd) = task_fork_target_context(&state, &request.section_id).await?;
    let provider = request.provider.trim();
    let source = external_fork_source(&state, provider, &source_id).await?;
    let agent = fork_agent(&state, provider, source.owner(), &cwd).await?;
    let created = state
        .lifecycle
        .fork_task(
            &agent,
            ForkTask {
                source,
                target: ForkTarget::Section(section),
                cwd,
            },
        )
        .await?;
    let detail = state
        .detail
        .read(&agent, &created.task.thread_id, None)
        .await
        .map_err(|error| fork_created_but_unreadable(&created.task.thread_id, error))?;
    Ok(Json(CreatedTaskResponse {
        detail,
        active_task: created.active_task,
        active_top_placement: created.placement,
    }))
}

async fn fork_task(
    State(state): State<TaskState>,
    AxumPath(thread_id): AxumPath<String>,
    Json(request): Json<ForkTaskRequest>,
) -> Result<Json<CreatedTaskResponse>, ApiError> {
    tokio::spawn(fork_task_owned(state, thread_id, request))
        .await
        .map_err(|error| ApiError::Internal(format!("Task fork failed: {error}")))?
}

async fn fork_task_owned(
    state: TaskState,
    thread_id: String,
    request: ForkTaskRequest,
) -> Result<Json<CreatedTaskResponse>, ApiError> {
    let source = fork_source_task(&state, &thread_id).await?;
    if matches!(source.run_by, RunBy::Antigravity { .. }) {
        return Err(ApiError::BadRequest {
            code: "task_fork_unsupported_provider",
            message: "Antigravity conversation fork is not supported".to_string(),
        });
    }
    let cwd = task_cwd(&state, Some(&request.cwd))?;
    let agent = fork_agent(
        &state,
        source.run_by.provider().as_str(),
        Some(&source),
        &cwd,
    )
    .await?;
    let created = state
        .lifecycle
        .fork_task(
            &agent,
            ForkTask {
                source: ForkTaskSource::Managed(Box::new(source)),
                target: ForkTarget::Directory,
                cwd,
            },
        )
        .await?;
    let detail = state
        .detail
        .read(&agent, &created.task.thread_id, None)
        .await
        .map_err(|error| fork_created_but_unreadable(&created.task.thread_id, error))?;
    Ok(Json(CreatedTaskResponse {
        detail,
        active_task: created.active_task,
        active_top_placement: created.placement,
    }))
}

/// The agent a fork reads its source through and creates its child with.
///
/// Claude forks within one config directory, so a conversation a Caffold Task
/// owns is read from that Task's, and the child is created there too. Any other
/// conversation is looked for where new Tasks run.
async fn fork_agent(
    state: &TaskState,
    provider: &str,
    owner: Option<&ManagedThread>,
    cwd: &str,
) -> Result<TaskAgent, ApiError> {
    match owner.map(|owner| &owner.run_by) {
        Some(RunBy::Claude { config_dir, .. }) if provider == "claude" => Ok(TaskAgent::Claude {
            driver: state.task_runtime.claude().driver(cwd, config_dir.clone()),
        }),
        _ => new_task_agent(state, Some(provider), cwd).await,
    }
}

fn fork_created_but_unreadable(thread_id: &str, error: ApiError) -> ApiError {
    let mut body = crate::app::error::ErrorBody::new(
        "task_fork_created",
        format!("The fork was created, but its details could not be opened: {error}"),
    );
    body.created_task_id = Some(thread_id.to_string());
    ApiError::Diagnostic(Box::new(body))
}

fn task_fork_source_id(provider: &str, source_id: &str) -> Result<String, ApiError> {
    match provider.trim() {
        "codex" | "claude" | "grok" | "copilot" => {}
        "antigravity" | "agy" => {
            return Err(ApiError::BadRequest {
                code: "task_fork_unsupported_provider",
                message: "Antigravity conversation fork is not supported".into(),
            });
        }
        _ => {
            return Err(ApiError::BadRequest {
                code: "task_fork_provider_invalid",
                message: "provider must be codex, claude, grok or copilot".into(),
            });
        }
    }

    let source_id = source_id.trim();
    let source_id = if provider.trim() == "codex" {
        source_id
            .strip_prefix(CODEX_THREAD_URI_PREFIX)
            .unwrap_or(source_id)
            .trim()
    } else {
        source_id
    };
    if source_id.is_empty()
        || source_id.len() > 256
        || !source_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        || (provider.trim() != "codex" && uuid::Uuid::parse_str(source_id).is_err())
    {
        return Err(ApiError::BadRequest {
            code: "task_fork_source_id_invalid",
            message: "sourceId must be a valid native conversation ID".to_string(),
        });
    }
    Ok(source_id.to_string())
}

/// Find the Task that owns deletion and mutation of the supplied native session.
async fn external_fork_source(
    state: &TaskState,
    provider: &str,
    source_id: &str,
) -> Result<ForkTaskSource, ApiError> {
    let store = state.task_store.clone();
    let id = source_id.to_owned();
    let mut owner = tokio::task::spawn_blocking(move || store.find(&id))
        .await
        .map_err(task_store_join_error)?
        .map_err(task_store_api_error)?;
    if let Some(task) = &owner {
        if task.run_by.provider().as_str() != provider {
            return Err(task_fork_source_provider_mismatch());
        }
    } else if let Some(provider @ (TaskProvider::Grok | TaskProvider::Copilot)) =
        TaskProvider::from_name(provider)
    {
        let store = state.task_store.clone();
        let tasks = tokio::task::spawn_blocking(move || {
            store.read(|tables| tables.managed_threads_for_provider(provider))
        })
        .await
        .map_err(task_store_join_error)?
        .map_err(task_store_api_error)?;
        for task in tasks {
            let owns = if provider == TaskProvider::Grok {
                state
                    .task_runtime
                    .grok()
                    .owns_fork_source(&task.thread_id, source_id)
                    .await
                    .map_err(AgentError::from)?
            } else {
                state
                    .task_runtime
                    .copilot()
                    .owns_fork_source(&task.thread_id, source_id)
                    .await?
            };
            if owns {
                owner = Some(task);
                break;
            }
        }
    }
    Ok(ForkTaskSource::External {
        thread_id: source_id.to_owned(),
        owner: owner.map(Box::new),
    })
}

async fn task_fork_target_context(
    state: &TaskState,
    section_id: &str,
) -> Result<(ManagedSection, String), ApiError> {
    let section_id = section_id.trim();
    if section_id.is_empty() {
        return Err(ApiError::BadRequest {
            code: "task_fork_target_invalid",
            message: "sectionId must identify the target Section".to_string(),
        });
    }
    let store = state.task_store.clone();
    let section_id = section_id.to_string();
    let section = tokio::task::spawn_blocking(move || {
        store.read(|tables| {
            Ok(tables
                .managed_sections()?
                .into_iter()
                .find(|section| section.section_id == section_id))
        })
    })
    .await
    .map_err(task_store_join_error)?
    .map_err(task_store_api_error)?
    .ok_or_else(|| ApiError::NotFound {
        code: "task_fork_target_unresolved",
        message: "the target Section is no longer available".to_string(),
    })?;
    let cwd = state
        .fs
        .absolute_directory_path(&section.logical_path)
        .map_err(|error| ApiError::Conflict {
            code: "task_fork_target_unavailable",
            message: format!("the target Section project root is unavailable: {error}"),
        })?
        .display()
        .to_string();
    Ok((section, cwd))
}

fn task_fork_preview_history(page: &TurnPage) -> Vec<TaskForkPreviewMessage> {
    let mut messages = page
        .turns
        .iter()
        .rev()
        .flat_map(|turn| turn.items.iter())
        .filter_map(|item| match &item.kind {
            ItemKind::UserMessage { text, .. } if !text.trim().is_empty() => {
                Some(TaskForkPreviewMessage {
                    role: "user",
                    text: text.clone(),
                })
            }
            ItemKind::AssistantMessage { text, .. } if !text.trim().is_empty() => {
                Some(TaskForkPreviewMessage {
                    role: "assistant",
                    text: text.clone(),
                })
            }
            ItemKind::Failure { text } if !text.trim().is_empty() => Some(TaskForkPreviewMessage {
                role: "failure",
                text: text.clone(),
            }),
            _ => None,
        })
        .collect::<Vec<_>>();
    if messages.len() > TASK_FORK_PREVIEW_MESSAGES {
        messages.drain(..messages.len() - TASK_FORK_PREVIEW_MESSAGES);
    }
    messages
}

fn non_empty_fork_metadata(value: &str) -> Option<String> {
    (!value.trim().is_empty()).then(|| value.to_string())
}

fn task_fork_source_provider_mismatch() -> ApiError {
    ApiError::BadRequest {
        code: "task_fork_source_provider_mismatch",
        message: "that conversation is managed as a different provider".to_string(),
    }
}

async fn fork_source_task(state: &TaskState, thread_id: &str) -> Result<ManagedThread, ApiError> {
    let store = state.task_store.clone();
    let wanted = thread_id.to_string();
    let source = tokio::task::spawn_blocking(move || {
        store.read(|tables| {
            Ok(tables
                .active_managed_threads()?
                .into_iter()
                .find(|thread| thread.thread_id == wanted))
        })
    })
    .await
    .map_err(task_store_join_error)?
    .map_err(task_store_api_error)?;
    match source {
        Some(source) => Ok(source),
        None => Err(moved_refusal(&state.task_store, thread_id).await),
    }
}

#[cfg(test)]
mod tests {
    use super::super::router;
    use crate::agent::codex::MockCodexResponse;
    use crate::agent::codex::{CodexThreadClient, CodexThreadError};
    use axum::body::Body;
    use serde_json::{Value as JsonValue, json};
    use tower::ServiceExt;

    use super::super::test_support::*;
    use super::*;
    use crate::{
        app::tasks::test_support::*,
        fs::RootedFs,
        task_store::{ManagedThread, RunBy},
    };

    fn fork_thread(thread_id: &str, cwd: &std::path::Path, updated_at: f64) -> JsonValue {
        json!({
            "id": thread_id,
            "name": "Provider source name",
            "preview": "Inherited conversation",
            "status": { "type": "idle" },
            "cwd": cwd.display().to_string(),
            "createdAt": 1.0,
            "updatedAt": updated_at,
            "turns": []
        })
    }

    fn inherited_turns_page() -> JsonValue {
        json!({
            "data": [{
                "id": "turn-inherited",
                "status": "completed",
                "startedAt": 1.0,
                "completedAt": 2.0,
                "items": [
                    {
                        "type": "userMessage",
                        "id": "user-inherited",
                        "content": [{ "type": "text", "text": "Inherited prompt" }]
                    },
                    {
                        "type": "agentMessage",
                        "id": "assistant-inherited",
                        "phase": "final",
                        "text": "Inherited answer"
                    }
                ]
            }],
            "nextCursor": "older-inherited-turns",
            "backwardsCursor": null
        })
    }

    #[test]
    fn fork_source_id_validation_keeps_the_provider_and_id_explicit() {
        assert_eq!(
            task_fork_source_id(" codex ", " thread-source ").unwrap(),
            "thread-source"
        );
        assert_eq!(
            task_fork_source_id("codex", " codex://threads/thread-source ").unwrap(),
            "thread-source"
        );
        assert!(matches!(
            task_fork_source_id("antigravity", "session-source"),
            Err(ApiError::BadRequest {
                code: "task_fork_unsupported_provider",
                ..
            })
        ));
        assert!(matches!(
            task_fork_source_id("other", "thread-source"),
            Err(ApiError::BadRequest {
                code: "task_fork_provider_invalid",
                ..
            })
        ));
        assert!(matches!(
            task_fork_source_id("codex", "   "),
            Err(ApiError::BadRequest {
                code: "task_fork_source_id_invalid",
                ..
            })
        ));
        assert!(matches!(
            task_fork_source_id("codex", "codex://threads/"),
            Err(ApiError::BadRequest {
                code: "task_fork_source_id_invalid",
                ..
            })
        ));
        assert!(matches!(
            task_fork_source_id("codex", &"x".repeat(257)),
            Err(ApiError::BadRequest {
                code: "task_fork_source_id_invalid",
                ..
            })
        ));
    }

    #[test]
    fn an_antigravity_source_is_refused_as_unsupported_rather_than_invalid() {
        let error = task_fork_source_id("antigravity", "session-source").unwrap_err();
        assert!(
            matches!(
                error,
                ApiError::BadRequest {
                    code: "task_fork_unsupported_provider",
                    ..
                }
            ),
            "{error:?}"
        );
    }

    #[tokio::test]
    async fn fork_preview_rejects_a_known_provider_mismatch_without_calling_codex() {
        let root = tempfile::tempdir().unwrap();
        let source_thread_id = "known-claude-session";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        seed_section(&state, "section-target", "");
        state
            .task_store
            .transaction(|tables| {
                tables.claim_managed_thread_at_top(
                    ManagedThread::new(
                        source_thread_id,
                        RunBy::Claude {
                            cwd: root.path().display().to_string(),
                            config_dir: None,
                        },
                        Some(1_000),
                        None,
                        None,
                    ),
                    "Claude source",
                    "section-target",
                    1_000,
                )
            })
            .unwrap();

        let response = router(state)
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/task-forks/preview")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "codex",
                            "sourceId": source_thread_id
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .expect("provider mismatch response");

        assert_eq!(response.status(), axum::http::StatusCode::BAD_REQUEST);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .expect("provider mismatch body");
        let body: JsonValue = serde_json::from_slice(&body).expect("provider mismatch JSON");
        assert_eq!(body["error"]["code"], "task_fork_source_provider_mismatch");
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn fork_preview_reports_an_unresolved_external_id_without_claiming_it() {
        let root = tempfile::tempdir().unwrap();
        let source_thread_id = "missing-external-thread";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(
            "thread/read",
            CodexThreadError::ThreadUnavailable(source_thread_id.to_string()),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/task-forks/preview")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "codex",
                            "sourceId": source_thread_id
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .expect("unresolved preview response");

        assert_eq!(response.status(), axum::http::StatusCode::NOT_FOUND);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .expect("unresolved preview body");
        let body: JsonValue = serde_json::from_slice(&body).expect("unresolved preview JSON");
        assert_eq!(body["error"]["code"], "task_fork_source_unresolved");
        assert!(state.task_store.get(source_thread_id).unwrap().is_none());
        assert_eq!(state.task_sessions.diagnostics().await.tracked_sessions, 0);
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
    async fn fork_preview_rejects_a_different_returned_thread_without_claiming_it() {
        let root = tempfile::tempdir().unwrap();
        let source_thread_id = "thread-requested-preview";
        let different_thread_id = "thread-different-preview";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok_for(
            "thread/read",
            json!({ "threadId": source_thread_id, "includeTurns": false }),
            json!({
                "thread": fork_thread(different_thread_id, root.path(), 2.0)
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/task-forks/preview")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "codex",
                            "sourceId": source_thread_id
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .expect("mismatched fork preview response");

        assert_eq!(response.status(), axum::http::StatusCode::BAD_REQUEST);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .expect("mismatched fork preview body");
        let body: JsonValue = serde_json::from_slice(&body).expect("mismatched preview JSON");
        assert_eq!(body["error"]["code"], "task_fork_source_mismatch");
        assert!(state.task_store.get(source_thread_id).unwrap().is_none());
        assert!(state.task_store.get(different_thread_id).unwrap().is_none());
        assert_eq!(state.task_sessions.diagnostics().await.tracked_sessions, 0);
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
    async fn fork_preview_reads_a_not_loaded_external_thread_without_claiming_or_resuming_it() {
        let root = tempfile::tempdir().unwrap();
        let source_thread_id = "thread-external-preview";
        let mut source = fork_thread(source_thread_id, root.path(), 2.0);
        source["status"] = json!({ "type": "notLoaded" });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok_for(
                "thread/read",
                json!({ "threadId": source_thread_id, "includeTurns": false }),
                json!({ "thread": source }),
            ),
            MockCodexResponse::ok_for(
                "thread/turns/list",
                json!({
                    "threadId": source_thread_id,
                    "limit": 4,
                    "sortDirection": "desc",
                    "itemsView": "full"
                }),
                inherited_turns_page(),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/task-forks/preview")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "codex",
                            "sourceId": source_thread_id
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .expect("fork preview response");

        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .expect("fork preview body");
        let preview: JsonValue = serde_json::from_slice(&body).expect("fork preview JSON");
        assert_eq!(status, axum::http::StatusCode::OK, "{preview}");
        assert_eq!(preview["provider"], "codex");
        assert_eq!(preview["sourceId"], source_thread_id);
        assert_eq!(preview["displayName"], "Provider source name");
        assert_eq!(preview["summary"], "Inherited conversation");
        assert_eq!(preview["status"]["type"], "notLoaded");
        assert_eq!(preview["cwd"], root.path().display().to_string());
        assert_eq!(preview["lastActivityMs"], 2_000);
        assert_eq!(
            preview["recentHistory"],
            json!([
                { "role": "user", "text": "Inherited prompt" },
                { "role": "assistant", "text": "Inherited answer" }
            ])
        );
        assert!(state.task_store.get(source_thread_id).unwrap().is_none());
        assert_eq!(state.task_sessions.diagnostics().await.tracked_sessions, 0);
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/read", "thread/turns/list"]
        );
    }

    #[tokio::test]
    async fn fork_from_id_rejects_a_missing_target_before_contacting_codex() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/task-forks")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "codex",
                            "sourceId": "external-source",
                            "sectionId": "missing-section"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .expect("missing target response");

        assert_eq!(response.status(), axum::http::StatusCode::NOT_FOUND);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .expect("missing target body");
        let body: JsonValue = serde_json::from_slice(&body).expect("missing target JSON");
        assert_eq!(body["error"]["code"], "task_fork_target_unresolved");
        assert!(client.mock_requests().await.is_empty());
        assert!(
            state
                .task_store
                .read(|tables| tables.active_managed_threads())
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn fork_from_id_rejects_a_different_returned_source_before_creating_a_child() {
        let root = tempfile::tempdir().unwrap();
        let source_thread_id = "thread-requested-source";
        let different_thread_id = "thread-different-source";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok_for(
            "thread/read",
            json!({ "threadId": source_thread_id, "includeTurns": false }),
            json!({
                "thread": fork_thread(different_thread_id, root.path(), 2.0)
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        seed_section(&state, "section-target", "");

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/task-forks")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "codex",
                            "sourceId": source_thread_id,
                            "sectionId": "section-target"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .expect("mismatched fork response");

        assert_eq!(response.status(), axum::http::StatusCode::BAD_REQUEST);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .expect("mismatched fork body");
        let body: JsonValue = serde_json::from_slice(&body).expect("mismatched fork JSON");
        assert_eq!(body["error"]["code"], "task_fork_source_mismatch");
        assert!(state.task_store.get(source_thread_id).unwrap().is_none());
        assert!(state.task_store.get(different_thread_id).unwrap().is_none());
        assert_eq!(state.task_sessions.diagnostics().await.tracked_sessions, 0);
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
    async fn fork_from_id_rejects_an_active_external_source_without_tracking_it() {
        let root = tempfile::tempdir().unwrap();
        let source_thread_id = "thread-external-active";
        let mut source = fork_thread(source_thread_id, root.path(), 2.0);
        source["status"] = json!({ "type": "active", "activeFlags": [] });
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok_for(
            "thread/read",
            json!({ "threadId": source_thread_id, "includeTurns": false }),
            json!({ "thread": source }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        seed_section(&state, "section-target", "");

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/task-forks")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "codex",
                            "sourceId": source_thread_id,
                            "sectionId": "section-target"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .expect("active external fork response");

        assert_eq!(response.status(), axum::http::StatusCode::CONFLICT);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .expect("active external fork error body");
        let body: JsonValue = serde_json::from_slice(&body).expect("active fork error JSON");
        assert_eq!(body["error"]["code"], "task_fork_source_not_idle");
        assert_eq!(state.task_sessions.diagnostics().await.tracked_sessions, 0);
        assert!(state.task_store.get(source_thread_id).unwrap().is_none());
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
    async fn fork_from_id_accepts_not_loaded_source_and_claims_child_in_selected_section() {
        let root = tempfile::tempdir().unwrap();
        let project_root = root.path().canonicalize().unwrap();
        let source_thread_id = "thread-external-source";
        let child_thread_id = "thread-external-child";
        let cwd = project_root.display().to_string();
        let mut source_before =
            fork_thread(source_thread_id, &project_root.join("source-project"), 2.0);
        source_before["status"] = json!({ "type": "notLoaded" });
        let source_after = fork_thread(source_thread_id, &project_root.join("source-project"), 2.0);
        let child = json!({
            "id": child_thread_id,
            "preview": "Inherited conversation",
            "status": { "type": "idle" },
            "cwd": cwd,
            "forkedFromId": source_thread_id,
            "createdAt": 3.0,
            "updatedAt": 3.0,
            "turns": []
        });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok_for(
                "thread/read",
                json!({ "threadId": source_thread_id, "includeTurns": false }),
                json!({ "thread": source_before }),
            ),
            MockCodexResponse::ok_for(
                "thread/fork",
                json!({
                    "threadId": source_thread_id,
                    "cwd": cwd,
                    "runtimeWorkspaceRoots": [cwd],
                    "excludeTurns": true,
                    "deferGoalContinuation": true
                }),
                json!({
                    "thread": child,
                    "cwd": cwd,
                    "model": "gpt-5.6-sol",
                    "reasoningEffort": "high",
                    "serviceTier": "priority",
                    "approvalPolicy": "on-request",
                    "approvalsReviewer": "auto_review",
                    "sandbox": { "type": "workspaceWrite" }
                }),
            ),
            MockCodexResponse::ok_for(
                "thread/read",
                json!({ "threadId": source_thread_id, "includeTurns": false }),
                json!({ "thread": source_after }),
            ),
            MockCodexResponse::ok_for(
                "thread/turns/list",
                json!({
                    "threadId": child_thread_id,
                    "limit": 8,
                    "sortDirection": "desc",
                    "itemsView": "full"
                }),
                inherited_turns_page(),
            ),
            MockCodexResponse::ok_for(
                "thread/name/set",
                json!({
                    "threadId": child_thread_id,
                    "name": "Fork of Provider source name"
                }),
                json!({}),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        seed_section(&state, "section-target", "");

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/task-forks")
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "codex",
                            "sourceId": source_thread_id,
                            "sectionId": "section-target"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .expect("fork from ID response");

        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .expect("fork from ID body");
        let created: JsonValue = serde_json::from_slice(&body).expect("fork from ID JSON");
        assert_eq!(status, axum::http::StatusCode::OK, "{created}");
        let detail = &created["detail"];
        assert_eq!(detail["threadId"], child_thread_id);
        assert_eq!(detail["task"]["title"], "Fork of Provider source name");
        assert_eq!(detail["task"]["cwdPath"], "");
        assert_eq!(detail["task"]["worktree"], JsonValue::Null);
        assert_eq!(created["activeTask"]["threadId"], child_thread_id);
        assert_eq!(created["activeTask"]["worktree"], false);
        assert_eq!(
            created["activeTopPlacement"]["section"]["id"],
            "section-target"
        );
        assert_eq!(
            created["activeTopPlacement"]["beforeThreadId"],
            JsonValue::Null
        );
        assert!(state.task_store.get(source_thread_id).unwrap().is_none());
        assert!(state.task_store.get(child_thread_id).unwrap().is_some());
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            [
                "thread/read",
                "thread/fork",
                "thread/read",
                "thread/turns/list",
                "thread/name/set"
            ]
        );
    }

    #[tokio::test]
    async fn fork_route_refuses_a_task_that_is_not_active_before_contacting_the_agent() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        claim_cached_active(
            &state,
            "thread-fork-archived",
            "Archived task",
            2_000,
            "section-root",
            "",
        );
        state
            .task_store
            .archive("thread-fork-archived", 3_000)
            .unwrap()
            .expect("archived source");

        for (thread_id, status, code) in [
            (
                "thread-fork-archived",
                axum::http::StatusCode::CONFLICT,
                "task_archived",
            ),
            (
                "thread-fork-unknown",
                axum::http::StatusCode::NOT_FOUND,
                "task_not_found",
            ),
        ] {
            let response = router(state.clone())
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!("/api/tasks/{thread_id}/fork"))
                        .header(axum::http::header::CONTENT_TYPE, "application/json")
                        .body(Body::from(json!({ "cwd": "" }).to_string()))
                        .unwrap(),
                )
                .await
                .expect("refused fork response");
            assert_eq!(response.status(), status, "{thread_id}");
            let body = axum::body::to_bytes(response.into_body(), 4096)
                .await
                .expect("refused fork body");
            let body: JsonValue = serde_json::from_slice(&body).expect("refused fork JSON");
            assert_eq!(body["error"]["code"], code, "{thread_id}");
        }
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn fork_rejects_an_antigravity_task_without_contacting_codex() {
        let root = tempfile::tempdir().unwrap();
        let source_thread_id = "agy-fork-source";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        seed_section(&state, "section-root", "");
        state
            .task_store
            .transaction(|tables| {
                tables.claim_managed_thread_at_top(
                    ManagedThread::new(
                        source_thread_id,
                        RunBy::Antigravity {
                            cwd: root.path().display().to_string(),
                        },
                        Some(2_000),
                        None,
                        None,
                    ),
                    "Antigravity source",
                    "section-root",
                    2_000,
                )
            })
            .unwrap();

        let error = fork_task(
            State(state),
            AxumPath(source_thread_id.to_string()),
            Json(ForkTaskRequest { cwd: String::new() }),
        )
        .await
        .expect_err("Antigravity is excluded");

        assert!(matches!(
            error,
            ApiError::BadRequest {
                code: "task_fork_unsupported_provider",
                ..
            }
        ));
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn fork_route_refuses_a_directory_it_cannot_start_in_before_contacting_the_agent() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("a-file"), "not a folder").unwrap();
        let source_thread_id = "thread-fork-refused-directory";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        claim_cached_active(
            &state,
            source_thread_id,
            "Source task",
            2_000,
            "section-root",
            "",
        );

        for cwd in ["../outside", "missing-folder", "a-file"] {
            let response = router(state.clone())
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!("/api/tasks/{source_thread_id}/fork"))
                        .header(axum::http::header::CONTENT_TYPE, "application/json")
                        .body(Body::from(json!({ "cwd": cwd }).to_string()))
                        .unwrap(),
                )
                .await
                .expect("refused fork response");

            let status = response.status();
            assert!(status.is_client_error(), "{cwd}: {status}");
            if cwd == "../outside" {
                let body = axum::body::to_bytes(response.into_body(), 4096)
                    .await
                    .expect("refused fork body");
                let body: JsonValue = serde_json::from_slice(&body).expect("refused fork JSON");
                assert_eq!(body["error"]["code"], "invalid_task_cwd");
            }
        }
        assert!(client.mock_requests().await.is_empty());
        assert_eq!(
            state
                .task_store
                .read(|tables| tables.active_managed_threads())
                .unwrap()
                .len(),
            1
        );
    }

    #[tokio::test]
    async fn a_claude_fork_works_in_the_config_dir_its_source_is_kept_in() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        state
            .task_runtime
            .claude()
            .run_new_tasks_under("/Volumes/settings/.claude")
            .await;
        let cwd = root.path().display().to_string();
        let owner = ManagedThread {
            run_by: RunBy::Claude {
                cwd: cwd.clone(),
                config_dir: Some("/Volumes/work/.claude".to_string()),
            },
            ..ManagedThread::new("source", RunBy::Codex, Some(1), None, None)
        };

        let owned = fork_agent(&state, "claude", Some(&owner), &cwd)
            .await
            .unwrap();
        assert_eq!(
            owned.run_by(&cwd),
            RunBy::Claude {
                cwd: cwd.clone(),
                config_dir: Some("/Volumes/work/.claude".to_string()),
            }
        );
        let unowned = fork_agent(&state, "claude", None, &cwd).await.unwrap();
        assert_eq!(
            unowned.run_by(&cwd),
            RunBy::Claude {
                cwd,
                config_dir: Some("/Volumes/settings/.claude".to_string()),
            },
            "a conversation no Task owns is looked for where new Tasks run"
        );
    }

    #[tokio::test]
    async fn fork_route_claims_only_the_idle_codex_child_at_the_project_root() {
        let root = tempfile::tempdir().unwrap();
        let project_root = root.path().canonicalize().unwrap();
        let source_thread_id = "thread-fork-source";
        let child_thread_id = "thread-fork-child";
        let cwd = project_root.display().to_string();
        let source = fork_thread(source_thread_id, &project_root.join("source-project"), 2.0);
        let child = json!({
            "id": child_thread_id,
            "preview": "Inherited conversation",
            "status": { "type": "idle" },
            "cwd": cwd,
            "forkedFromId": source_thread_id,
            "createdAt": 3.0,
            "updatedAt": 3.0,
            "turns": []
        });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok_for(
                "thread/read",
                json!({ "threadId": source_thread_id, "includeTurns": false }),
                json!({ "thread": source.clone() }),
            ),
            MockCodexResponse::ok_for(
                "thread/fork",
                json!({
                    "threadId": source_thread_id,
                    "cwd": cwd,
                    "runtimeWorkspaceRoots": [cwd],
                    "excludeTurns": true,
                    "deferGoalContinuation": true
                }),
                json!({
                    "thread": child,
                    "cwd": cwd,
                    "model": "gpt-5.6-sol",
                    "reasoningEffort": "high",
                    "serviceTier": "priority",
                    "approvalPolicy": "on-request",
                    "approvalsReviewer": "auto_review",
                    "sandbox": { "type": "workspaceWrite" }
                }),
            ),
            MockCodexResponse::ok_for(
                "thread/read",
                json!({ "threadId": source_thread_id, "includeTurns": false }),
                json!({ "thread": source }),
            ),
            MockCodexResponse::ok_for(
                "thread/turns/list",
                json!({
                    "threadId": child_thread_id,
                    "limit": 8,
                    "sortDirection": "desc",
                    "itemsView": "full"
                }),
                inherited_turns_page(),
            ),
            MockCodexResponse::ok_for(
                "thread/name/set",
                json!({
                    "threadId": child_thread_id,
                    "name": "Fork of Source task"
                }),
                json!({}),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        claim_cached_active(
            &state,
            source_thread_id,
            "Source task",
            2_000,
            "section-root",
            "",
        );

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri(format!("/api/tasks/{source_thread_id}/fork"))
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "cwd": "" }).to_string()))
                    .unwrap(),
            )
            .await
            .expect("fork response");

        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .expect("fork response body");
        let created: JsonValue = serde_json::from_slice(&body).expect("fork response JSON");
        assert_eq!(status, axum::http::StatusCode::OK, "{created}");
        let detail = &created["detail"];
        assert_eq!(detail["threadId"], child_thread_id);
        assert_eq!(detail["provider"], "codex");
        assert_eq!(detail["task"]["title"], "Fork of Source task");
        assert_eq!(detail["task"]["cwdPath"], "");
        assert_eq!(detail["task"]["worktree"], JsonValue::Null);
        assert_eq!(detail["historyLoading"], false);
        let next_cursor: JsonValue =
            serde_json::from_str(detail["eventsPage"]["nextCursor"].as_str().unwrap())
                .expect("a Caffold detail cursor");
        assert_eq!(next_cursor["turns"], "older-inherited-turns");
        assert!(detail["events"].as_array().unwrap().iter().any(|event| {
            event["summary"] == "Inherited prompt" || event["payload"]["text"] == "Inherited prompt"
        }));
        assert_eq!(created["activeTask"]["threadId"], child_thread_id);
        assert_eq!(created["activeTask"]["title"], "Fork of Source task");
        assert_eq!(created["activeTask"]["worktree"], false);
        assert_eq!(
            created["activeTopPlacement"]["section"]["id"],
            "section-root"
        );
        assert_eq!(
            created["activeTopPlacement"]["beforeThreadId"],
            source_thread_id
        );

        let source_stored = state
            .task_store
            .get(source_thread_id)
            .unwrap()
            .expect("source remains managed");
        assert_eq!(source_stored.display_name, "Source task");
        assert!(state.task_store.get(child_thread_id).unwrap().is_some());
        assert!(
            state
                .task_store
                .worktree_for_thread(child_thread_id)
                .unwrap()
                .is_none()
        );
        let active = state
            .task_store
            .read(|tables| tables.active_managed_threads())
            .unwrap();
        assert_eq!(
            active
                .iter()
                .map(|thread| thread.thread_id.as_str())
                .collect::<Vec<_>>(),
            [child_thread_id, source_thread_id]
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            [
                "thread/read",
                "thread/fork",
                "thread/read",
                "thread/turns/list",
                "thread/name/set"
            ]
        );
    }

    #[tokio::test]
    async fn fork_route_starts_the_child_in_the_requested_directory() {
        let root = tempfile::tempdir().unwrap();
        let project_root = root.path().canonicalize().unwrap();
        let folder = project_root.join("other-project");
        std::fs::create_dir(&folder).unwrap();
        let source_thread_id = "thread-fork-directory-source";
        let child_thread_id = "thread-fork-directory-child";
        let cwd = folder.display().to_string();
        let source = fork_thread(source_thread_id, &project_root, 2.0);
        let child = json!({
            "id": child_thread_id,
            "preview": "Inherited conversation",
            "status": { "type": "idle" },
            "cwd": cwd,
            "forkedFromId": source_thread_id,
            "createdAt": 3.0,
            "updatedAt": 3.0,
            "turns": []
        });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({ "thread": source.clone() })),
            MockCodexResponse::ok_for(
                "thread/fork",
                json!({
                    "threadId": source_thread_id,
                    "cwd": cwd,
                    "runtimeWorkspaceRoots": [cwd],
                    "excludeTurns": true,
                    "deferGoalContinuation": true
                }),
                json!({ "thread": child, "cwd": cwd }),
            ),
            MockCodexResponse::ok("thread/read", json!({ "thread": source })),
            MockCodexResponse::ok("thread/turns/list", inherited_turns_page()),
            MockCodexResponse::ok("thread/name/set", json!({})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        claim_cached_active(
            &state,
            source_thread_id,
            "Source task",
            2_000,
            "section-root",
            "",
        );

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri(format!("/api/tasks/{source_thread_id}/fork"))
                    .header(axum::http::header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "cwd": "other-project" }).to_string()))
                    .unwrap(),
            )
            .await
            .expect("fork response");

        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .expect("fork response body");
        let created: JsonValue = serde_json::from_slice(&body).expect("fork response JSON");
        assert_eq!(status, axum::http::StatusCode::OK, "{created}");
        assert_eq!(created["detail"]["threadId"], child_thread_id);
        assert_eq!(created["detail"]["task"]["cwdPath"], "other-project");
        let section_id = created["activeTopPlacement"]["section"]["id"]
            .as_str()
            .expect("the child's Section");
        assert_ne!(section_id, "section-root");
        assert_eq!(
            state
                .task_store
                .get(child_thread_id)
                .unwrap()
                .expect("claimed child")
                .section_id(),
            Some(section_id)
        );
    }

    #[test]
    fn a_claimed_child_survives_a_detail_failure_as_an_openable_identity() {
        let error = fork_created_but_unreadable(
            "known-child",
            ApiError::Internal("detail read failed".into()),
        );
        let body = error.into_error_body();
        assert_eq!(body.code, "task_fork_created");
        assert_eq!(body.created_task_id.as_deref(), Some("known-child"));
    }

    #[tokio::test]
    async fn grok_forks_through_both_http_entry_points_with_child_mcp_and_separate_ownership() {
        for managed_source in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let codex = CodexThreadClient::mock(Vec::new());
            let (state, leader, memory, _host) =
                task_state_with_grok(RootedFs::new(root.path()).unwrap(), codex.clone()).await;
            seed_section(&state, "section-root", "");
            let cwd = root.path().canonicalize().unwrap().display().to_string();
            let source = state
                .task_runtime
                .grok()
                .start_conversation(&cwd, &crate::agent::grok::GrokTurnOptions::default())
                .await
                .unwrap();
            if managed_source {
                state
                    .task_store
                    .transaction(|tables| {
                        let mut managed = ManagedThread::new(
                            &source.id,
                            RunBy::Grok { cwd: cwd.clone() },
                            Some(2_000),
                            None,
                            None,
                        );
                        managed.permission_mode =
                            Some(crate::agent::driver::REVIEWED_PERMISSION_MODE.into());
                        tables.claim_managed_thread_at_top(
                            managed,
                            "Grok source",
                            "section-root",
                            2_000,
                        )
                    })
                    .unwrap();
            }
            let app = router(state.clone());
            let preview = app
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/api/task-forks/preview")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"provider":"grok","sourceId":source.id}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(preview.status(), axum::http::StatusCode::OK);
            assert!(leader.requests("session/load").is_empty());
            assert_eq!(
                state.task_store.get(&source.id).unwrap().is_some(),
                managed_source
            );
            let (uri, body) = if managed_source {
                (
                    format!("/api/tasks/{}/fork", source.id),
                    json!({ "cwd": "" }),
                )
            } else {
                (
                    "/api/task-forks".into(),
                    json!({"provider":"grok","sourceId":source.id,"sectionId":"section-root"}),
                )
            };
            let response = app
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header("content-type", "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            let status = response.status();
            let body: JsonValue = serde_json::from_slice(
                &axum::body::to_bytes(response.into_body(), 1_000_000)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(status, axum::http::StatusCode::OK, "{body}");
            let child = body["detail"]["threadId"].as_str().unwrap();
            assert_ne!(child, source.id);
            assert_eq!(body["detail"]["provider"], "grok");
            assert_eq!(body["activeTopPlacement"]["section"]["id"], "section-root");
            let saved = state.task_store.get(child).unwrap().unwrap();
            if managed_source {
                assert_eq!(
                    saved.permission_mode.as_deref(),
                    Some(crate::agent::driver::REVIEWED_PERMISSION_MODE)
                );
            }
            assert!(leader.requests("session/close").is_empty());
            let loaded = leader.requests("session/load");
            assert!(loaded.iter().all(|request| request["sessionId"] == child));
            assert_ne!(
                loaded[0]["mcpServers"][0]["headers"],
                leader.requests("session/new")[0]["mcpServers"][0]["headers"]
            );
            state.task_runtime.grok().erase(child).await.unwrap();
            assert!(memory.lock().unwrap().cwds.contains_key(&source.id));
            assert!(codex.mock_requests().await.is_empty());
        }
    }
}
