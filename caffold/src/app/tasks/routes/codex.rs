use crate::agent::codex::{
    CodexDaemonInfo, CodexMcpServerDiagnostic, CodexReadiness, CodexStatusResponse,
    CodexUpdateOutcome, CodexUpdateReport, RateLimitResetCreditConsumeResponse,
};
use crate::app::error::ApiError;
use crate::app::tasks::{TaskState, runtime::CodexUsageDiagnostics, sessions::SessionsDiagnostics};
use crate::task_store::{RunBy, TaskStore, TaskStoreError};
use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use futures_util::StreamExt;
use futures_util::stream;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub(super) fn router() -> Router<TaskState> {
    Router::new()
        .route("/api/codex/status", get(status))
        .route("/api/codex/readiness", get(readiness))
        .route(
            "/api/codex/reset-credits/consume",
            post(consume_reset_credit),
        )
        .route("/api/codex/mcp-diagnostics", get(mcp_diagnostics))
        .route("/api/codex/restart", post(restart))
        .route("/api/codex/updates", get(updates))
        .route("/api/codex/update", post(update))
}

async fn status(State(state): State<TaskState>) -> Json<CodexStatusPayload> {
    let (status, process_generation, process_connected) =
        state.task_runtime.status_with_diagnostics().await;
    let diagnostics = CodexStatusDiagnostics {
        process_generation,
        process_connected,
        thread_sessions: state.task_sessions.diagnostics().await,
        usage: state.task_runtime.usage_diagnostics(),
    };
    Json(CodexStatusPayload {
        status,
        diagnostics,
    })
}

/// What Caffold last found about Codex, for a surface that only needs to know
/// whether Codex is installed and why it is blocked. It checks nothing and asks
/// Codex nothing, so it answers at once even while Codex hangs; `status` is the
/// report that runs a check.
async fn readiness(State(state): State<TaskState>) -> Json<CodexReadinessPayload> {
    Json(CodexReadinessPayload {
        readiness: state.task_runtime.remembered_codex_readiness().await,
    })
}

async fn consume_reset_credit(
    State(state): State<TaskState>,
    Json(request): Json<ConsumeResetCreditRequest>,
) -> Result<Json<RateLimitResetCreditConsumeResponse>, ApiError> {
    if Uuid::parse_str(&request.idempotency_key).is_err() {
        return Err(ApiError::BadRequest {
            code: "invalid_idempotency_key",
            message: "idempotencyKey must be a UUID".to_string(),
        });
    }
    if request
        .credit_id
        .as_ref()
        .is_some_and(|credit_id| credit_id.trim().is_empty())
    {
        return Err(ApiError::BadRequest {
            code: "invalid_credit_id",
            message: "creditId must not be empty".to_string(),
        });
    }

    let client = state.task_runtime.client().await?;
    let response = client
        .consume_rate_limit_reset_credit(&request.idempotency_key, request.credit_id.as_deref())
        .await?;
    Ok(Json(response))
}

async fn mcp_diagnostics(State(state): State<TaskState>) -> Json<CodexMcpDiagnosticsPayload> {
    let Some(connection) = state.task_runtime.codex_diagnostic_connection().await else {
        return Json(unavailable_mcp_diagnostics(
            None,
            None,
            "Codex app-server connection is unavailable.".to_string(),
        ));
    };
    let process_generation = connection.generation;
    let app_server_version = connection.client.app_server_version().map(str::to_string);
    let loaded_thread_ids = match connection.client.list_all_loaded_threads().await {
        Ok(thread_ids) => thread_ids,
        Err(_) => {
            return Json(unavailable_mcp_diagnostics(
                Some(process_generation),
                app_server_version,
                "Unable to read loaded Codex threads.".to_string(),
            ));
        }
    };

    let task_store = state.task_store.clone();
    let managed_thread_ids = match tokio::task::spawn_blocking(move || {
        managed_codex_thread_ids(&task_store, loaded_thread_ids)
    })
    .await
    {
        Ok(Ok(thread_ids)) => thread_ids,
        Ok(Err(_)) => {
            return Json(unavailable_mcp_diagnostics(
                Some(process_generation),
                app_server_version,
                "Unable to match loaded Codex threads to Caffold Tasks.".to_string(),
            ));
        }
        Err(_) => {
            return Json(unavailable_mcp_diagnostics(
                Some(process_generation),
                app_server_version,
                "Unable to inspect Caffold Task membership.".to_string(),
            ));
        }
    };

    let client = connection.client;
    let mut threads = stream::iter(managed_thread_ids.into_iter().map(|thread_id| {
        let client = client.clone();
        async move {
            match client.list_all_mcp_server_diagnostics(&thread_id).await {
                Ok(mut servers) => {
                    servers.sort_by(|left, right| left.name.cmp(&right.name));
                    CodexMcpThreadDiagnostics {
                        thread_id,
                        available: true,
                        servers,
                        error: None,
                    }
                }
                Err(_) => CodexMcpThreadDiagnostics {
                    thread_id,
                    available: false,
                    servers: Vec::new(),
                    error: Some("Codex MCP status request failed.".to_string()),
                },
            }
        }
    }))
    .buffer_unordered(8)
    .collect::<Vec<_>>()
    .await;
    threads.sort_by(|left, right| left.thread_id.cmp(&right.thread_id));

    Json(CodexMcpDiagnosticsPayload {
        available: true,
        process_generation: Some(process_generation),
        app_server_version,
        threads,
        error: None,
    })
}

async fn restart(State(state): State<TaskState>) -> Result<Json<CodexDaemonInfo>, ApiError> {
    state
        .task_runtime
        .restart_daemon()
        .await
        .map(Json)
        .map_err(ApiError::from)
}

/// What Settings shows about keeping Codex current.
///
/// Always 200: a source that could not answer is part of the report.
async fn updates(State(state): State<TaskState>) -> Json<CodexUpdateReport> {
    Json(state.task_runtime.codex_update_report().await)
}

/// Update Codex, on a person's explicit say-so. Codex restarts the shared
/// runtime when the installed release changes, the same interruption a
/// restart makes.
async fn update(State(state): State<TaskState>) -> Result<Json<CodexUpdateOutcome>, ApiError> {
    state
        .task_runtime
        .update_daemon()
        .await
        .map(Json)
        .map_err(ApiError::from)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CodexStatusPayload {
    #[serde(flatten)]
    status: CodexStatusResponse,
    diagnostics: CodexStatusDiagnostics,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CodexStatusDiagnostics {
    process_generation: u64,
    process_connected: bool,
    thread_sessions: SessionsDiagnostics,
    usage: CodexUsageDiagnostics,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CodexReadinessPayload {
    readiness: Option<CodexReadiness>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConsumeResetCreditRequest {
    idempotency_key: String,
    credit_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CodexMcpDiagnosticsPayload {
    available: bool,
    process_generation: Option<u64>,
    app_server_version: Option<String>,
    threads: Vec<CodexMcpThreadDiagnostics>,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CodexMcpThreadDiagnostics {
    thread_id: String,
    available: bool,
    servers: Vec<CodexMcpServerDiagnostic>,
    error: Option<String>,
}

fn managed_codex_thread_ids(
    task_store: &TaskStore,
    loaded_thread_ids: Vec<String>,
) -> Result<Vec<String>, TaskStoreError> {
    let mut managed = Vec::new();
    for thread_id in loaded_thread_ids {
        if task_store
            .get(&thread_id)?
            .is_some_and(|thread| matches!(thread.run_by, RunBy::Codex))
        {
            managed.push(thread_id);
        }
    }
    managed.sort();
    Ok(managed)
}

fn unavailable_mcp_diagnostics(
    process_generation: Option<u64>,
    app_server_version: Option<String>,
    error: String,
) -> CodexMcpDiagnosticsPayload {
    CodexMcpDiagnosticsPayload {
        available: false,
        process_generation,
        app_server_version,
        threads: Vec::new(),
        error: Some(error),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use axum::body::{Body, to_bytes};
    use axum::http::{Request, StatusCode, header};
    use serde_json::json;
    use tokio::sync::broadcast;
    use tokio::time::timeout;
    use tower::ServiceExt;

    use super::*;
    use crate::{
        agent::{
            claude::ClaudeClient,
            codex::{CodexClient, CodexThreadClient, CodexThreadError, MockCodexResponse},
        },
        app::tasks::test_support::{manage_test_thread, task_state_with_codex_client},
        fs::RootedFs,
    };

    #[tokio::test]
    async fn status_returns_readiness_and_the_task_runtime_diagnostics() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        state.task_runtime.hold_codex_readiness_for_tests().await;

        let response = super::super::router(state)
            .oneshot(
                Request::get("/api/codex/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        let status: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(status["readiness"]["state"], "error");
        let diagnostics = &status["diagnostics"];
        assert_eq!(diagnostics["processGeneration"], 1);
        assert_eq!(diagnostics["processConnected"], true);
        assert_eq!(diagnostics["threadSessions"]["trackedSessions"], 0);
        assert_eq!(diagnostics["usage"]["threads"], json!({}));
    }

    #[tokio::test]
    async fn readiness_answers_what_was_last_found_without_asking_codex() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state.task_runtime.hold_codex_readiness_for_tests().await;
        let _status_check = state.task_runtime.hold_codex_status_check().await;

        let response = timeout(
            Duration::from_secs(1),
            super::super::router(state.clone()).oneshot(
                Request::builder()
                    .uri("/api/codex/readiness")
                    .body(Body::empty())
                    .unwrap(),
            ),
        )
        .await
        .expect("the remembered answer does not wait for a check in flight")
        .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        let payload = serde_json::from_slice::<serde_json::Value>(&body).unwrap();
        assert_eq!(payload["readiness"]["state"], "error");
        assert_eq!(payload["readiness"]["blocksTaskOperations"], true);
        assert_eq!(
            payload["readiness"]["diagnosticMessage"],
            "Codex is held for this test."
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn readiness_is_null_before_any_check_finishes() {
        let codex = CodexClient::default();

        let payload = serde_json::to_value(CodexReadinessPayload {
            readiness: codex.remembered_readiness().await,
        })
        .unwrap();

        assert_eq!(payload, json!({ "readiness": null }));
    }

    #[tokio::test]
    async fn reset_credit_consume_rejects_bad_input_before_any_codex_request() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let invalid_key = consume_reset_credit(
            State(state.clone()),
            Json(ConsumeResetCreditRequest {
                idempotency_key: "".to_string(),
                credit_id: None,
            }),
        )
        .await;
        assert!(matches!(
            invalid_key,
            Err(ApiError::BadRequest {
                code: "invalid_idempotency_key",
                ..
            })
        ));

        let invalid_id = consume_reset_credit(
            State(state),
            Json(ConsumeResetCreditRequest {
                idempotency_key: Uuid::new_v4().to_string(),
                credit_id: Some(" ".to_string()),
            }),
        )
        .await;
        assert!(matches!(
            invalid_id,
            Err(ApiError::BadRequest {
                code: "invalid_credit_id",
                ..
            })
        ));
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn reset_credit_consume_uses_the_selected_credit_and_idempotency_key() {
        let root = tempfile::tempdir().unwrap();
        let key = "8ae96ff3-3425-4f4c-8772-b6fd61502868";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok_for(
            "account/rateLimitResetCredit/consume",
            json!({ "idempotencyKey": key, "creditId": "RateLimitResetCredit_1" }),
            json!({ "outcome": "reset" }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let response = super::super::router(state)
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/codex/reset-credits/consume")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "idempotencyKey": key,
                            "creditId": "RateLimitResetCredit_1",
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
            json!({ "outcome": "reset" })
        );
        assert_eq!(client.mock_requests().await.len(), 1);
    }

    #[tokio::test]
    async fn reset_credit_consume_rejects_an_unknown_codex_outcome() {
        let root = tempfile::tempdir().unwrap();
        let key = "156275c7-cc8b-4668-819d-f37fdd583bab";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok_for(
            "account/rateLimitResetCredit/consume",
            json!({ "idempotencyKey": key }),
            json!({ "outcome": "futureOutcome" }),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;

        let response = super::super::router(state)
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/codex/reset-credits/consume")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "idempotencyKey": key }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["error"]["code"], "agent_error");
    }

    #[tokio::test]
    async fn mcp_diagnostics_report_unavailable_without_starting_a_codex_proxy() {
        let root = tempfile::tempdir().unwrap();
        let fs = RootedFs::new(root.path()).unwrap();
        let (shutdown, _) = broadcast::channel(1);
        let (claude, _runner) =
            ClaudeClient::mock_writing_to(root.path().join(".caffold-test/projects"));
        let state = TaskState::new(
            Arc::new(fs),
            String::new(),
            shutdown,
            TaskStore::memory().unwrap(),
            root.path().join(".caffold-test/worktrees"),
            claude,
            crate::agent::grok::GrokClient::unreachable(),
        )
        .unwrap();

        let Json(payload) = mcp_diagnostics(State(state)).await;

        assert_eq!(
            serde_json::to_value(payload).unwrap(),
            json!({
                "available": false,
                "processGeneration": null,
                "appServerVersion": null,
                "threads": [],
                "error": "Codex app-server connection is unavailable."
            })
        );
    }

    #[tokio::test]
    async fn mcp_diagnostics_query_only_loaded_managed_codex_threads_and_drop_inventory() {
        let root = tempfile::tempdir().unwrap();
        let first_thread_id = "managed-a";
        let failed_thread_id = "managed-b";
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok_for(
                "thread/loaded/list",
                json!({ "limit": 100 }),
                json!({
                    "data": ["external", failed_thread_id, first_thread_id],
                    "nextCursor": null
                }),
            ),
            MockCodexResponse::ok_for(
                "mcpServerStatus/list",
                json!({
                    "limit": 100,
                    "detail": "toolsAndAuthOnly",
                    "threadId": first_thread_id
                }),
                json!({
                    "data": [{
                        "name": "remote-tools",
                        "runtimeStatus": "connected",
                        "authStatus": "oAuth",
                        "pluginId": "private-plugin",
                        "tools": { "private-tool": { "name": "private-tool" } },
                        "resources": [{ "uri": "https://private.example/resource" }]
                    }],
                    "nextCursor": null
                }),
            ),
            MockCodexResponse::error_for(
                "mcpServerStatus/list",
                json!({
                    "limit": 100,
                    "detail": "toolsAndAuthOnly",
                    "threadId": failed_thread_id
                }),
                CodexThreadError::Protocol(
                    "MCP status unavailable at https://private.example/mcp".to_string(),
                ),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, first_thread_id, root.path()).await;
        manage_test_thread(&state, failed_thread_id, root.path()).await;

        let Json(payload) = mcp_diagnostics(State(state)).await;
        let value = serde_json::to_value(payload).expect("diagnostic response JSON");

        assert_eq!(
            value,
            json!({
                "available": true,
                "processGeneration": 1,
                "appServerVersion": null,
                "threads": [
                    {
                        "threadId": first_thread_id,
                        "available": true,
                        "servers": [{
                            "name": "remote-tools",
                            "runtimeStatus": "connected",
                            "authStatus": "oAuth"
                        }],
                        "error": null
                    },
                    {
                        "threadId": failed_thread_id,
                        "available": false,
                        "servers": [],
                        "error": "Codex MCP status request failed."
                    }
                ],
                "error": null
            })
        );
        let response_text = value.to_string();
        assert!(!response_text.contains("private-plugin"));
        assert!(!response_text.contains("private-tool"));
        assert!(!response_text.contains("private.example"));
        assert!(
            client
                .mock_requests()
                .await
                .iter()
                .all(|(_, params)| params["threadId"] != "external")
        );
    }
}
