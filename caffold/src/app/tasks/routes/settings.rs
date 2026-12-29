//! One direct choice in an open conversation. Hold the same reservation as a prompt
//! through the native acknowledgment, store update and publication.

use super::{commands::working_directory, uploads::check_workspace};
use crate::{
    agent::{ThreadStatus, TurnOptions, driver::SettingsChange},
    app::{
        error::ApiError,
        tasks::{
            TaskState,
            bots::bot_id,
            sessions::{SessionLifecycle, SessionSnapshot},
        },
    },
    task_store::{ComposerSettings, ManagedTask, TaskStore},
};
use axum::{
    Json,
    extract::{Path as AxumPath, State},
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tokio::{spawn, task::spawn_blocking};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    bot: Option<BotTarget>,
    expected: TurnOptions,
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
    spawn(apply(state, task, request))
        .await
        .map_err(|e| ApiError::Internal(format!("Task settings worker failed: {e}")))?
}

async fn apply(
    state: TaskState,
    task: String,
    request: Request,
) -> Result<Json<Updated>, ApiError> {
    let runtime = &state.task_runtime;
    let recipient = runtime.reserve_prompt(&task).await?;

    let target = request.bot.as_ref();
    if bot_id(&state.task_store, &task).await?.as_ref() != target.map(|bot| &bot.bot_id) {
        return Err(conflict());
    }

    if let Some(bot) = target {
        check_workspace(
            Some(&bot.workspace_id),
            recipient.cwd.as_deref().map(Path::new),
        )?;
    }

    let agent = runtime.agent_for(&recipient.managed).await?;
    let snapshot = state
        .task_sessions
        .snapshot(&task)
        .await
        .ok_or_else(conflict)?;
    let cwd = working_directory(recipient.cwd.as_deref(), Some(&snapshot))?;

    if !idle_session(&snapshot, &task, &cwd, agent.generation())
        || runtime.has_approval(&task).await
    {
        return Err(ApiError::Conflict {
            code: "task_not_idle",
            message: "Open the conversation and wait for it to become idle.".into(),
        });
    }

    if request.change.needs_reviewer() && !runtime.reviewer_offer().available {
        return Err(ApiError::BadRequest {
            code: "reviewer_unavailable",
            message: "Configure the approval model first.".into(),
        });
    }

    let mut settings = snapshot.composer_settings(&recipient.managed);
    if settings != request.expected {
        return Err(conflict());
    }

    let change = agent
        .driver()
        .update_settings(&task, &cwd, &settings, request.change)
        .await?;

    change.apply_to(&mut settings);
    save_settings(state.task_store.clone(), &task, &settings).await?;

    let updated = state
        .task_sessions
        .record_setting(&task, snapshot.generation, settings.clone())
        .await
        .ok_or_else(conflict)?;

    let revision = updated.revision;
    runtime.announce_task_state(&task, updated);

    Ok(Json(Updated { revision, settings }))
}

fn idle_session(snapshot: &SessionSnapshot, task: &str, cwd: &str, generation: u64) -> bool {
    let Some(conversation) = &snapshot.conversation else {
        return false;
    };

    snapshot.lifecycle == SessionLifecycle::Subscribed
        && snapshot.generation == generation
        && snapshot.active_turn_id.is_none()
        && conversation.id == task
        && conversation.cwd == cwd
        && conversation.status == ThreadStatus::Idle
        && !conversation.background_work.is_active()
}

async fn save_settings(
    store: TaskStore,
    task: &str,
    settings: &TurnOptions,
) -> Result<(), ApiError> {
    let id = task.to_owned();
    let selected = ComposerSettings {
        model: settings.model.clone(),
        reasoning_effort: settings.effort.clone(),
        speed: settings.speed.clone(),
        permission_mode: settings.permission_mode.clone(),
    };

    spawn_blocking(move || {
        store.transaction(|tables| tables.update_managed_task_composer_settings(&id, &selected))
    })
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?
    .map_err(|e| ApiError::Internal(e.to_string()))?
    .ok_or_else(conflict)?;

    Ok(())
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
    let current = snapshot.ok_or_else(conflict)?.composer_settings(task);
    if &current != expected {
        return Err(conflict());
    }

    Ok(())
}

fn conflict() -> ApiError {
    ApiError::Conflict {
        code: "task_settings_changed",
        message: "The conversation settings changed. Check the latest settings before continuing."
            .into(),
    }
}
