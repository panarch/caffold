//! A Composer selection and the separate baseline check for prompt submission.

use super::uploads::check_workspace;
use crate::{
    agent::{TurnOptions, driver::SettingsChange},
    app::{
        error::ApiError,
        tasks::{
            TaskState,
            runtime::{TaskRuntime, settings_conflict},
            sessions::SessionSnapshot,
        },
    },
    task_store::ManagedTask,
};
use axum::{
    Json,
    extract::{Path as AxumPath, State},
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tokio::spawn;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    bot: Option<BotTarget>,
    change: SettingsChange,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BotTarget {
    bot_id: String,
    workspace_id: String,
}

#[derive(Serialize)]
pub(super) struct Updated {
    revision: u64,
    settings: TurnOptions,
}

pub(super) async fn update_task_settings(
    State(state): State<TaskState>,
    AxumPath(task): AxumPath<String>,
    Json(request): Json<Request>,
) -> Result<Json<Updated>, ApiError> {
    spawn(apply(state.task_runtime, task, request))
        .await
        .map_err(|e| ApiError::Internal(format!("Task settings worker failed: {e}")))?
}

async fn apply(
    runtime: TaskRuntime,
    task: String,
    request: Request,
) -> Result<Json<Updated>, ApiError> {
    let bot_id = request.bot.as_ref().map(|bot| bot.bot_id.as_str());
    let recipient = runtime.reserve_setting(&task, bot_id).await?;
    if let Some(bot) = &request.bot {
        check_workspace(
            Some(&bot.workspace_id),
            recipient.cwd.as_deref().map(Path::new),
        )?;
    }

    let (revision, settings) = runtime.apply_setting(recipient, request.change).await?;
    Ok(Json(Updated { revision, settings }))
}

pub(super) fn check_prompt_settings(
    task: &ManagedTask,
    snapshot: Option<&SessionSnapshot>,
    expected: Option<&TurnOptions>,
) -> Result<(), ApiError> {
    // Explicit API callers can still supply turn options without a picker.
    let Some(expected) = expected else {
        return Ok(());
    };
    let current = snapshot
        .ok_or_else(settings_conflict)?
        .composer_settings(task);
    if &current != expected {
        return Err(settings_conflict());
    }

    Ok(())
}
