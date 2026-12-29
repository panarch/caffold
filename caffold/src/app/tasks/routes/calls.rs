use crate::app::{
    auth::VerifiedDevice,
    error::ApiError,
    origin::same_origin_host,
    tasks::{
        TaskState,
        runtime::calls::{Choice, Provider},
    },
};
use axum::{
    Extension, Json, Router,
    body::Body,
    extract::{Path, Query, State, WebSocketUpgrade},
    http::{HeaderMap, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::Value;

pub(super) fn routes() -> Router<TaskState> {
    Router::new()
        .route("/api/voice-chat/settings", get(settings).put(configure))
        .route("/api/voice-chat/voices/{provider}", get(voices))
        .route("/api/voice-chat/preview", post(preview))
        .route("/api/bots/{id}/last-voice", get(last_voice))
        .route("/api/calls", get(list).post(start))
        .route("/api/calls/day", get(day).delete(remove_day))
        .route("/api/calls/{id}", get(detail).delete(remove))
        .route("/api/calls/{id}/end", post(end))
        .route("/api/calls/{id}/socket", get(socket))
}

fn origin(headers: &HeaderMap) -> Result<(), ApiError> {
    let get = |k: header::HeaderName| headers.get(k).and_then(|v| v.to_str().ok()).unwrap_or("");
    if !same_origin_host(get(header::ORIGIN), get(header::HOST)) {
        return Err(ApiError::Forbidden {
            code: "call_origin",
            message: "Open Voice Chat from Caffold.".into(),
        });
    }
    Ok(())
}

async fn settings(State(s): State<TaskState>) -> Result<Json<Value>, ApiError> {
    s.task_runtime.calls.configuration().await.map(Json)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
enum Update {
    Visible(bool),
    Save { provider: Provider, key: String },
    Remove(Provider),
}

async fn configure(
    State(s): State<TaskState>,
    headers: HeaderMap,
    Json(update): Json<Update>,
) -> Result<Json<()>, ApiError> {
    origin(&headers)?;
    let (v, p, k) = match update {
        Update::Visible(v) => (Some(v), None, None),
        Update::Save { provider, key } => (None, Some(provider), Some(key)),
        Update::Remove(provider) => (None, Some(provider), None),
    };
    s.task_runtime.calls.configure(v, p, k).await.map(Json)
}

async fn voices(
    State(s): State<TaskState>,
    Path(provider): Path<Provider>,
) -> Result<Json<Value>, ApiError> {
    s.task_runtime.calls.voices(provider).await.map(Json)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sample {
    choice: Choice,
    language: String,
}

async fn preview(
    State(s): State<TaskState>,
    headers: HeaderMap,
    Json(request): Json<Sample>,
) -> Result<Response, ApiError> {
    origin(&headers)?;
    let audio = s
        .task_runtime
        .calls
        .preview(&request.choice, &request.language)
        .await?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Body::from_stream(audio),
    )
        .into_response())
}

async fn last_voice(
    State(s): State<TaskState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    s.task_runtime.last_voice(id).await.map(Json)
}

#[derive(Deserialize)]
struct Page {
    cursor: Option<String>,
}

async fn list(
    State(s): State<TaskState>,
    Query(page): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    s.task_runtime
        .call_page(None, page.cursor, 50)
        .await
        .map(Json)
}

#[derive(Deserialize)]
struct Day {
    from: i64,
    to: i64,
}

async fn day(
    State(s): State<TaskState>,
    Query(day): Query<Day>,
) -> Result<Json<Vec<String>>, ApiError> {
    s.task_runtime
        .finished_calls(day.from, day.to)
        .await
        .map(Json)
}

async fn remove_day(
    State(s): State<TaskState>,
    headers: HeaderMap,
    Query(day): Query<Day>,
    Json(ids): Json<Vec<String>>,
) -> Result<Json<()>, ApiError> {
    origin(&headers)?;
    s.task_runtime
        .delete_calls(ids, Some(day.from..day.to))
        .await
        .map(Json)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Dial {
    bot_id: String,
    choice: Choice,
}

async fn start(
    State(s): State<TaskState>,
    headers: HeaderMap,
    Json(dial): Json<Dial>,
) -> Result<Json<Value>, ApiError> {
    origin(&headers)?;
    s.task_runtime
        .start_call(dial.bot_id, dial.choice)
        .await
        .map(Json)
}

async fn detail(
    State(s): State<TaskState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    s.task_runtime.call_detail(id).await.map(Json)
}

async fn remove(
    State(s): State<TaskState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<()>, ApiError> {
    origin(&headers)?;
    s.task_runtime.delete_call(id).await.map(Json)
}

async fn end(
    State(s): State<TaskState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<()>, ApiError> {
    origin(&headers)?;
    s.task_runtime.finish_call(&id, None).await.map(Json)
}

async fn socket(
    Extension(device): Extension<VerifiedDevice>,
    State(s): State<TaskState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    origin(&headers)?;
    Ok(ws
        .max_message_size(65536)
        .on_upgrade(move |ws| async move { s.task_runtime.call_socket(id, ws, device).await }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        agent::codex::{CodexThreadClient, MockCodexResponse},
        app::tasks::test_support::{resumed_task, task_state_with_codex_client},
        fs::RootedFs,
        task_store::{ManagedTask, RunBy},
    };
    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode},
    };
    use serde_json::json;
    use tower::ServiceExt;

    #[tokio::test]
    async fn only_same_origin_changes_voice_settings_and_keys_never_return_in_a_read() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let router = routes().with_state(state);
        let path = "/api/voice-chat/settings";
        let local = "https://example.test";

        for (origin, body, expected) in [
            (
                "https://elsewhere.test",
                json!({"visible": false}),
                StatusCode::FORBIDDEN,
            ),
            (
                local,
                json!({"save": {"provider": "openai", "key": "local-example-only"}}),
                StatusCode::OK,
            ),
            (
                local,
                json!({"save": {"provider": "openai", "key": "new-example-only"}}),
                StatusCode::OK,
            ),
        ] {
            let req = Request::put(path)
                .header("host", "example.test")
                .header("origin", origin)
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let response = router.clone().oneshot(req).await.unwrap();
            assert_eq!(response.status(), expected);
        }

        for (uri, configured) in [
            (path, true),
            ("/api/voice-chat/voices/openai", true),
            (path, false),
        ] {
            if !configured {
                let req = Request::put(path)
                    .header("host", "example.test")
                    .header("origin", local)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"remove":"openai"}"#))
                    .unwrap();
                assert_eq!(
                    router.clone().oneshot(req).await.unwrap().status(),
                    StatusCode::OK
                );
            }

            let res = router
                .clone()
                .oneshot(Request::get(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);

            let body = to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
            let data: Value = serde_json::from_slice(&body).unwrap();
            assert!(!data.to_string().contains("example-only"));
            if uri == path {
                assert_eq!(data["visible"], true);
                assert_eq!(data["providers"][0]["configured"], configured);
            } else {
                assert!(data.as_array().unwrap().iter().any(|v| v["id"] == "marin"));
            }
        }
    }

    #[tokio::test]
    async fn canceled_dial_is_one_recent_call_with_no_last_voice_until_deleted() {
        let root = tempfile::tempdir().unwrap();
        let bot = uuid::Uuid::now_v7().to_string();
        let cwd = root.path().join(".caffold-test/workspaces").join(&bot);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("pm", &cwd)),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn": {"id": "prepare", "status": "inProgress", "items": []}}),
            ),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let mut pm = ManagedTask::new("pm", RunBy::Codex, None, None, None);
        pm.codex_cwd = Some(
            state
                .lifecycle
                .new_workspace_directory(&bot)
                .unwrap()
                .display()
                .to_string(),
        );
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&pm)?;
                t.insert_bot(&bot, "pm")
            })
            .unwrap();
        let router = routes().with_state(state);
        let send = |method: &str, uri: &str, data: Value| {
            let request = Request::builder()
                .method(method)
                .uri(uri)
                .header("host", "example.test")
                .header("origin", "https://example.test")
                .header("content-type", "application/json")
                .body(if data.is_null() {
                    Body::empty()
                } else {
                    Body::from(data.to_string())
                })
                .unwrap();
            let router = router.clone();
            async move {
                let response = router.oneshot(request).await.unwrap();
                let status = response.status();
                let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
                (status, serde_json::from_slice::<Value>(&bytes).unwrap())
            }
        };

        let update = json!({"save": {"provider": "openai", "key": "test-placeholder"}});
        assert_eq!(
            send("PUT", "/api/voice-chat/settings", update).await.0,
            StatusCode::OK
        );

        let choice = json!({"provider": "openai", "model": "gpt-live-1.2", "voice": "marin"});
        let dial = json!({"botId": bot, "choice": choice});
        let (status, receipt) = send("POST", "/api/calls", dial.clone()).await;
        assert_eq!(status, StatusCode::OK, "{receipt}");
        let id = receipt["active"]["callId"].as_str().unwrap();
        let path = format!("/api/calls/{id}");
        assert_eq!(
            send("POST", "/api/calls", dial).await.0,
            StatusCode::CONFLICT
        );
        assert_eq!(
            send("DELETE", &path, Value::Null).await.0,
            StatusCode::CONFLICT
        );
        let day = "/api/calls/day?from=0&to=9999999999999";
        assert_eq!(send("GET", day, Value::Null).await.1, json!([]));
        assert_eq!(
            send("DELETE", day, json!([id])).await.0,
            StatusCode::CONFLICT
        );
        assert_eq!(
            send("POST", &format!("{path}/end"), Value::Null).await.0,
            StatusCode::OK
        );
        let (_, page) = send("GET", "/api/calls", Value::Null).await;
        assert_eq!(page["calls"].as_array().unwrap().len(), 1);
        assert_eq!(page["calls"][0]["callId"], id);
        assert_eq!(page["calls"][0]["result"], "canceled");
        assert!(page["calls"][0].get("owner").is_none());
        let (_, detail) = send("GET", &path, Value::Null).await;
        assert_eq!(detail["lines"], json!([]));
        let (status, last) = send("GET", &format!("/api/bots/{bot}/last-voice"), Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert!(last["voice"].is_null());
        assert_eq!(send("GET", day, Value::Null).await.1, json!([id]));
        assert_eq!(send("DELETE", &path, Value::Null).await.0, StatusCode::OK);
        assert_eq!(
            send("GET", &path, Value::Null).await.0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            send("GET", "/api/calls", Value::Null).await.1["calls"],
            json!([])
        );
        assert_eq!(
            send("GET", "/api/calls?cursor=bad", Value::Null).await.0,
            StatusCode::BAD_REQUEST
        );
    }
}
