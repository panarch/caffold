use crate::{agent::muse::MuseStatus, app::tasks::TaskState};
use axum::{Json, Router, extract::State, routing::get};

pub(super) fn router() -> Router<TaskState> {
    Router::new().route("/api/muse/status", get(status))
}

async fn status(State(state): State<TaskState>) -> Json<MuseStatus> {
    Json(state.task_runtime.muse().status().await)
}
