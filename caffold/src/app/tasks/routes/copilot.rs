use crate::agent::{AgentError, copilot::CopilotStatus, runner::RunnerStatus};
use crate::app::{error::ApiError, tasks::TaskState};
use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};

pub(super) fn router() -> Router<TaskState> {
    Router::new()
        .route("/api/copilot/status", get(status))
        .route("/api/copilot/runtime", get(runtime))
        .route("/api/copilot/restart", post(restart))
}

async fn status(State(state): State<TaskState>) -> Result<Json<CopilotStatus>, ApiError> {
    // Finish closing the temporary SDK session even when the browser navigates away.
    let client = state.task_runtime.copilot().clone();
    tokio::spawn(async move { Json(client.status().await) })
        .await
        .map_err(|_| ApiError::Internal("Copilot status worker failed.".into()))
}

async fn runtime(State(state): State<TaskState>) -> Json<RunnerStatus> {
    Json(state.task_runtime.copilot().runtime_status().await)
}

async fn restart(State(state): State<TaskState>) -> Result<Json<CopilotStatus>, ApiError> {
    let client = state.task_runtime.copilot().clone();
    // Once confirmed, the server finishes retiring writers even if the browser leaves.
    tokio::spawn(async move {
        client
            .restart_runtime()
            .await
            .map_err(|error| match error {
                AgentError::Held(message) => ApiError::Conflict {
                    code: "copilot_runtime_busy",
                    message,
                },
                error => ApiError::Unavailable {
                    code: "copilot_runtime_unavailable",
                    message: error.to_string(),
                },
            })?;
        Ok(Json(client.status().await))
    })
    .await
    .map_err(|_| ApiError::Internal("Copilot restart worker failed.".into()))?
}

#[cfg(test)]
mod tests {
    use super::super::router;
    use crate::agent::codex::CodexThreadClient;
    use crate::app::tasks::test_support::task_state_with_codex_client;
    use crate::fs::RootedFs;
    use axum::body::{Body, to_bytes};
    use axum::http::{Request, StatusCode};
    use serde_json::Value;
    use tower::ServiceExt;

    #[tokio::test]
    async fn runtime_returns_the_runner_report_embedded_in_copilot_status() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let app = router(state);

        let response = app
            .clone()
            .oneshot(
                Request::get("/api/copilot/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        let status: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(status["installation"]["state"], "notInstalled");

        let response = app
            .oneshot(
                Request::get("/api/copilot/runtime")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        let runtime: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(runtime["restarting"], false);
        assert_eq!(runtime, status["runtime"]);
    }
}
