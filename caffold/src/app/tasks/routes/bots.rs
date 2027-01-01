use super::{TaskDetailResponse, normal_speed, store::task_store_api_error};
use crate::{
    agent::{AgentError, ThreadStatus, TurnOptions},
    app::{
        error::ApiError,
        tasks::{
            TaskAgent, TaskState, board, bots,
            bots::WorkspaceRow,
            lifecycle::BotWorkspace,
            presence::active_record,
            previews::Previews,
            schedules::{
                self,
                days::{self, Days},
            },
        },
    },
    task_store::{TaskStoreError, TaskStoreTables},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    routing::{delete, get, post},
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(super) fn routes() -> Router<TaskState> {
    Router::new()
        .route("/api/bots", post(create))
        .route("/api/workspaces", get(list))
        .route(
            "/api/workspaces/{id}",
            delete(remove_workspace).patch(rename_workspace),
        )
        .route("/api/workspaces/{id}/reorder", post(reorder_workspace))
        .route(
            "/api/bots/{id}/workspace",
            get(preview).post(move_to_workspace),
        )
        .route("/api/bots/{id}", delete(remove))
        .route("/api/bots/{id}/reorder", post(reorder))
        .route("/api/workspaces/{id}/files-root", get(files_root))
        .route("/api/schedule-calendar", get(schedule_calendar))
        .route("/api/bots/{id}/schedule-runs", get(schedule_history))
        .route(
            "/api/bots/{id}/schedules/{schedule_id}",
            get(schedule_detail),
        )
        .route(
            "/api/bots/{id}/schedules/{schedule_id}/runs",
            get(schedule_runs),
        )
        .route(
            "/api/workspaces/{id}/issues/{issue}",
            get(issue_detail).delete(delete_issue),
        )
        .route("/api/workspaces/{id}/closed-issues", get(closed_issues))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewBot {
    workspace_id: Option<String>,
    workspace_name: Option<String>,
    source_bot_id: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    #[serde(default = "normal_speed")]
    speed: String,
    permission_mode: Option<String>,
    #[serde(default)]
    title_source: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CreatedBot {
    workspace_id: String,
    detail: TaskDetailResponse,
}

async fn create(
    State(state): State<TaskState>,
    Json(input): Json<NewBot>,
) -> Result<Json<CreatedBot>, ApiError> {
    tokio::spawn(async move {
        let workspace = match (
            input.workspace_id,
            input.workspace_name,
            input.source_bot_id,
        ) {
            (Some(id), None, source) => BotWorkspace::Existing { id, source },
            (None, Some(name), None) => BotWorkspace::New(bots::name(&name)?),
            _ => {
                return Err(ApiError::BadRequest {
                    code: "invalid_workspace",
                    message: "Choose a workspace or enter a new workspace name.".into(),
                });
            }
        };

        let created = state
            .lifecycle
            .create_bot(
                &state.task_runtime,
                input.provider.as_deref(),
                input.title_source,
                TurnOptions {
                    model: input.model,
                    effort: input.effort,
                    speed: input.speed,
                    permission_mode: input.permission_mode,
                },
                workspace,
            )
            .await?;

        let detail = state
            .detail
            .read(&created.agent, &created.task.task_id, None)
            .await?;

        Ok(Json(CreatedBot {
            workspace_id: created.workspace_id,
            detail,
        }))
    })
    .await
    .map_err(internal)?
}

async fn list(State(state): State<TaskState>) -> Result<Json<Vec<WorkspaceRow>>, ApiError> {
    bots::snapshot(&state.task_store, &state.task_sessions, &state.task_runtime)
        .await
        .map(Json)
}

async fn remove_workspace(
    State(state): State<TaskState>,
    Path(id): Path<String>,
) -> Result<Json<()>, ApiError> {
    let _guard = state
        .lifecycle
        .workspace_changes
        .clone()
        .write_owned()
        .await;

    let path = state.lifecycle.workspace_directory(&id)?;
    let store = state.task_store;
    tokio::task::spawn_blocking(move || {
        let _guard = _guard;
        let mut staged = false;

        let result = store.transaction(|t| {
            if t.managed_bots()?.iter().any(|b| b.workspace_id == id) {
                return Err(TaskStoreError::BoardInput(
                    "Move or delete the remaining bots first.".into(),
                ));
            }

            if !t.delete_workspace(&id)? {
                return Err(TaskStoreError::BoardInput("Unknown workspace.".into()));
            }

            let nodes = t.node_ids(&id)?;
            t.remove_node_edges(&nodes)?;
            t.remove_issue_labels(&nodes)?;
            t.remove_board_issues(&nodes)?;
            t.remove_board_labels(&id)?;
            t.remove_board_label_sections(&id)?;
            t.remove_board_boxes(&nodes)?;
            t.remove_board_lists(&nodes)?;
            t.remove_nodes(&nodes)?;

            staged = bots::stage_workspace_removal(&path)?;
            Ok(())
        });

        if result.is_ok() {
            state.task_list_events.refresh_bots();
        }

        if staged {
            bots::finish_workspace_removal(&store, &id, &path).map_err(internal)?;
        }

        result.map_err(bots::workspace_error)
    })
    .await
    .map_err(internal)??;

    Ok(Json(()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    name: String,
}

async fn rename_workspace(
    State(state): State<TaskState>,
    Path(id): Path<String>,
    Json(input): Json<Rename>,
) -> Result<Json<()>, ApiError> {
    bots::rename(state.task_store, state.task_list_events, id, &input.name)
        .await
        .map(Json)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReorderWorkspace {
    before_workspace_id: Option<String>,
}

async fn reorder_workspace(
    State(state): State<TaskState>,
    Path(id): Path<String>,
    Json(input): Json<ReorderWorkspace>,
) -> Result<Json<()>, ApiError> {
    let store = state.task_store;
    tokio::task::spawn_blocking(move || {
        store.transaction(|t| t.move_workspace_before(&id, input.before_workspace_id.as_deref()))
    })
    .await
    .map_err(internal)?
    .map_err(task_store_api_error)?;

    state.task_list_events.refresh_bots();
    Ok(Json(()))
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Impact {
    workspace_id: String,
    schedules: Vec<(String, String)>,
}

async fn preview(
    State(state): State<TaskState>,
    Path(id): Path<String>,
) -> Result<Json<Impact>, ApiError> {
    tokio::task::spawn_blocking(move || state.task_store.read(|t| impact(t, &id)))
        .await
        .map_err(internal)?
        .map_err(bots::workspace_error)
        .map(Json)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChangeWorkspace {
    workspace_id: String,
    preview: Impact,
}

async fn move_to_workspace(
    State(state): State<TaskState>,
    Path(bot): Path<String>,
    Json(input): Json<ChangeWorkspace>,
) -> Result<Json<()>, ApiError> {
    tokio::spawn(async move {
        let id = bots::task_id(&state.task_store, &bot).await?;
        let _guard = state.task_sessions.reserve_mutation(&id).await;
        let _shared = state.lifecycle.workspace_changes.read().await;
        let agent = idle(&state, &id).await?;

        let target = input.workspace_id;
        if !state.lifecycle.workspace_directory(&target)?.is_dir() {
            return Err(bots::unavailable());
        }

        let from = input.preview.workspace_id.clone();
        let store = state.task_store;
        let to = target.clone();

        tokio::task::spawn_blocking(move || {
            store.transaction(|t| {
                if impact(t, &bot)? != input.preview || input.preview.workspace_id == to {
                    return Err(TaskStoreError::BoardInput(
                        "Workspace or schedules changed. Review the move again.".into(),
                    ));
                }

                t.change_workspace(&bot, &to)?;
                t.unlink_bot_schedules(&bot)?;
                t.clear_issue_bot(&bot)
            })
        })
        .await
        .map_err(internal)?
        .map_err(bots::workspace_error)?;

        // A rejected preview must not disconnect the active conversation. Once the
        // move is committed, reporting it as failed would invite a second move.
        if let Err(error) = agent.driver().stop_watching(&id).await {
            tracing::warn!(%error, "Failed to end the old workspace observation");
        }
        state.task_sessions.end_observation(&id).await;

        state.task_list_events.refresh_bots();
        state.task_list_events.refresh_board(from);
        state.task_list_events.refresh_board(target);

        Ok(Json(()))
    })
    .await
    .map_err(internal)?
}

async fn remove(
    State(state): State<TaskState>,
    Path(bot_id): Path<String>,
) -> Result<Json<()>, ApiError> {
    tokio::spawn(async move {
        let id = bots::task_id(&state.task_store, &bot_id).await?;
        let _guard = state.task_sessions.reserve_mutation(&id).await;
        state.task_runtime.calls.guard_removal(&id).await?;
        let agent = idle(&state, &id).await?;
        let driver = agent.driver();
        // An open bot can still have viewers at deletion time. Release the
        // provider subscription without dropping the per-conversation lock.
        driver.stop_watching(&id).await?;
        state.task_sessions.end_observation(&id).await;
        driver.delete_conversation_contents(&id).await?;
        let store = state.task_store.clone();
        let target = id.clone();
        let calls = state.task_runtime.calls.clone();
        let previews = state.task_runtime.previews.clone();
        tokio::task::spawn_blocking(move || {
            let files = calls.stage_bot_files(&store, &bot_id)?;
            let preview_ids = store
                .transaction(|t| {
                    for row in t.calls(Some(&bot_id), None, i64::MAX)? {
                        t.delete_call(&row.call_id)?;
                    }
                    let schedules = t.schedule_ids(&bot_id)?;
                    t.remove_schedule_runs(&schedules)?;
                    t.remove_bot_schedules(&bot_id)?;
                    t.clear_issue_bot(&bot_id)?;
                    if !t.delete_bot(&bot_id)? || !t.delete_active_managed_task(&target)? {
                        return Err(TaskStoreError::InvalidRow("managed_bots.task_id"));
                    }
                    t.remove_bot_subscriptions(&bot_id)?;
                    Previews::remove_rows(t, &target)
                })
                .map_err(task_store_api_error)?;

            previews.cleanup(&preview_ids);
            calls.history_changed();
            files.remove()
        })
        .await
        .map_err(internal)??;

        driver.forget_role(&id);
        if let Err(error) = driver.forget_deleted_conversation(&id).await {
            eprintln!("Failed to release bot conversation {id}: {error}");
        }
        state.lifecycle.delete_task_resources(&id).await;
        if let Some(browser) = &state.task_runtime.browser {
            browser.retire(&id).await;
        }
        state.task_list_events.remove_bot(&id);
        Ok(Json(()))
    })
    .await
    .map_err(internal)?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MoveBot {
    before_bot_id: Option<String>,
}

async fn reorder(
    State(state): State<TaskState>,
    Path(id): Path<String>,
    Json(input): Json<MoveBot>,
) -> Result<Json<()>, ApiError> {
    let store = state.task_store.clone();
    tokio::task::spawn_blocking(move || {
        store.transaction(|t| t.move_bot_before(&id, input.before_bot_id.as_deref()))
    })
    .await
    .map_err(internal)?
    .map_err(task_store_api_error)?;
    state.task_list_events.refresh_bots();
    Ok(Json(()))
}

#[derive(Serialize)]
struct FilesRoot {
    path: String,
}

async fn files_root(
    State(state): State<TaskState>,
    Path(id): Path<String>,
) -> Result<Json<FilesRoot>, ApiError> {
    let store = state.task_store;
    let key = id.clone();
    if tokio::task::spawn_blocking(move || store.read(|t| t.workspace(&key)))
        .await
        .map_err(internal)?
        .map_err(internal)?
        .is_none()
    {
        return Err(bots::unavailable());
    }

    let directory = state.lifecycle.workspace_directory(&id)?;
    if !directory.is_dir() {
        return Err(bots::unavailable());
    }

    // Resolve the managed folder. The bot creates files/ only when it has something to share.
    let cwd = state
        .fs
        .logical_path_for_absolute(&directory)
        .map_err(|_| bots::unavailable())?;
    Ok(Json(FilesRoot {
        path: format!("{cwd}/files"),
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CalendarQuery {
    days: String,
    bot_id: Option<String>,
}

async fn schedule_calendar(
    State(state): State<TaskState>,
    Query(query): Query<CalendarQuery>,
) -> Result<Json<Value>, ApiError> {
    let days = Days::parse(&query.days)?;
    let store = state.task_store;
    tokio::task::spawn_blocking(move || {
        let now = Utc::now().timestamp_millis();
        days::calendar(&store, query.bot_id.as_deref(), &days, now)
    })
    .await
    .map_err(internal)?
    .map(Json)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HistoryQuery {
    days: String,
}

async fn schedule_history(
    State(state): State<TaskState>,
    Path(id): Path<String>,
    Query(query): Query<HistoryQuery>,
) -> Result<Json<Value>, ApiError> {
    let days = Days::parse(&query.days)?;
    let store = state.task_store;
    tokio::task::spawn_blocking(move || days::history(&store, &id, &days))
        .await
        .map_err(internal)?
        .map(Json)
}

async fn schedule_detail(
    State(state): State<TaskState>,
    Path((bot, id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    tokio::task::spawn_blocking(move || {
        schedules::detail(&state.task_store, schedules::Reader::Bot(&bot), &id)
    })
    .await
    .map_err(internal)?
    .map(Json)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RunsQuery {
    days: String,
    limit: usize,
}

async fn schedule_runs(
    State(state): State<TaskState>,
    Path((bot, id)): Path<(String, String)>,
    Query(query): Query<RunsQuery>,
) -> Result<Json<Value>, ApiError> {
    let days = Days::parse(&query.days)?;
    let store = state.task_store;
    tokio::task::spawn_blocking(move || days::runs(&store, &bot, &id, &days, query.limit))
        .await
        .map_err(internal)?
        .map(Json)
}

async fn issue_detail(
    State(state): State<TaskState>,
    Path((workspace, id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let store = state.task_store;
    let view = tokio::task::spawn_blocking(move || {
        store.read(|t| board::read(t, &workspace, Some(&[id]), false))
    })
    .await
    .map_err(internal)?
    .map_err(board_error)?;

    Ok(Json(
        view.project(&state.task_runtime, &state.task_sessions)
            .await,
    ))
}

async fn delete_issue(
    State(state): State<TaskState>,
    Path((workspace, id)): Path<(String, String)>,
) -> Result<Json<()>, ApiError> {
    tokio::task::spawn_blocking(move || {
        board::delete(&state.task_store, &state.task_list_events, &workspace, &id)
    })
    .await
    .map_err(internal)?
    .map_err(board_error)
    .map(Json)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CursorPage {
    cursor: Option<String>,
}

async fn closed_issues(
    State(state): State<TaskState>,
    Path(workspace): Path<String>,
    Query(page): Query<CursorPage>,
) -> Result<Json<Value>, ApiError> {
    tokio::task::spawn_blocking(move || {
        state
            .task_store
            .read(|t| board::closed(t, &workspace, page.cursor.as_deref()))
    })
    .await
    .map_err(internal)?
    .map_err(board_error)
    .map(Json)
}

async fn idle(state: &TaskState, id: &str) -> Result<TaskAgent, ApiError> {
    let row = active_record(&state.task_store, id).await?;

    let agent = state.task_runtime.agent_for(&row).await?;
    let driver = agent.driver();

    let busy = match driver.describe(id).await {
        Ok(Some(c)) => {
            matches!(c.status, ThreadStatus::Active { .. }) || c.background_work.is_active()
        }
        Ok(None) | Err(AgentError::ConversationGone(_)) => false,
        Err(e) => return Err(e.into()),
    };

    if busy
        || state
            .task_sessions
            .snapshot(id)
            .await
            .is_some_and(|s| s.active_turn_id.is_some())
    {
        return Err(ApiError::Conflict {
            code: "bot_busy",
            message: "Stop the bot before moving or deleting it.".into(),
        });
    }

    Ok(agent)
}

fn impact(t: &mut TaskStoreTables<'_>, bot: &str) -> Result<Impact, TaskStoreError> {
    let owner = t
        .managed_bot(bot)?
        .ok_or_else(|| TaskStoreError::BoardInput("Unknown bot.".into()))?;

    Ok(Impact {
        workspace_id: owner.workspace_id,
        schedules: t
            .current_schedules(bot)?
            .into_iter()
            .filter(|s| s.issue_id.is_some())
            .map(|s| (s.schedule_id, s.name))
            .collect(),
    })
}

fn board_error(error: TaskStoreError) -> ApiError {
    match error {
        TaskStoreError::IssueOpen => ApiError::Conflict {
            code: "issue_open",
            message: error.to_string(),
        },
        TaskStoreError::BoardInput(_) => ApiError::NotFound {
            code: "issue_not_found",
            message: "Board or issue not found.".into(),
        },
        TaskStoreError::InvalidCursor => ApiError::BadRequest {
            code: "invalid_issue_cursor",
            message: "Invalid closed issue cursor.".into(),
        },
        e => internal(e),
    }
}

fn internal(error: impl std::fmt::Display) -> ApiError {
    ApiError::Internal(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::super::{membership, uploads};
    use super::*;
    use crate::{
        agent::codex::{CodexThreadClient, CodexThreadError, MockCodexResponse},
        app::tasks::{active_list, test_support::task_state_with_codex_client},
        fs::RootedFs,
        task_store::{
            BoardBox, BoardIssue, BoardLabelSection, BoardList, BoardNodeEdge, BotSchedule,
            BotScheduleRun, IssuePlacement, ListBounds, ManagedTask, RunBy, TaskStore,
        },
    };
    use axum::{body::Body, http::HeaderMap};
    use serde_json::{Value, json};
    use std::path::Path as FsPath;
    use uuid::Uuid;

    #[tokio::test]
    async fn a_bot_keeps_its_id_and_workspace_when_the_agent_reports_another_directory() {
        use crate::app::tasks::TaskRecord;
        use axum::{
            body::to_bytes,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;

        let root = tempfile::tempdir().unwrap();
        let id = "test-bot";
        let thread = json!({"id":id,"preview":"check","status":{"type":"idle"},"cwd":root.path(),"createdAt":1.0,"updatedAt":1.0,"turns":[]});
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/start", json!({"thread":thread})),
            MockCodexResponse::ok("thread/name/set", json!({})),
            MockCodexResponse::ok("thread/inject_items", json!({})),
            MockCodexResponse::ok(
                "thread/resume",
                json!({"thread":thread,"cwd":root.path(),"initialTurnsPage":{"data":[],"nextCursor":null,"backwardsCursor":null}}),
            ),
            MockCodexResponse::ok("thread/read", json!({"thread":thread})),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
            MockCodexResponse::ok("thread/delete", json!({})),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;

        let request = Request::post("/api/bots")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"titleSource":"Review releases","workspaceName":"Planning"}"#,
            ))
            .unwrap();
        let response = routes()
            .with_state(state.clone())
            .oneshot(request)
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let created: Value = serde_json::from_slice(&body).unwrap();
        let record: TaskRecord = serde_json::from_value(created["detail"]["task"].clone()).unwrap();
        assert_eq!(record.title, "[REQ] Review releases");
        let bot_id = record.bot_id.unwrap();
        assert_ne!(bot_id, id);
        assert_eq!(record.task_id, id);

        let row = active_record(&state.task_store, id).await.unwrap();
        let workspace_id = created["workspaceId"].as_str().unwrap();
        assert_ne!(workspace_id, bot_id);
        let directory = state.lifecycle.workspace_directory(workspace_id).unwrap();
        assert!(directory.is_dir());
        assert_ne!(directory, root.path());
        assert_eq!(
            state.task_runtime.working_directory(&row).await.unwrap(),
            directory.to_string_lossy()
        );

        let list = list(State(state.clone())).await.unwrap().0;
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].bots[0].task_id, id);
        let regular = active_list::load_cached(state.fs.clone(), state.task_store.clone())
            .await
            .unwrap();
        assert_eq!(
            serde_json::to_value(regular).unwrap(),
            json!({"sections":[],"pinned":[],"unsectioned":[]})
        );

        let tools = &state.task_runtime;
        assert!(
            tools
                .execute_mcp_tool(id, "isolate_current_task", json!({}))
                .await
                .is_err()
        );
        assert!(
            tools
                .execute_mcp_tool(id, "rename_current_task", json!({"name":"ignored"}))
                .await
                .is_err()
        );
        assert!(
            tools
                .execute_mcp_tool(id, "get_task", json!({}))
                .await
                .is_err()
        );
        assert!(
            tools
                .execute_mcp_tool(id, "get_task", json!({"taskId":id}))
                .await
                .is_err()
        );

        let settings = tools
            .execute_mcp_tool(id, "read_current_bot_agent_settings", json!({}))
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&settings).unwrap()["botId"],
            bot_id
        );
        let tasks = tools
            .execute_mcp_tool(id, "list_tasks", json!({}))
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&tasks).unwrap()["tasks"],
            json!([])
        );
        assert!(serde_json::from_value::<NewBot>(json!({"cwd":"."})).is_err());
        assert_eq!(record.cwd, directory.to_string_lossy());

        let file = (
            id.to_string(),
            "20261212-100000-test".to_string(),
            "sample.txt".to_string(),
        );
        let _ = uploads::task_upload(
            State(state.clone()),
            Path(file.clone()),
            HeaderMap::new(),
            Body::from("first"),
        )
        .await
        .unwrap();
        let uploaded = directory.join(".caffold/uploads/20261212-100000-test/sample.txt");
        assert_eq!(std::fs::read_to_string(&uploaded).unwrap(), "first");
        assert!(
            uploads::task_upload(
                State(state.clone()),
                Path(file),
                HeaderMap::new(),
                Body::from("second")
            )
            .await
            .is_err()
        );
        assert_eq!(std::fs::read_to_string(&uploaded).unwrap(), "first");

        let untouched = root.path().join("untouched");
        std::fs::write(&untouched, "somebody else's file").unwrap();

        let _ = remove(State(state.clone()), Path(bot_id.clone()))
            .await
            .unwrap();
        assert!(directory.is_dir());
        assert!(uploaded.is_file());

        let occupied = directory.with_extension("deleting");
        std::fs::create_dir(&occupied).unwrap();
        assert!(
            remove_workspace(State(state.clone()), Path(workspace_id.to_owned()))
                .await
                .is_err()
        );
        assert!(
            state
                .task_store
                .read(|t| t.workspace(workspace_id))
                .unwrap()
                .is_some()
        );
        assert!(uploaded.is_file());

        std::fs::remove_dir(occupied).unwrap();
        let _ = remove_workspace(State(state.clone()), Path(workspace_id.to_owned()))
            .await
            .unwrap();
        assert!(!directory.exists());
        assert!(untouched.is_file());

        state
            .task_store
            .read(|t| {
                assert!(t.managed_task(id)?.is_none());
                assert!(!t.is_bot(id)?);
                Ok(())
            })
            .unwrap();
    }

    #[tokio::test]
    async fn a_new_bot_in_an_empty_workspace_gets_the_last_bots_board_and_files() {
        use crate::app::tasks::test_support::resumed_task;

        let root = tempfile::tempdir().unwrap();
        let workspace = Uuid::now_v7().to_string();
        let directory = root
            .path()
            .canonicalize()
            .unwrap()
            .join(".caffold-test/workspaces")
            .join(&workspace);

        let old = resumed_task("first", &directory);
        let next = resumed_task("new", &directory);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({"thread": old["thread"]})),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
            MockCodexResponse::ok("thread/delete", json!({})),
            MockCodexResponse::ok("thread/start", json!({"thread": next["thread"]})),
            MockCodexResponse::ok("thread/name/set", json!({})),
            MockCodexResponse::ok("thread/inject_items", json!({})),
            MockCodexResponse::ok("thread/resume", next),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;

        assert_eq!(
            state.lifecycle.new_workspace_directory(&workspace).unwrap(),
            directory
        );
        std::fs::create_dir(directory.join("files")).unwrap();
        std::fs::write(directory.join("files/plan.md"), "Release").unwrap();

        let mut first = ManagedTask::new("first", RunBy::Codex, None, None, None);
        first.codex_cwd = Some(directory.display().to_string());
        let original = Uuid::now_v7().to_string();
        state
            .task_store
            .transaction(|t| {
                t.insert_workspace(&workspace, "Shared")?;
                t.insert_managed_task(&first)?;
                t.register_bot(&original, "first", &workspace)?;
                board::insert_issues(
                    t,
                    &[BoardIssue {
                        workspace_id: workspace.clone(),
                        issue_id: "card".into(),
                        title: "Release".into(),
                        description: String::new(),
                        placement: IssuePlacement::Card {
                            row: 0,
                            column: 0,
                            box_id: None,
                        },
                        task_id: None,
                        bot_id: None,
                    }],
                )?;
                Ok(())
            })
            .unwrap();

        let _ = remove(State(state.clone()), Path(original.clone()))
            .await
            .unwrap();

        let empty = list(State(state.clone())).await.unwrap().0;
        assert_eq!(empty.len(), 1);
        assert!(empty[0].bots.is_empty());

        let input =
            serde_json::from_value(json!({"workspaceId":workspace,"titleSource":"Continue"}))
                .unwrap();
        let Json(created) = create(State(state.clone()), Json(input)).await.unwrap();
        assert_eq!(created.workspace_id, workspace);

        let bot = state
            .task_store
            .read(|t| t.bot_for_task("new"))
            .unwrap()
            .unwrap();
        assert_ne!(bot.bot_id, original);

        let board = state
            .task_runtime
            .execute_mcp_tool("new", "get_board", json!({}))
            .await
            .unwrap();
        let board: Value = serde_json::from_str(&board).unwrap();
        assert_eq!(board["workspaceId"], workspace);
        assert_eq!(board["issues"][0]["issueId"], "card", "{board}");

        let task = state.task_store.get("new").unwrap().unwrap();
        let cwd = state.task_runtime.working_directory(&task).await.unwrap();
        assert_eq!(FsPath::new(&cwd), directory);
        assert_eq!(
            std::fs::read_to_string(directory.join("files/plan.md")).unwrap(),
            "Release"
        );
    }

    #[tokio::test]
    async fn rejected_creation_removes_only_the_directory_it_allocated() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let other = state
            .lifecycle
            .new_workspace_directory(&Uuid::now_v7().to_string())
            .unwrap();

        let input =
            serde_json::from_value(json!({"provider":"unknown","workspaceName":"New"})).unwrap();
        let result = create(State(state.clone()), Json(input)).await;
        assert!(matches!(
            result,
            Err(ApiError::BadRequest {
                code: "unsupported_provider",
                ..
            })
        ));
        assert!(other.is_dir());
        assert_eq!(
            std::fs::read_dir(other.parent().unwrap()).unwrap().count(),
            1
        );
        assert!(list(State(state)).await.unwrap().0.is_empty());
    }

    #[tokio::test]
    async fn a_busy_bot_and_its_files_survive_a_delete_attempt() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({"thread":{
                "id":"bot","preview":"running","status":{"type":"active","activeFlags":[]},
                "cwd":root.path(),"createdAt":1.0,"updatedAt":1.0,"turns":[]
            }}),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let bot_id = Uuid::now_v7().to_string();
        let dir = state.lifecycle.new_workspace_directory(&bot_id).unwrap();
        let mut row = ManagedTask::new("bot", RunBy::Codex, None, None, None);
        row.codex_cwd = Some(dir.to_string_lossy().into_owned());
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&row)?;
                t.insert_bot(&bot_id, "bot")
            })
            .unwrap();

        let result = remove(State(state.clone()), Path(bot_id.clone())).await;
        assert!(
            matches!(
                result,
                Err(ApiError::Conflict {
                    code: "bot_busy",
                    ..
                })
            ),
            "{result:?}"
        );
        assert!(dir.is_dir());
        assert_eq!(
            list(State(state)).await.unwrap().0[0].bots[0].task_id,
            "bot"
        );
    }

    #[tokio::test]
    async fn retrying_bot_deletion_leaves_the_board_and_files_until_workspace_deletion() {
        let root = tempfile::tempdir().unwrap();
        let thread = json!({
            "id":"bot","preview":"waiting","status":{"type":"idle"},
            "cwd":root.path(),"createdAt":1.0,"updatedAt":1.0,"turns":[]
        });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({"thread":thread})),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
            MockCodexResponse::error(
                "thread/delete",
                CodexThreadError::Protocol("refused".into()),
            ),
            MockCodexResponse::ok("thread/read", json!({"thread":thread})),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"notSubscribed"})),
            MockCodexResponse::ok("thread/delete", json!({})),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;

        let bot_id = Uuid::now_v7().to_string();
        let dir = state.lifecycle.new_workspace_directory(&bot_id).unwrap();
        let mut row = ManagedTask::new("bot", RunBy::Codex, None, None, None);
        row.codex_cwd = Some(dir.to_string_lossy().into_owned());
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&row)?;
                t.insert_bot(&bot_id, "bot")?;
                t.insert_managed_task(&ManagedTask::new("worker", RunBy::Codex, None, None, None))?;
                t.set_task_subscription(&bot_id, "worker", true)?;
                Ok(())
            })
            .unwrap();

        let issue = BoardIssue {
            issue_id: "issue".into(),
            workspace_id: bot_id.clone(),
            title: "Plan".into(),
            description: String::new(),
            placement: IssuePlacement::Card {
                row: 0,
                column: 0,
                box_id: Some("b".into()),
            },
            task_id: Some("worker".into()),
            bot_id: Some(bot_id.clone()),
        };
        state
            .task_store
            .transaction(|t| {
                board::insert_boxes(
                    t,
                    &[BoardBox {
                        parent_box_id: None,
                        box_id: "b".into(),
                        workspace_id: bot_id.clone(),
                        name: "Review".into(),
                        color: "blue".into(),
                        position: 0,
                    }],
                )?;
                t.insert_label_sections(&[BoardLabelSection {
                    section_id: "scope".into(),
                    workspace_id: bot_id.clone(),
                    name: "Scope".into(),
                    position: 0,
                }])?;
                board::insert_lists(
                    t,
                    &[BoardList {
                        parent_box_id: None,
                        list_id: "l".into(),
                        workspace_id: bot_id.clone(),
                        name: "QA".into(),
                        color: "blue".into(),
                        bounds: ListBounds::new(2, 0, 2).unwrap(),
                        join_left: true,
                        position: 0,
                    }],
                )?;
                board::insert_issues(t, &[issue])?;
                t.insert_node_edges(&[BoardNodeEdge {
                    source_node_id: "l".into(),
                    target_node_id: "b".into(),
                }])
            })
            .unwrap();

        let schedule = BotSchedule {
            previous_schedule_id: None,
            issue_id: Some("issue".into()),
            schedule_id: "s".into(),
            bot_id: bot_id.clone(),
            name: "n".into(),
            prompt: "original".into(),
            dtstart: "20261216T090000Z".into(),
            rrule: None,
            next_run_at: None,
        };
        let mut receipt = BotScheduleRun {
            run_id: Uuid::now_v7().to_string(),
            schedule_id: "s".into(),
            scheduled_at: 1,
            attempted_at: 2,
            result: "rejected".into(),
            reason: Some("The bot's managed directory is unavailable.".into()),
        };
        state
            .task_store
            .transaction(|t| t.insert_schedule(&schedule))
            .unwrap();
        state.lifecycle.schedules().record(&receipt).unwrap();

        let result = state
            .task_runtime
            .execute_mcp_tool("bot", "create_preview", json!({"title":"Site"}))
            .await
            .unwrap();
        let site: Value = serde_json::from_str(&result).unwrap();
        let path = FsPath::new(site["directoryPath"].as_str().unwrap());
        let result = remove(State(state.clone()), Path(bot_id.clone())).await;
        assert!(result.is_err());
        assert!(path.is_dir());
        assert_eq!(
            state.task_store.read(|t| t.previews("bot")).unwrap().len(),
            1
        );
        let issue = state.task_store.read(|t| t.issue("issue")).unwrap();
        assert_eq!(issue.unwrap().bot_id.as_ref(), Some(&bot_id));
        let runs = schedule_runs(
            State(state.clone()),
            Path((bot_id.clone(), "s".into())),
            Query(RunsQuery {
                days: "1970-01-01T00:00:00Z,1970-01-02T00:00:00Z".into(),
                limit: 1,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(
            runs["runs"][0]["reason"],
            "The bot's managed directory is unavailable."
        );

        assert_schedule_detail_available(&state, &bot_id).await;

        assert!(dir.is_dir());
        assert!(
            state
                .task_store
                .read(|t| t.subscribed_bots("worker"))
                .unwrap()
                .contains(&bot_id)
        );
        assert_eq!(
            list(State(state.clone())).await.unwrap().0[0].bots[0].task_id,
            "bot"
        );

        let _ = remove(State(state.clone()), Path(bot_id.clone()))
            .await
            .unwrap();

        assert!(!path.exists());
        assert!(
            state
                .task_store
                .read(|t| t.previews("bot"))
                .unwrap()
                .is_empty()
        );
        receipt.run_id = Uuid::now_v7().to_string();
        state.lifecycle.schedules().record(&receipt).unwrap();

        state
            .task_store
            .read(|t| {
                let issue = t.issue("issue")?.unwrap();
                assert_eq!(issue.bot_id, None);
                assert_eq!(issue.task_id.as_deref(), Some("worker"));
                assert!(t.managed_task("worker")?.is_some());
                assert!(!t.node_ids(&bot_id)?.is_empty());
                assert!(!t.node_edges(&["b".into(), "l".into()])?.is_empty());
                assert!(!t.board_boxes(&bot_id)?.is_empty());
                assert!(!t.board_label_sections(&bot_id)?.is_empty());
                assert!(!t.board_lists(&bot_id)?.is_empty());
                assert!(t.schedule("s")?.is_none());
                assert!(t.schedule_runs(&["s".into()], None, 20)?.is_empty());
                Ok(())
            })
            .unwrap();

        assert!(dir.exists());
        assert!(
            state
                .task_store
                .read(|t| t.subscribed_bots("worker"))
                .unwrap()
                .is_empty()
        );
        assert!(
            list(State(state.clone())).await.unwrap().0[0]
                .bots
                .is_empty()
        );

        let _ = remove_workspace(State(state.clone()), Path(bot_id.clone()))
            .await
            .unwrap();
        assert!(!dir.exists());
        assert!(
            state
                .task_store
                .read(|t| t.issue("issue"))
                .unwrap()
                .is_none()
        );

        let late = remove(State(state), Path(bot_id.clone())).await;
        assert!(matches!(
            late,
            Err(ApiError::NotFound {
                code: "bot_not_found",
                ..
            })
        ));
    }

    async fn assert_schedule_detail_available(state: &TaskState, bot_id: &str) {
        use axum::{
            body::to_bytes,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;

        let app = routes().with_state(state.clone());
        let get = async |bot: &str, id: &str| {
            app.clone()
                .oneshot(
                    Request::get(format!("/api/bots/{bot}/schedules/{id}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap()
        };

        let response = get(bot_id, "s").await;
        assert_eq!(response.status(), StatusCode::OK);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let item: Value = serde_json::from_slice(&bytes).unwrap();

        assert_eq!(item["prompt"], "original");
        assert_eq!(item["active"], false);
        assert_eq!(item.get("nextScheduleId"), Some(&Value::Null));

        assert_eq!(get(bot_id, "missing").await.status(), StatusCode::NOT_FOUND);
        assert_eq!(get("missing", "s").await.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn schedule_routes_read_the_days_they_are_asked_for() {
        use axum::{
            body::to_bytes,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;

        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&ManagedTask::new("pm", RunBy::Codex, None, None, None))?;
                t.insert_bot("bot", "pm")?;
                t.insert_schedule(&BotSchedule {
                    schedule_id: "s".into(),
                    bot_id: "bot".into(),
                    name: "Daily".into(),
                    prompt: "Check it".into(),
                    dtstart: "20991201T090000Z".into(),
                    rrule: Some("FREQ=DAILY;COUNT=2".into()),
                    next_run_at: Some(4_099_802_400_000),
                    issue_id: None,
                    previous_schedule_id: None,
                })
            })
            .unwrap();

        let app = routes().with_state(state);
        let get = async |path: &str| {
            let response = app
                .clone()
                .oneshot(
                    Request::get(format!("/api/{path}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let status = response.status();
            let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice(&bytes).unwrap_or(Value::Null),
            )
        };

        let days = "days=2099-12-01T00:00:00Z,2099-12-02T00:00:00Z,2099-12-03T00:00:00Z";
        for path in [
            format!("schedule-calendar?{days}"),
            format!("schedule-calendar?{days}&botId=bot"),
        ] {
            let (status, view) = get(&path).await;
            assert_eq!(status, StatusCode::OK, "{path}");
            assert_eq!(view["schedules"][0]["name"], "Daily");
            assert_eq!(view["days"][1]["reservations"][0]["count"], 1);
            assert_eq!(view["botIds"], json!(["bot"]));
        }

        let (status, view) = get(&format!("bots/bot/schedule-runs?{days}")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(view["days"], json!([{"runs":[]}, {"runs":[]}]));

        let (status, view) = get(&format!("bots/bot/schedules/s/runs?{days}&limit=10")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(view, json!({"runs":[],"more":false}));

        for (path, status) in [
            (
                format!("schedule-calendar?{days}&botId=missing"),
                StatusCode::NOT_FOUND,
            ),
            (
                format!("bots/missing/schedule-runs?{days}"),
                StatusCode::NOT_FOUND,
            ),
            (
                format!("bots/bot/schedules/missing/runs?{days}&limit=10"),
                StatusCode::NOT_FOUND,
            ),
            (
                "schedule-calendar?days=today".into(),
                StatusCode::BAD_REQUEST,
            ),
            ("schedule-calendar".into(), StatusCode::BAD_REQUEST),
        ] {
            assert_eq!(get(&path).await.0, status, "{path}");
        }
    }

    #[tokio::test]
    async fn a_missing_workspace_directory_blocks_use_but_not_bot_deletion() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/read",
                json!({"thread":{
                    "id":"lost","preview":"ready","status":{"type":"idle"},
                    "cwd":root.path(),"createdAt":1.0,"updatedAt":1.0,"turns":[]
                }}),
            ),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"notLoaded"})),
            MockCodexResponse::ok("thread/delete", json!({})),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let bot_id = Uuid::now_v7().to_string();
        let path = state.lifecycle.new_workspace_directory(&bot_id).unwrap();
        let mut row = ManagedTask::new("lost", RunBy::Codex, None, None, None);
        row.codex_cwd = Some(path.to_string_lossy().into_owned());
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&row)?;
                t.insert_bot(&bot_id, "lost")
            })
            .unwrap();

        std::fs::remove_dir(&path).unwrap();
        let result = state.task_runtime.working_directory(&row).await;
        assert!(result.is_err());
        assert!(!path.exists());

        let _ = remove(State(state.clone()), Path(bot_id.clone()))
            .await
            .unwrap();
        assert!(list(State(state)).await.unwrap().0[0].bots.is_empty());
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn a_wrong_stored_cwd_cannot_redirect_one_bot_into_another() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let first_id = Uuid::now_v7().to_string();
        let first_dir = state.lifecycle.new_workspace_directory(&first_id).unwrap();
        let second_id = Uuid::now_v7().to_string();
        let second_dir = state.lifecycle.new_workspace_directory(&second_id).unwrap();
        let marker = second_dir.join("keep.md");
        std::fs::write(&marker, "second bot").unwrap();

        let mut first = ManagedTask::new("first", RunBy::Codex, None, None, None);
        let mut second = ManagedTask::new("second", RunBy::Codex, None, None, None);
        second.codex_cwd = Some(second_dir.to_string_lossy().into_owned());
        first.codex_cwd = second.codex_cwd.clone();
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&first)?;
                t.insert_bot(&first_id, "first")?;
                t.insert_managed_task(&second)?;
                t.insert_bot(&second_id, "second")
            })
            .unwrap();

        assert_eq!(
            state.task_runtime.working_directory(&first).await.unwrap(),
            first_dir.to_string_lossy()
        );
        assert_eq!(
            state
                .task_runtime
                .reserve_prompt("first")
                .await
                .unwrap()
                .cwd
                .as_deref(),
            first_dir.to_str()
        );

        let file = (
            "first".into(),
            "20261212-100000-test".into(),
            "sample.txt".into(),
        );
        let upload = uploads::task_upload(
            State(state.clone()),
            Path(file),
            HeaderMap::new(),
            Body::from("wrong bot"),
        )
        .await;
        assert!(upload.is_ok());
        assert!(!second_dir.join(".caffold").exists());

        let note = state
            .task_runtime
            .execute_mcp_tool(
                "first",
                "create_note",
                json!({"name":"Private","contentPath":"keep.md"}),
            )
            .await;
        assert!(note.is_err());
        assert!(
            state
                .task_store
                .read(|t| t.note_summaries())
                .unwrap()
                .is_empty()
        );

        assert!(first_dir.is_dir());
        assert_eq!(std::fs::read_to_string(marker).unwrap(), "second bot");
        assert_eq!(
            bots::task_id(&state.task_store, &second_id).await.unwrap(),
            "second"
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn files_root_uses_bot_membership_and_existing_workspace_reads_without_an_agent() {
        use crate::app::workspace;
        use axum::{
            body::to_bytes,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;

        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let bot_id = Uuid::now_v7().to_string();
        let dir = state.lifecycle.new_workspace_directory(&bot_id).unwrap();
        let mut row = ManagedTask::new("private-thread", RunBy::Codex, None, None, None);
        row.codex_cwd = Some(dir.to_string_lossy().into_owned());
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&row)?;
                t.insert_bot(&bot_id, "private-thread")
            })
            .unwrap();
        let app = routes()
            .with_state(state.clone())
            .merge(workspace::router(state.fs.clone()));
        let get = |url: String| {
            app.clone()
                .oneshot(Request::get(url).body(Body::empty()).unwrap())
        };

        let response = get("/api/bots/private-thread/files-root".into())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);

        let url = format!("/api/workspaces/{bot_id}/files-root");
        let response = get(url.clone()).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        let path = body["path"].as_str().unwrap();
        assert_eq!(
            path,
            format!(
                "{}/files",
                state.fs.logical_path_for_absolute(&dir).unwrap()
            )
        );

        let list = format!("/api/list?path={path}");
        assert_eq!(
            get(list.clone()).await.unwrap().status(),
            StatusCode::NOT_FOUND
        );
        let files = dir.join("files");
        assert!(!files.exists());

        std::fs::create_dir(&files).unwrap();
        let response = get(list.clone()).await.unwrap();
        let empty: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(empty["entries"], json!([]));

        std::fs::write(dir.join("private.txt"), "private").unwrap();
        std::fs::write(files.join("ticket.pdf"), b"%PDF-1.7").unwrap();
        let response = get(list).await.unwrap();
        let listing: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(listing["entries"].as_array().unwrap().len(), 1);
        assert_eq!(listing["entries"][0]["name"], "ticket.pdf");
        for endpoint in ["document", "download"] {
            let response = get(format!("/api/{endpoint}?path={path}/ticket.pdf"))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(
                &to_bytes(response.into_body(), 4096).await.unwrap()[..],
                b"%PDF-1.7"
            );
        }

        std::fs::remove_dir_all(&dir).unwrap();
        let response = get(url.clone()).await.unwrap();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let error: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(error["error"]["code"], "bot_directory_unavailable");
        assert!(!error.to_string().contains(&dir.display().to_string()));
        assert!(!dir.exists());

        state
            .task_store
            .transaction(|t| t.delete_bot(&bot_id))
            .unwrap();
        assert_eq!(get(url).await.unwrap().status(), StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn bot_lists_hide_an_agent_approval_wait_until_a_person_can_answer() {
        use crate::agent::{Conversation, codex::CodexThread};
        use crate::app::tasks::{live::TaskLiveSource, test_support::task_thread_list};
        use futures_util::StreamExt;

        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let bot_id = Uuid::now_v7().to_string();
        let directory = state.lifecycle.new_workspace_directory(&bot_id).unwrap();
        let mut row = ManagedTask::new("thread", RunBy::Codex, None, None, None);
        row.codex_cwd = Some(directory.to_string_lossy().into_owned());
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&row)?;
                t.insert_bot(&bot_id, "thread")
            })
            .unwrap();

        let mut thread = task_thread_list("thread", &directory)["data"][0].clone();
        thread["status"] = json!({ "type": "active", "activeFlags": ["waitingOnApproval"] });
        let thread: CodexThread = serde_json::from_value(thread).unwrap();
        state
            .task_sessions
            .register_created_thread(
                &client.driver(),
                1,
                Conversation::from(&thread),
                None,
                Default::default(),
            )
            .await;

        let running = json!({ "type": "active", "activeFlags": [] });
        let initial = list(State(state.clone())).await.unwrap();
        assert_eq!(json!(initial.0)[0]["bots"][0]["threadStatus"], running);

        let mut stream = Box::pin(TaskLiveSource::new(&state).bot_list());
        let event = stream.next().await.unwrap();
        assert_eq!(
            json!(event)["payload"][0]["bots"][0]["threadStatus"],
            running
        );
    }

    #[tokio::test]
    async fn bot_snapshots_follow_membership_without_leaking_events_to_the_task_list() {
        use crate::app::tasks::live::{TaskListLiveEvent, TaskLiveSource};
        use futures_util::StreamExt;

        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let live = TaskLiveSource::new(&state);
        let mut bots = Box::pin(live.bot_list());
        let initial = bots.next().await.unwrap();
        assert_eq!(
            json!(initial),
            json!({"type":"bot-list-snapshot","payload":[]})
        );

        let mut tasks = live.task_list().await.unwrap();
        assert!(matches!(
            tasks.next().await,
            Some(TaskListLiveEvent::Snapshot(_))
        ));

        let id = Uuid::now_v7().to_string();
        let directory = state.lifecycle.new_workspace_directory(&id).unwrap();
        let mut row = ManagedTask::new("thread", RunBy::Codex, None, None, None);
        row.codex_cwd = Some(directory.to_string_lossy().into_owned());
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&row)?;
                t.insert_bot(&id, "thread")
            })
            .unwrap();
        state.task_list_events.refresh_bots();
        let added = bots.next().await.unwrap();
        let entry = &json!(added)["payload"][0]["bots"][0];
        assert_eq!(entry["botId"], id);
        assert_eq!(entry["taskId"], "thread");
        assert!(entry.get("cwd").is_none());
        assert!(entry.get("sectionId").is_none());

        state
            .task_store
            .update_display_name("thread", "Renamed")
            .unwrap();
        state.task_list_events.refresh_bots();
        let renamed = bots.next().await.unwrap();
        assert_eq!(json!(renamed)["payload"][0]["bots"][0]["title"], "Renamed");

        state
            .task_store
            .transaction(|t| {
                t.delete_bot(&id)?;
                t.delete_active_managed_task("thread")?;
                Ok(())
            })
            .unwrap();
        state.task_list_events.remove_bot("thread");
        let deleted = bots.next().await.unwrap();
        assert_eq!(json!(deleted)["payload"][0]["bots"], json!([]));

        state.task_list_events.refresh();
        assert!(matches!(
            tasks.next().await,
            Some(TaskListLiveEvent::Refresh)
        ));
    }

    #[tokio::test]
    async fn bot_history_and_prompt_tools_resolve_only_their_declared_target_kind() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/turns/list",
            json!({"data":[],"nextCursor":null}),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let bot_id = Uuid::now_v7().to_string();
        let directory = state.lifecycle.new_workspace_directory(&bot_id).unwrap();
        let mut bot = ManagedTask::new("C", RunBy::Codex, None, None, None);
        bot.codex_cwd = Some(directory.to_string_lossy().into_owned());
        let regular = ManagedTask::new("T", RunBy::Codex, None, None, None);
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&regular)?;
                t.insert_managed_task(&bot)?;
                t.insert_bot(&bot_id, "C")
            })
            .unwrap();

        let runtime = &state.task_runtime;
        let blocked = runtime
            .execute_mcp_tool("T", "read_bot_history", json!({"botId":bot_id}))
            .await;
        assert!(blocked.is_err());
        let regular_history = runtime
            .execute_mcp_tool("C", "read_task_history", json!({"taskId":"C"}))
            .await;
        assert!(regular_history.is_err());
        let wrong_id = runtime
            .execute_mcp_tool("C", "read_bot_history", json!({"botId":"C"}))
            .await;
        assert!(wrong_id.is_err());
        let to_task = runtime
            .execute_mcp_tool(
                "C",
                "send_task_prompt",
                json!({"taskId":"C","prompt":"blocked"}),
            )
            .await;
        assert!(to_task.is_err());
        let to_bot = runtime
            .execute_mcp_tool(
                "T",
                "send_bot_prompt",
                json!({"botId":"T","prompt":"blocked"}),
            )
            .await;
        assert!(to_bot.is_err());

        let result = runtime
            .execute_mcp_tool("C", "read_bot_history", json!({"botId":bot_id}))
            .await
            .unwrap();
        let page: Value = serde_json::from_str(&result).unwrap();
        assert_eq!(page["source"]["botId"], bot_id);
        assert!(page["source"].get("taskId").is_none());
    }

    #[tokio::test]
    async fn membership_actions_respect_both_lists() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let first_id = Uuid::now_v7().to_string();
        let second_id = Uuid::now_v7().to_string();
        let mut first = ManagedTask::new("first", RunBy::Codex, None, None, None);
        first.codex_cwd = Some(
            state
                .lifecycle
                .new_workspace_directory(&first_id)
                .unwrap()
                .to_string_lossy()
                .into_owned(),
        );
        let mut second = ManagedTask::new("second", RunBy::Codex, None, None, None);
        second.codex_cwd = Some(
            state
                .lifecycle
                .new_workspace_directory(&second_id)
                .unwrap()
                .to_string_lossy()
                .into_owned(),
        );
        let task = ManagedTask::new("task", RunBy::Codex, None, None, None);
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&task)?;
                t.insert_managed_task(&first)?;
                t.insert_bot(&first_id, "first")?;
                t.insert_managed_task(&second)?;
                t.insert_bot(&second_id, "second")
            })
            .unwrap();

        assert_ne!(
            state.task_runtime.working_directory(&first).await.unwrap(),
            state.task_runtime.working_directory(&second).await.unwrap()
        );

        let pin = membership::task_pin(State(state.clone()), Path("first".into())).await;
        assert!(matches!(
            pin,
            Err(ApiError::BadRequest {
                code: "not_regular_task",
                ..
            })
        ));
        let archive = membership::task_archive(State(state.clone()), Path("first".into())).await;
        assert!(matches!(
            archive,
            Err(ApiError::BadRequest {
                code: "not_regular_task",
                ..
            })
        ));
        let deleted = remove(State(state.clone()), Path("task".into())).await;
        assert!(matches!(
            deleted,
            Err(ApiError::NotFound {
                code: "bot_not_found",
                ..
            })
        ));
        assert!(active_record(&state.task_store, "task").await.is_ok());

        let before = list(State(state.clone())).await.unwrap().0;
        assert_eq!(before[0].bots[0].task_id, "second");
        assert!(
            reorder(
                State(state.clone()),
                Path(first_id.clone()),
                Json(MoveBot {
                    before_bot_id: Some(second_id.clone())
                })
            )
            .await
            .is_err()
        );

        let _ = reorder_workspace(
            State(state.clone()),
            Path(first_id.clone()),
            Json(ReorderWorkspace {
                before_workspace_id: Some(second_id),
            }),
        )
        .await
        .unwrap();
        let after = list(State(state.clone())).await.unwrap().0;
        assert_eq!(after[0].bots[0].task_id, "first");
        assert_eq!(after[1].bots[0].task_id, "second");

        let invalid = reorder(
            State(state.clone()),
            Path("task".into()),
            Json(MoveBot {
                before_bot_id: None,
            }),
        )
        .await;
        assert!(invalid.is_err());
        assert_eq!(list(State(state)).await.unwrap().0.len(), 2);
    }

    #[test]
    fn incomplete_registration_cannot_start_a_bot_as_a_task() {
        let store = TaskStore::memory().unwrap();
        store
            .transaction(|t| t.insert_bot("orphan", "missing"))
            .unwrap();
        let result = store.read(bots::registered);
        assert!(matches!(
            result,
            Err(TaskStoreError::InvalidRow("managed_bots.task_id"))
        ));

        let row = ManagedTask::new("missing", RunBy::Codex, None, None, None);
        store.transaction(|t| t.insert_managed_task(&row)).unwrap();
        let result = store.read(bots::registered);
        assert!(matches!(result, Err(TaskStoreError::InvalidRow("bot cwd"))));
    }

    #[test]
    fn both_sides_of_bot_registration_roll_back_together() {
        let bot_id = Uuid::now_v7().to_string();
        let store = TaskStore::memory().unwrap();
        let row = ManagedTask::new(
            "bot",
            RunBy::Grok {
                cwd: "/bots/example".into(),
            },
            None,
            None,
            None,
        );

        let result: Result<(), _> = store.transaction(|t| {
            t.insert_managed_task(&row)?;
            t.insert_bot(&bot_id, "bot")?;
            t.insert_bot(&bot_id, "bot")
        });
        assert!(result.is_err());
        store
            .read(|t| {
                assert!(t.managed_task("bot")?.is_none());
                assert!(!t.is_bot("bot")?);
                Ok(())
            })
            .unwrap();

        store
            .transaction(|t| {
                t.insert_managed_task(&row)?;
                t.insert_bot(&bot_id, "bot")
            })
            .unwrap();
        let result: Result<(), _> = store.transaction(|t| {
            assert!(t.delete_bot(&bot_id)?);
            assert!(t.delete_active_managed_task("bot")?);
            Err(TaskStoreError::InvalidRow(
                "simulated failure after both writes",
            ))
        });
        assert!(result.is_err());
        store
            .read(|t| {
                assert!(t.is_bot("bot")?);
                assert!(t.managed_task("bot")?.is_some());
                Ok(())
            })
            .unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn workspace_directory_rejects_a_symlink_in_place_of_the_folder() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;

        let workspace_id = Uuid::now_v7().to_string();
        let dir = state
            .lifecycle
            .new_workspace_directory(&workspace_id)
            .unwrap();
        assert_eq!(
            state.lifecycle.workspace_directory(&workspace_id).unwrap(),
            dir
        );

        std::fs::remove_dir(&dir).unwrap();
        std::os::unix::fs::symlink(root.path(), &dir).unwrap();
        assert!(state.lifecycle.workspace_directory(&workspace_id).is_err());
    }

    #[tokio::test]
    async fn two_bots_share_one_board_and_only_the_moving_bot_loses_its_issue_links() {
        let root = tempfile::tempdir().unwrap();
        let from = Uuid::now_v7().to_string();
        let to = Uuid::now_v7().to_string();

        let thread = json!({
            "id": "pm",
            "status": {"type": "idle"},
            "cwd": root.path(),
            "preview": "pm",
            "createdAt": 1,
            "updatedAt": 1,
            "turns": []
        });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({"thread":thread})),
            MockCodexResponse::ok("thread/unsubscribe", json!({"status":"unsubscribed"})),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;

        let old = state.lifecycle.new_workspace_directory(&from).unwrap();
        let new = state.lifecycle.new_workspace_directory(&to).unwrap();
        std::fs::write(old.join("plan"), "first").unwrap();
        std::fs::write(new.join("plan"), "second").unwrap();

        let store = &state.task_store;
        store
            .transaction(|t| {
                t.insert_workspace(&from, "Office")?;
                t.insert_workspace(&to, "Team")?;
                t.insert_managed_task(&ManagedTask::new("task", RunBy::Codex, None, None, None))?;

                for (task, bot) in [("pm", "alice"), ("review", "bob")] {
                    let mut row = ManagedTask::new(task, RunBy::Codex, None, None, None);
                    row.codex_cwd = Some(old.display().to_string());
                    row.display_name = task.to_owned();
                    t.insert_managed_task(&row)?;
                    t.register_bot(bot, task, &from)?;
                }

                board::insert_issues(
                    t,
                    &[("card", 0, "alice"), ("next", 1, "bob")].map(|(id, column, bot)| {
                        BoardIssue {
                            workspace_id: from.clone(),
                            issue_id: id.into(),
                            title: "Shared".into(),
                            description: String::new(),
                            placement: IssuePlacement::Card {
                                row: 0,
                                column,
                                box_id: None,
                            },
                            task_id: Some("task".into()),
                            bot_id: Some(bot.into()),
                        }
                    }),
                )?;

                for bot in ["alice", "bob"] {
                    t.insert_schedule(&BotSchedule {
                        previous_schedule_id: None,
                        issue_id: Some("card".into()),
                        schedule_id: bot.into(),
                        bot_id: bot.into(),
                        name: "Daily".into(),
                        prompt: "Review our board".into(),
                        next_run_at: Some(5),
                        dtstart: "20990101T000000Z".into(),
                        rrule: None,
                    })?;
                }

                Ok(())
            })
            .unwrap();

        assert!(
            remove_workspace(State(state.clone()), Path(from.clone()))
                .await
                .is_err()
        );

        let tools = &state.task_runtime;
        for task in ["pm", "review"] {
            let board = tools
                .execute_mcp_tool(task, "get_board", json!({}))
                .await
                .unwrap();
            let board: Value = serde_json::from_str(&board).unwrap();
            assert_eq!(board["workspaceId"], from);
            assert_eq!(board["schedules"].as_array().unwrap().len(), 2);
            assert!(
                tools
                    .execute_mcp_tool(task, "get_board", json!({"botId":"alice"}))
                    .await
                    .is_err()
            );
        }

        let listed = tools
            .execute_mcp_tool("pm", "list_workspaces", json!({}))
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&listed).unwrap()["workspaces"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        let task_list = tools
            .execute_mcp_tool("task", "list_workspaces", json!({}))
            .await
            .unwrap();
        assert_eq!(task_list, listed);

        let rename = json!({"workspaceId":to, "name":"Release"});
        assert!(
            tools
                .execute_mcp_tool("task", "rename_workspace", rename.clone())
                .await
                .is_err()
        );
        tools
            .execute_mcp_tool("pm", "rename_workspace", rename)
            .await
            .unwrap();
        assert_eq!(
            store.read(|t| t.workspace(&to)).unwrap().unwrap().name,
            "Release"
        );

        assert!(
            tools
                .execute_mcp_tool("task", "get_board", json!({}))
                .await
                .is_err()
        );
        let shared = tools
            .execute_mcp_tool("task", "get_board", json!({"workspaceId":from}))
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&shared).unwrap()["workspaceId"],
            from
        );

        let Json(impact) = preview(State(state.clone()), Path("alice".into()))
            .await
            .unwrap();
        assert_eq!(
            impact.schedules,
            vec![("alice".to_string(), "Daily".to_string())]
        );

        let _ = move_to_workspace(
            State(state.clone()),
            Path("alice".into()),
            Json(ChangeWorkspace {
                workspace_id: to.clone(),
                preview: impact,
            }),
        )
        .await
        .unwrap();

        let filtered = tools
            .execute_mcp_tool("task", "list_bots", json!({"query":"PM"}))
            .await
            .unwrap();
        let matching: Value = serde_json::from_str(&filtered).unwrap();
        assert_eq!(matching["bots"].as_array().unwrap().len(), 1);
        assert_eq!(matching["bots"][0]["workspaceId"], to);
        assert_eq!(matching["bots"][0]["workspaceName"], "Release");
        assert_eq!(matching["bots"][0]["botId"], "alice");

        let pm = store.get("pm").unwrap().unwrap();
        assert_eq!(pm.codex_cwd.as_deref(), old.to_str());
        assert_eq!(
            tools.working_directory(&pm).await.unwrap(),
            new.display().to_string()
        );
        assert!(uploads::check_workspace(Some(&from), Some(&new)).is_err());

        store
            .read(|t| {
                assert_eq!(t.managed_bot("alice")?.unwrap().workspace_id, to);
                for (id, assigned) in [("card", None), ("next", Some("bob"))] {
                    let issue = t.issue(id)?.unwrap();
                    assert_eq!(issue.workspace_id, from);
                    assert_eq!(issue.task_id.as_deref(), Some("task"));
                    assert_eq!(issue.bot_id.as_deref(), assigned);
                }
                assert_eq!(t.schedule("alice")?.unwrap().issue_id, None);
                assert_eq!(t.schedule("alice")?.unwrap().next_run_at, Some(5));
                assert_eq!(
                    t.schedule("bob")?.unwrap().issue_id.as_deref(),
                    Some("card")
                );
                Ok(())
            })
            .unwrap();

        assert_eq!(std::fs::read_to_string(old.join("plan")).unwrap(), "first");
        assert_eq!(std::fs::read_to_string(new.join("plan")).unwrap(), "second");
    }

    #[tokio::test]
    async fn first_prompt_moves_the_same_codex_thread_once_after_its_old_folder_disappears() {
        let root = tempfile::tempdir().unwrap();
        let from = root.path().join("gone");
        let workspace = Uuid::now_v7().to_string();
        let target = root
            .path()
            .canonicalize()
            .unwrap()
            .join(".caffold-test/workspaces")
            .join(&workspace);

        let thread = json!({
            "id": "same",
            "status": {"type": "idle"},
            "cwd": from,
            "preview": "previous",
            "createdAt": 1,
            "updatedAt": 1,
            "turns": []
        });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({"thread":thread})),
            MockCodexResponse::ok("thread/resume", json!({"thread":thread,"cwd":from})),
            MockCodexResponse::ok("thread/settings/update", json!({})),
            MockCodexResponse::ok("thread/resume", json!({"thread":thread,"cwd":target})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        assert_eq!(
            target,
            state.lifecycle.new_workspace_directory(&workspace).unwrap()
        );

        let mut row = ManagedTask::new("same", RunBy::Codex, None, None, None);
        row.codex_cwd = Some(from.display().to_string());
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&row)?;
                t.insert_workspace(&workspace, "Shared")?;
                t.register_bot("bot", "same", &workspace)
            })
            .unwrap();

        let _ = list(State(state.clone())).await.unwrap();
        let _ = files_root(State(state.clone()), Path(workspace.clone()))
            .await
            .unwrap();
        assert!(client.mock_requests().await.is_empty());

        for _ in 0..2 {
            let delivery = state.task_runtime.reserve_prompt("same").await.unwrap();
            let _agent = state
                .task_runtime
                .prepare_prompt_agent(&delivery.managed)
                .await
                .unwrap();

            assert_eq!(
                state
                    .task_store
                    .get("same")
                    .unwrap()
                    .unwrap()
                    .codex_cwd
                    .as_deref(),
                target.to_str()
            );
        }

        assert_eq!(client.mock_requests().await.len(), 4);
        assert!(!from.exists());
    }
}
