use super::{TaskDetailResponse, normal_speed, store::task_store_api_error};
use crate::{
    agent::{AgentError, ThreadStatus, TurnOptions},
    app::{
        error::ApiError,
        tasks::{TaskState, board, bots, bots::ActiveBot, presence::active_record, schedules},
    },
    task_store::TaskStoreError,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    routing::{delete, get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(super) fn routes() -> Router<TaskState> {
    Router::new()
        .route("/api/bots", get(list).post(create))
        .route("/api/bots/{id}", delete(remove))
        .route("/api/bots/{id}/reorder", post(reorder))
        .route("/api/bots/{id}/files-root", get(files_root))
        .route("/api/bots/{id}/schedule-runs", get(schedule_runs))
        .route(
            "/api/bots/{id}/schedules/{schedule_id}",
            get(schedule_detail),
        )
        .route(
            "/api/bots/{id}/issues/{issue}",
            get(issue_detail).delete(delete_issue),
        )
        .route("/api/bots/{id}/closed-issues", get(closed_issues))
}

async fn list(State(state): State<TaskState>) -> Result<Json<Vec<ActiveBot>>, ApiError> {
    bots::snapshot(&state.task_store, &state.task_sessions)
        .await
        .map(Json)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewBot {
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
struct CreatedBot {
    detail: TaskDetailResponse,
}

async fn create(
    State(state): State<TaskState>,
    Json(input): Json<NewBot>,
) -> Result<Json<CreatedBot>, ApiError> {
    tokio::spawn(async move {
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
            )
            .await?;
        let detail = state
            .detail
            .read(&created.agent, &created.task.task_id, None)
            .await?;
        Ok(Json(CreatedBot { detail }))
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
        let row = active_record(&state.task_store, &id).await?;
        let path = state.lifecycle.bot_directory(&bot_id, &row)?;
        let agent = state.task_runtime.agent_for(&row).await?;
        let driver = agent.driver();

        let busy = match driver.describe(&id).await {
            Ok(Some(c)) => {
                matches!(c.status, ThreadStatus::Active { .. }) || c.background_work.is_active()
            }
            Ok(None) | Err(AgentError::ConversationGone(_)) => false,
            Err(e) => return Err(e.into()),
        };
        if busy
            || state
                .task_sessions
                .snapshot(&id)
                .await
                .is_some_and(|s| s.active_turn_id.is_some())
        {
            return Err(ApiError::Conflict {
                code: "bot_busy",
                message: "Stop the bot before deleting it.".into(),
            });
        }

        // An open bot can still have viewers at deletion time. Release the
        // provider subscription without dropping the per-conversation lock.
        driver.stop_watching(&id).await?;
        state.task_sessions.end_observation(&id).await;
        driver.delete_conversation_contents(&id).await?;
        match tokio::fs::remove_dir_all(&path).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(internal(error)),
        }

        let store = state.task_store.clone();
        let target = id.clone();
        tokio::task::spawn_blocking(move || {
            store.transaction(|t| {
                let nodes = t.node_ids(&bot_id)?;
                t.remove_node_edges(&nodes)?;
                t.remove_issue_labels(&nodes)?;
                t.remove_bot_issues(&nodes)?;
                t.remove_bot_labels(&bot_id)?;
                t.remove_bot_label_sections(&bot_id)?;
                t.remove_bot_boxes(&nodes)?;
                t.remove_bot_lists(&nodes)?;
                t.remove_nodes(&nodes)?;
                let ids = t.schedule_ids(&bot_id)?;
                t.remove_schedule_runs(&ids)?;
                t.remove_bot_schedules(&bot_id)?;
                if !t.delete_bot(&bot_id)? || !t.delete_active_managed_task(&target)? {
                    return Err(TaskStoreError::InvalidRow("managed_bots.task_id"));
                }
                t.remove_bot_subscriptions(&bot_id)
            })
        })
        .await
        .map_err(internal)?
        .map_err(task_store_api_error)?;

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
    Path(bot_id): Path<String>,
) -> Result<Json<FilesRoot>, ApiError> {
    let id = bots::task_id(&state.task_store, &bot_id).await?;
    let row = active_record(&state.task_store, &id).await?;
    let directory = state.lifecycle.bot_directory(&bot_id, &row)?;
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
#[serde(deny_unknown_fields)]
struct CursorPage {
    cursor: Option<String>,
}

async fn schedule_runs(
    State(state): State<TaskState>,
    Path(id): Path<String>,
    Query(page): Query<CursorPage>,
) -> Result<Json<Value>, ApiError> {
    let store = state.task_store;
    tokio::task::spawn_blocking(move || schedules::history(&store, &id, page.cursor.as_deref()))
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

async fn issue_detail(
    State(state): State<TaskState>,
    Path((bot, id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let store = state.task_store;
    let view = tokio::task::spawn_blocking(move || {
        store.read(|t| board::read(t, &bot, Some(&[id]), false))
    })
    .await
    .map_err(internal)?
    .map_err(board_error)?;
    Ok(Json(
        view.project(&state.task_runtime, &state.task_sessions)
            .await,
    ))
}

async fn closed_issues(
    State(state): State<TaskState>,
    Path(bot): Path<String>,
    Query(page): Query<CursorPage>,
) -> Result<Json<Value>, ApiError> {
    tokio::task::spawn_blocking(move || {
        state
            .task_store
            .read(|t| board::closed(t, &bot, page.cursor.as_deref()))
    })
    .await
    .map_err(internal)?
    .map_err(board_error)
    .map(Json)
}

async fn delete_issue(
    State(state): State<TaskState>,
    Path((bot, id)): Path<(String, String)>,
) -> Result<Json<()>, ApiError> {
    tokio::task::spawn_blocking(move || {
        board::delete(&state.task_store, &state.task_list_events, &bot, &id)
    })
    .await
    .map_err(internal)?
    .map_err(board_error)
    .map(Json)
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
            BotBox, BotIssue, BotLabelSection, BotList, BotNodeEdge, BotSchedule, BotScheduleRun,
            IssuePlacement, ListBounds, ManagedTask, RunBy, TaskStore,
        },
    };
    use axum::{body::Body, http::HeaderMap};
    use serde_json::{Value, json};
    use uuid::Uuid;

    #[tokio::test]
    async fn a_bot_keeps_its_own_id_and_folder_when_the_agent_reports_another() {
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
            .body(Body::from(r#"{"titleSource":"Review releases"}"#))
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
        let directory = state.lifecycle.bot_directory(&bot_id, &row).unwrap();
        assert!(directory.is_dir());
        assert_ne!(directory, root.path());
        assert_eq!(
            state.task_runtime.working_directory(&row).await.unwrap(),
            directory.to_string_lossy()
        );

        let list = list(State(state.clone())).await.unwrap().0;
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].task_id, id);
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
    async fn rejected_creation_removes_only_the_directory_it_allocated() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let other = state
            .lifecycle
            .new_bot_directory(&Uuid::now_v7().to_string())
            .unwrap();

        let input = serde_json::from_value(json!({"provider":"unknown"})).unwrap();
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
        let dir = state.lifecycle.new_bot_directory(&bot_id).unwrap();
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
        assert_eq!(list(State(state)).await.unwrap().0[0].task_id, "bot");
    }

    #[tokio::test]
    async fn a_failed_provider_delete_can_be_retried_before_removing_the_bot_folder() {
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
        let dir = state.lifecycle.new_bot_directory(&bot_id).unwrap();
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

        let issue = BotIssue {
            issue_id: "issue".into(),
            bot_id: bot_id.clone(),
            title: "Plan".into(),
            description: String::new(),
            placement: IssuePlacement::Card {
                row: 0,
                column: 0,
                box_id: Some("b".into()),
            },
            task_id: Some("worker".into()),
        };
        state
            .task_store
            .transaction(|t| {
                board::insert_boxes(
                    t,
                    &[BotBox {
                        parent_box_id: None,
                        box_id: "b".into(),
                        bot_id: bot_id.clone(),
                        name: "Review".into(),
                        color: "blue".into(),
                        position: 0,
                    }],
                )?;
                t.insert_label_sections(&[BotLabelSection {
                    section_id: "scope".into(),
                    bot_id: bot_id.clone(),
                    name: "Scope".into(),
                    position: 0,
                }])?;
                board::insert_lists(
                    t,
                    &[BotList {
                        parent_box_id: None,
                        list_id: "l".into(),
                        bot_id: bot_id.clone(),
                        name: "QA".into(),
                        color: "blue".into(),
                        bounds: ListBounds::new(2, 0, 2).unwrap(),
                        join_left: true,
                        position: 0,
                    }],
                )?;
                board::insert_issues(t, &[issue])?;
                t.insert_node_edges(&[BotNodeEdge {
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
        state
            .lifecycle
            .schedules()
            .record(&bot_id, &receipt)
            .unwrap();

        let result = remove(State(state.clone()), Path(bot_id.clone())).await;
        assert!(result.is_err());
        assert!(
            state
                .task_store
                .read(|t| t.issue("issue"))
                .unwrap()
                .is_some()
        );
        let page = schedule_runs(
            State(state.clone()),
            Path(bot_id.clone()),
            Query(CursorPage { cursor: None }),
        )
        .await
        .unwrap()
        .0;
        assert!(page["runs"][0]["schedule"].get("prompt").is_none());
        assert_eq!(
            page["runs"][0]["reason"],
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
            list(State(state.clone())).await.unwrap().0[0].task_id,
            "bot"
        );

        let _ = remove(State(state.clone()), Path(bot_id.clone()))
            .await
            .unwrap();
        receipt.run_id = Uuid::now_v7().to_string();
        state
            .lifecycle
            .schedules()
            .record(&bot_id, &receipt)
            .unwrap();
        state
            .task_store
            .read(|t| {
                assert!(t.issue("issue")?.is_none());
                assert!(t.node_ids(&bot_id)?.is_empty());
                assert!(t.node_edges(&["b".into(), "l".into()])?.is_empty());
                assert!(t.bot_boxes(&bot_id)?.is_empty());
                assert!(t.bot_label_sections(&bot_id)?.is_empty());
                assert!(t.bot_lists(&bot_id)?.is_empty());
                assert!(t.schedule("s")?.is_none());
                assert!(t.schedule_runs(&["s".into()], None, 20)?.is_empty());
                Ok(())
            })
            .unwrap();
        assert!(!dir.exists());
        assert!(
            state
                .task_store
                .read(|t| t.subscribed_bots("worker"))
                .unwrap()
                .is_empty()
        );
        assert!(list(State(state.clone())).await.unwrap().0.is_empty());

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
    async fn a_missing_bot_folder_blocks_use_but_not_cleanup() {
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
        let path = state.lifecycle.new_bot_directory(&bot_id).unwrap();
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
        assert!(list(State(state)).await.unwrap().0.is_empty());
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn a_wrong_stored_cwd_cannot_redirect_one_bot_into_another() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let first_id = Uuid::now_v7().to_string();
        let first_dir = state.lifecycle.new_bot_directory(&first_id).unwrap();
        let second_id = Uuid::now_v7().to_string();
        let second_dir = state.lifecycle.new_bot_directory(&second_id).unwrap();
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

        assert!(state.task_runtime.working_directory(&first).await.is_err());
        assert!(state.task_runtime.reserve_prompt("first").await.is_err());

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
        assert!(matches!(
            upload,
            Err(ApiError::Conflict {
                code: "bot_directory_unavailable",
                ..
            })
        ));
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

        let result = remove(State(state.clone()), Path(first_id)).await;
        assert!(matches!(
            result,
            Err(ApiError::Conflict {
                code: "bot_directory_unavailable",
                ..
            })
        ));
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
        let dir = state.lifecycle.new_bot_directory(&bot_id).unwrap();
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

        let url = format!("/api/bots/{bot_id}/files-root");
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
        assert_eq!(get(url).await.unwrap().status(), StatusCode::NOT_FOUND);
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
        let directory = state.lifecycle.new_bot_directory(&id).unwrap();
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
        let entry = &json!(added)["payload"][0];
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
        assert_eq!(json!(renamed)["payload"][0]["title"], "Renamed");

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
        assert_eq!(json!(deleted)["payload"], json!([]));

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
        let directory = state.lifecycle.new_bot_directory(&bot_id).unwrap();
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
                .new_bot_directory(&first_id)
                .unwrap()
                .to_string_lossy()
                .into_owned(),
        );
        let mut second = ManagedTask::new("second", RunBy::Codex, None, None, None);
        second.codex_cwd = Some(
            state
                .lifecycle
                .new_bot_directory(&second_id)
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

        assert!(state.lifecycle.bot_directory(&first_id, &second).is_err());
        assert!(state.lifecycle.bot_directory(&second_id, &first).is_err());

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
        assert_eq!(before[0].task_id, "second");
        let _ = reorder(
            State(state.clone()),
            Path(first_id.clone()),
            Json(MoveBot {
                before_bot_id: Some(second_id),
            }),
        )
        .await
        .unwrap();
        let after = list(State(state.clone())).await.unwrap().0;
        assert_eq!(after[0].task_id, "first");
        assert_eq!(after[1].task_id, "second");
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
    async fn a_replaced_bot_folder_cannot_redirect_access_or_deletion() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let bot_id = Uuid::now_v7().to_string();
        let dir = state.lifecycle.new_bot_directory(&bot_id).unwrap();
        let row = ManagedTask::new(
            "bot",
            RunBy::Claude {
                cwd: dir.to_string_lossy().into_owned(),
                config_dir: None,
            },
            None,
            None,
            None,
        );
        assert_eq!(state.lifecycle.bot_directory(&bot_id, &row).unwrap(), dir);

        std::fs::remove_dir(&dir).unwrap();
        std::os::unix::fs::symlink(root.path(), &dir).unwrap();
        assert!(state.lifecycle.bot_directory(&bot_id, &row).is_err());
    }
}
