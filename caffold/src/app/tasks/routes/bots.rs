use super::{
    TaskDetailResponse, commands::new_task_agent, normal_speed, store::task_store_api_error,
};
use crate::{
    agent::{AgentError, ThreadStatus, TurnOptions},
    app::{
        error::ApiError,
        tasks::{TaskState, bots, bots::ActiveBot, lifecycle::CreateTask, presence::active_record},
    },
    task_store::TaskStoreError,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{delete, get, post},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub(super) fn routes() -> Router<TaskState> {
    Router::new()
        .route("/api/bots", get(list).post(create))
        .route("/api/bots/{id}", delete(remove))
        .route("/api/bots/{id}/reorder", post(reorder))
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
        let bot_id = Uuid::now_v7().to_string();
        let directory = state.lifecycle.new_bot_directory(&bot_id)?;
        let cwd = directory.to_string_lossy().into_owned();
        let created = async {
            let agent = new_task_agent(&state, input.provider.as_deref(), &cwd).await?;
            state
                .lifecycle
                .create_bot(
                    bot_id,
                    &agent,
                    CreateTask {
                        cwd,
                        title_source: input.title_source,
                        turn_options: TurnOptions {
                            model: input.model,
                            effort: input.effort,
                            speed: input.speed,
                            permission_mode: input.permission_mode,
                        },
                    },
                )
                .await
                .map(|id| (id, agent))
        }
        .await;
        let (id, agent) = match created {
            Ok(id) => id,
            Err(error) => {
                if let Err(e) = std::fs::remove_dir_all(&directory) {
                    eprintln!(
                        "Failed to clean up new bot folder {}: {e}",
                        directory.display()
                    );
                }
                return Err(error);
            }
        };
        let detail = state.detail.read(&agent, &id, None).await?;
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
                if !t.delete_bot(&bot_id)? || !t.delete_active_managed_task(&target)? {
                    return Err(TaskStoreError::InvalidRow("managed_bots.task_id"));
                }
                Ok(())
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
        task_store::{ManagedTask, RunBy, TaskStore},
    };
    use axum::{body::Body, http::HeaderMap};
    use serde_json::{Value, json};

    #[tokio::test]
    async fn a_bot_keeps_its_own_id_and_folder_when_the_agent_reports_another() {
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
        let input = serde_json::from_value(json!({"titleSource":"Review releases"})).unwrap();
        let created = create(State(state.clone()), Json(input)).await.unwrap().0;
        let record = created.detail.task.unwrap();
        let bot_id = record.bot_id.unwrap();
        assert_ne!(bot_id, id);
        assert_eq!(record.thread_id, id);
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
        assert_eq!(list[0].thread_id, id);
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
        assert_eq!(list(State(state)).await.unwrap().0[0].thread_id, "bot");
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
                t.insert_bot(&bot_id, "bot")
            })
            .unwrap();
        let result = remove(State(state.clone()), Path(bot_id.clone())).await;
        assert!(result.is_err());
        assert!(dir.is_dir());
        assert_eq!(
            list(State(state.clone())).await.unwrap().0[0].thread_id,
            "bot"
        );

        let _ = remove(State(state.clone()), Path(bot_id.clone()))
            .await
            .unwrap();
        assert!(!dir.exists());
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
        assert_eq!(entry["threadId"], "thread");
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
        assert_eq!(before[0].thread_id, "second");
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
        assert_eq!(after[0].thread_id, "first");
        assert_eq!(after[1].thread_id, "second");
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
