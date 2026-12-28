//! Goose CLI observations and explicit Settings refresh/runtime restart.
use crate::{
    agent::goose::{GooseStatus, Visibility},
    app::{error::ApiError, tasks::TaskState},
};
use axum::{
    Json, Router,
    extract::{Query, State},
    routing::{get, post},
};
use std::fmt::Display;

pub(super) fn router() -> Router<TaskState> {
    Router::new()
        .route("/api/goose/status", get(status))
        .route("/api/goose/restart", post(restart))
        .route("/api/goose/refresh", post(refresh))
        .route("/api/goose/visibility", post(visibility))
}

async fn status(State(state): State<TaskState>) -> Result<Json<GooseStatus>, ApiError> {
    state
        .task_runtime
        .goose()
        .introspect()
        .await
        .map(Json)
        .map_err(action_error)
}

#[derive(serde::Deserialize)]
struct Refresh {
    #[serde(default)]
    force: bool,
}

async fn restart(State(state): State<TaskState>) -> Result<Json<GooseStatus>, ApiError> {
    let client = state.task_runtime.goose().clone();
    // An accepted runtime replacement completes even after browser navigation.
    tokio::spawn(async move {
        client.restart_runtime().await.map_err(action_error)?;
        client.introspect().await.map(Json).map_err(action_error)
    })
    .await
    .map_err(|_| ApiError::Internal("Goose restart worker failed".into()))?
}

async fn refresh(
    State(state): State<TaskState>,
    Query(query): Query<Refresh>,
) -> Result<Json<GooseStatus>, ApiError> {
    let client = state.task_runtime.goose().clone();
    // The backend owns probe cleanup even if the browser navigates away.
    tokio::spawn(async move {
        client
            .refresh_settings(query.force)
            .await
            .map_err(action_error)?;
        client.introspect().await.map(Json).map_err(action_error)
    })
    .await
    .map_err(|_| ApiError::Internal("Goose refresh worker failed".into()))?
}

async fn visibility(
    State(state): State<TaskState>,
    Json(change): Json<Visibility>,
) -> Result<Json<GooseStatus>, ApiError> {
    let client = state.task_runtime.goose().clone();
    tokio::spawn(async move {
        client.set_visible(change).await.map_err(action_error)?;
        client.introspect().await.map(Json).map_err(action_error)
    })
    .await
    .map_err(|_| ApiError::Internal("Goose settings worker failed".into()))?
}

fn action_error(error: impl Display) -> ApiError {
    ApiError::Conflict {
        code: "goose_action_failed",
        message: error.to_string(),
    }
}
