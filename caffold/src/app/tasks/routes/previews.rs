use crate::app::{
    error::ApiError,
    origin::same_origin_host,
    tasks::{
        TaskState, bots, presence,
        previews::{Catalog, DeleteScope, Deleted, Item},
    },
};
use crate::task_store::TaskStore;
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, header},
    routing::{delete, get},
};

pub(super) fn routes() -> Router<TaskState> {
    Router::new()
        .route("/api/previews", get(catalog))
        .route("/api/previews/{preview}", delete(remove_registered))
        .route("/api/bots/{id}/previews", get(bot_list))
        .route("/api/bots/{id}/previews/{preview}", delete(bot_delete))
        .route("/api/tasks/{id}/previews", get(task_list))
        .route("/api/tasks/{id}/previews/{preview}", delete(task_delete))
}

async fn catalog(
    State(state): State<TaskState>,
    headers: HeaderMap,
) -> Result<Json<Catalog>, ApiError> {
    state
        .task_runtime
        .previews
        .catalog(host(&headers))
        .await
        .map(Json)
}

// Settings also manages previews left registered by archived Tasks.
async fn remove_registered(
    State(state): State<TaskState>,
    headers: HeaderMap,
    Path(preview): Path<String>,
) -> Result<Json<Deleted>, ApiError> {
    origin(&headers)?;
    delete_item(&state, DeleteScope::Settings, preview).await
}

async fn bot_list(
    headers: HeaderMap,
    State(state): State<TaskState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<Item>>, ApiError> {
    let task = bots::task_id(&state.task_store, &id).await?;

    state
        .task_runtime
        .previews
        .list(&task, Some(host(&headers)))
        .await
        .map(Json)
}

async fn bot_delete(
    State(state): State<TaskState>,
    headers: HeaderMap,
    Path((id, preview)): Path<(String, String)>,
) -> Result<Json<Deleted>, ApiError> {
    origin(&headers)?;
    let task = bots::task_id(&state.task_store, &id).await?;
    delete_item(&state, DeleteScope::Conversation(task), preview).await
}

async fn task_list(
    headers: HeaderMap,
    State(state): State<TaskState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<Item>>, ApiError> {
    regular(&state.task_store, &id).await?;

    state
        .task_runtime
        .previews
        .list(&id, Some(host(&headers)))
        .await
        .map(Json)
}

async fn task_delete(
    State(state): State<TaskState>,
    headers: HeaderMap,
    Path((id, preview)): Path<(String, String)>,
) -> Result<Json<Deleted>, ApiError> {
    origin(&headers)?;
    regular(&state.task_store, &id).await?;
    delete_item(&state, DeleteScope::Conversation(id), preview).await
}

async fn delete_item(
    state: &TaskState,
    scope: DeleteScope,
    preview: String,
) -> Result<Json<Deleted>, ApiError> {
    let (task, deleted) = state.task_runtime.previews.delete(scope, preview).await?;
    state
        .detail
        .publish_local_change(&task, "preview-deleted")
        .await;
    Ok(Json(deleted))
}

async fn regular(store: &TaskStore, id: &str) -> Result<(), ApiError> {
    bots::require_regular(store, id).await?;
    presence::active_record(store, id).await?;
    Ok(())
}

fn host(headers: &HeaderMap) -> &str {
    headers
        .get("host")
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default()
}

fn origin(headers: &HeaderMap) -> Result<(), ApiError> {
    let value = |key: header::HeaderName| {
        headers
            .get(key)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
    };
    if !same_origin_host(value(header::ORIGIN), value(header::HOST)) {
        return Err(ApiError::Forbidden {
            code: "preview_origin",
            message: "Manage previews from Caffold.".into(),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        agent::{
            Conversation,
            codex::{CodexThread, CodexThreadClient},
        },
        app::tasks::{
            runtime::TaskRuntimeSignal,
            test_support::{task_state_with_codex_client, task_thread_list},
        },
        fs::RootedFs,
        task_store::{ManagedTask, RunBy},
    };
    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode},
    };
    use serde_json::{Value, json};
    use std::path::Path as FsPath;
    use tower::ServiceExt;

    #[tokio::test]
    async fn settings_shows_same_named_bots_and_archived_tasks_without_private_ids() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let router = routes().with_state(state.clone());
        let read = || async {
            let request = Request::get("/api/previews").body(Body::empty()).unwrap();
            let response = router.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body = to_bytes(response.into_body(), 4096).await.unwrap();
            serde_json::from_slice::<Value>(&body).unwrap()
        };
        assert_eq!(read().await, json!({"server":null,"groups":[]}));

        state
            .task_store
            .transaction(|t| {
                for id in ["private", "regular"] {
                    let mut task = ManagedTask::new(id, RunBy::Codex, None, None, None);
                    task.display_name = "Calendar".into();
                    t.insert_managed_task(&task)?;
                }
                t.insert_bot("public", "private")
            })
            .unwrap();
        for (owner, title) in [
            ("private", "Week"),
            ("regular", "Today"),
            ("private", "Month"),
        ] {
            state
                .task_runtime
                .execute_mcp_tool(owner, "create_preview", json!({"title":title}))
                .await
                .unwrap();
        }
        state.task_store.archive("regular", 2).unwrap().unwrap();

        let catalog = read().await;
        assert!(!catalog.to_string().contains("private"));
        assert!(!catalog.to_string().contains("directoryPath"));
        let groups = catalog["groups"].as_array().unwrap();
        assert_eq!(groups.len(), 2);
        let bot = groups.iter().find(|g| g["kind"] == "bot").unwrap();
        assert_eq!(bot["name"], "Calendar");
        assert_eq!(bot["id"], "public");
        assert_eq!(bot["items"].as_array().unwrap().len(), 2);
        let task = groups.iter().find(|g| g["kind"] == "task").unwrap();
        assert_eq!(task["id"], "regular");
        assert_eq!(task["name"], "Calendar");
        assert_eq!(task["items"][0]["title"], "Today");
        assert!(task["items"][0]["url"].is_null());
    }

    #[tokio::test]
    async fn settings_deletes_an_archived_preview_only_from_the_app_origin() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        state
            .task_store
            .claim(ManagedTask::new("owner", RunBy::Codex, None, None, None), 1)
            .unwrap();
        let created = state
            .task_runtime
            .execute_mcp_tool("owner", "create_preview", json!({"title":"Week"}))
            .await
            .unwrap();
        let row: Value = serde_json::from_str(&created).unwrap();
        let id = row["previewId"].as_str().unwrap();
        let directory = FsPath::new(row["directoryPath"].as_str().unwrap());
        state.task_store.archive("owner", 2).unwrap().unwrap();
        let router = routes().with_state(state.clone());
        let remove = |port| {
            let request = Request::delete(format!("/api/previews/{id}"))
                .header(header::HOST, "localhost:5178")
                .header(header::ORIGIN, format!("http://localhost:{port}"))
                .body(Body::empty())
                .unwrap();
            router.clone().oneshot(request)
        };
        assert_eq!(remove(5179).await.unwrap().status(), StatusCode::FORBIDDEN);
        assert!(directory.exists());
        let response = remove(5178).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap(),
            json!({"previewId":id,"filesRemoved":true})
        );
        assert!(!directory.exists());
        assert_eq!(state.task_runtime.previews.count("owner").await.unwrap(), 0);
        assert_eq!(remove(5178).await.unwrap().status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn preview_routes_bind_public_ids_and_reject_deletion_from_the_preview_origin() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        state
            .task_store
            .transaction(|t| {
                for task in ["inner", "regular"] {
                    t.insert_managed_task(&ManagedTask::new(task, RunBy::Codex, None, None, None))?;
                }
                t.insert_bot("public", "inner")
            })
            .unwrap();

        let router = routes().with_state(state.clone());
        for (owner, path, foreign) in [
            ("inner", "bots/public", "tasks/regular"),
            ("regular", "tasks/regular", "bots/public"),
        ] {
            let created = state
                .task_runtime
                .execute_mcp_tool(owner, "create_preview", json!({ "title": "Calendar" }))
                .await
                .unwrap();
            let row: Value = serde_json::from_str(&created).unwrap();
            let id = row["previewId"].as_str().unwrap();

            let request = Request::get(format!("/api/{path}/previews"))
                .body(Body::empty())
                .unwrap();
            let response = router.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body = to_bytes(response.into_body(), 4096).await.unwrap();
            let web: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(web[0]["previewId"], id);
            assert!(web[0].get("directoryPath").is_none());

            let thread: CodexThread =
                serde_json::from_value(task_thread_list(owner, root.path())["data"][0].clone())
                    .unwrap();
            state
                .task_sessions
                .observe_thread_metadata(Conversation::from(&thread))
                .await;
            let mut signals = state.task_runtime.subscribe();
            for (target, port, status) in [
                (path, 5179, StatusCode::FORBIDDEN),
                (foreign, 5178, StatusCode::NOT_FOUND),
                (path, 5178, StatusCode::OK),
            ] {
                let delete = Request::delete(format!("/api/{target}/previews/{id}"))
                    .header(header::HOST, "localhost:5178")
                    .header(header::ORIGIN, format!("http://localhost:{port}"))
                    .body(Body::empty())
                    .unwrap();
                assert_eq!(
                    router.clone().oneshot(delete).await.unwrap().status(),
                    status
                );
                if status == StatusCode::OK {
                    let TaskRuntimeSignal::TaskStateChanged { thread_id, .. } =
                        signals.try_recv().unwrap()
                    else {
                        panic!("a web deletion should announce Task state");
                    };
                    assert_eq!(thread_id, owner);
                    assert_eq!(state.task_runtime.previews.count(owner).await.unwrap(), 0);
                } else {
                    assert!(signals.is_empty());
                }
            }
        }
    }
}
