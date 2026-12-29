use crate::app::{
    auth::VerifiedDevice,
    browser_use::{BrowserUse, RequestInfo, same_origin},
    error::ApiError,
    tasks::{TaskState, presence::active_record},
};
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State, WebSocketUpgrade},
    http::{HeaderMap, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use uuid::Uuid;

pub(super) fn routes() -> Router<TaskState> {
    Router::new()
        .route("/api/tasks/{task_id}/browser/stream", get(stream))
        .route(
            "/api/tasks/{task_id}/browser/requests/{id}",
            post(submit).layer(DefaultBodyLimit::max(32 * 1024)),
        )
}

async fn host<'a>(state: &'a TaskState, task: &str) -> Result<&'a BrowserUse, ApiError> {
    active_record(&state.task_store, task).await?;
    state
        .task_runtime
        .browser
        .as_ref()
        .ok_or(ApiError::Unavailable {
            code: "browser_unavailable",
            message: "Browser tools are unavailable.".into(),
        })
}

#[derive(Deserialize)]
struct Watch {
    request: Option<Uuid>,
}

async fn stream(
    Extension(device): Extension<VerifiedDevice>,
    State(state): State<TaskState>,
    Path(task): Path<String>,
    Query(query): Query<Watch>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    same_origin(&headers)?;
    let host = host(&state, &task).await?.clone();
    Ok(ws
        .max_message_size(256)
        .on_upgrade(move |socket| async move {
            tokio::select! {
                biased;
                () = device.closed() => {},
                () = host.watch(task, query.request, socket) => {},
            }
        }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Submission {
    value: String,
}

async fn submit(
    State(state): State<TaskState>,
    Path((task, id)): Path<(String, Uuid)>,
    headers: HeaderMap,
    input: Result<Json<Submission>, axum::extract::rejection::JsonRejection>,
) -> Result<impl IntoResponse, ApiError> {
    same_origin(&headers)?;
    let host = host(&state, &task).await?;
    let request = host.request(&task, id)?;
    let Json(input) = input.map_err(|_| ApiError::BadRequest {
        code: "browser_input_invalid",
        message: "Invalid password submission.".into(),
    })?;

    // A lost HTTP response must not cancel or replay a partially applied input.
    let result: RequestInfo = tokio::spawn(async move { request.submit(input.value).await })
        .await
        .map_err(|_| ApiError::Internal("Browser input was interrupted.".into()))??;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(result)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        agent::{
            browser_tools::BrowserCall,
            codex::{CodexThreadClient, MockCodexResponse},
        },
        app::tasks::test_support::{resumed_task, task_state_with_codex_client},
        fs::RootedFs,
        task_store::{ManagedTask, RunBy},
    };
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        response::Html,
    };
    use futures_util::StreamExt;
    use serde_json::{Value, json};
    use std::{path::PathBuf, time::Duration};
    use tokio_tungstenite::{connect_async, tungstenite::client::IntoClientRequest};
    use tower::ServiceExt;

    #[tokio::test]
    async fn a_task_without_a_browser_session_reports_an_empty_view() -> anyhow::Result<()> {
        let data = tempfile::tempdir()?;
        let mut state = task_state_with_codex_client(
            RootedFs::new(data.path())?,
            CodexThreadClient::mock(vec![]),
        )
        .await;
        state
            .task_store
            .claim(ManagedTask::new("empty", RunBy::Codex, None, None, None), 1)?;
        let host = BrowserUse::new(data.path())?;
        state.task_runtime = state.task_runtime.with_browser(Some(host));
        let app = routes()
            .with_state(state)
            .layer(Extension(VerifiedDevice::fixture()));

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let server = tokio::spawn(async move { axum::serve(listener, app).await });

        let mut request =
            format!("ws://{address}/api/tasks/empty/browser/stream").into_client_request()?;
        request
            .headers_mut()
            .insert("origin", format!("http://{address}").parse()?);
        let (mut socket, _) = connect_async(request).await?;

        let message = tokio::time::timeout(Duration::from_secs(5), socket.next())
            .await?
            .expect("the server sends the stream outcome")?;
        let empty: Value = serde_json::from_str(message.to_text()?)?;
        assert_eq!(empty, json!({ "kind": "empty", "request": null }));
        server.abort();
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires public playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_password_submission_reaches_the_original_task_over_http()
    -> anyhow::Result<()> {
        let data = tempfile::tempdir()?;
        let task = Uuid::new_v4().to_string();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task(&task, data.path())),
            MockCodexResponse::ok(
                "turn/start",
                json!({
                    "turn": { "id": "continued", "status": "inProgress", "items": [] }
                }),
            ),
        ]);

        let mut state =
            task_state_with_codex_client(RootedFs::new(data.path())?, client.clone()).await;
        state
            .task_store
            .claim(ManagedTask::new(&task, RunBy::Codex, None, None, None), 1)?;
        let host = BrowserUse::new(&std::fs::canonicalize(data.path())?)?;
        state.task_runtime = state.task_runtime.clone().with_browser(Some(host.clone()));
        let app = routes().with_state(state.clone());

        let site = Router::new().route(
            "/",
            get(|| async { Html("<label>Password<input type=password id=pin></label>") }),
        );
        let listen = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let origin = format!("http://{}", listen.local_addr()?);
        let serving = tokio::spawn(async move { axum::serve(listen, site).await });

        let setup: Value =
            serde_json::from_str(&host.execute(&task, None, BrowserCall::Setup).await?.0)?;
        let session = &setup["session"];
        let start = tokio::process::Command::new("playwright-cli")
            .current_dir(session["directory"].as_str().unwrap())
            .arg(format!("-s={}", session["name"].as_str().unwrap()))
            .args(["open", &origin])
            .output()
            .await?;
        assert!(start.status.success());

        let verified = async {
            let out = state
                .task_runtime
                .execute_mcp_tool(
                    &task,
                    "request_browser_secret",
                    json!({
                        "origin": origin,
                        "target": { "kind": "password", "selectors": ["#pin"] }
                    }),
                )
                .await
                .map_err(anyhow::Error::msg)?;
            let request: Value = serde_json::from_str(&out)?;
            let id = request["requestId"].as_str().unwrap();
            let path = format!("/api/tasks/{task}/browser/requests/{id}");

            let send = |site: &str, body: Value| {
                Request::post(&path)
                    .header("origin", site)
                    .header("host", "caffold.test")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap()
            };

            let rejected = app
                .clone()
                .oneshot(send("https://elsewhere.test", json!({ "value": "unused" })))
                .await?;
            assert_eq!(rejected.status(), StatusCode::FORBIDDEN);

            let secret = Uuid::new_v4().to_string();
            let wrong = app
                .clone()
                .oneshot(send(
                    "https://caffold.test",
                    json!({ "value": 99, "extra": secret }),
                ))
                .await?;
            assert_eq!(wrong.status(), StatusCode::BAD_REQUEST);
            let error = axum::body::to_bytes(wrong.into_body(), 8192).await?;
            assert!(!String::from_utf8_lossy(&error).contains(&secret));

            let result = app
                .clone()
                .oneshot(send("https://caffold.test", json!({ "value": secret })))
                .await?;
            assert_eq!(result.status(), StatusCode::OK);
            assert_eq!(result.headers()["cache-control"], "no-store");
            let payload: Value =
                serde_json::from_slice(&axum::body::to_bytes(result.into_body(), 8192).await?)?;
            assert_eq!(payload["status"], "applied");
            assert!(!payload.to_string().contains(&secret));

            let repeat = app
                .oneshot(send(
                    "https://caffold.test",
                    json!({ "value": "different" }),
                ))
                .await?;
            assert_eq!(repeat.status(), StatusCode::OK);

            let original = host.request(&task, Uuid::parse_str(id)?)?;
            let receipt = tokio::time::timeout(Duration::from_secs(10), async {
                loop {
                    let info = json!(original.info());
                    if info["delivery"]["state"] != "pending" {
                        break info;
                    }
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            })
            .await?;
            assert_eq!(receipt["delivery"]["state"], "accepted");
            assert_eq!(receipt["delivery"]["turnId"], "continued");

            let calls = client.mock_requests().await;
            assert_eq!(
                calls
                    .iter()
                    .filter(|(method, _)| method == "turn/start")
                    .count(),
                1
            );

            let body = calls
                .iter()
                .find(|(method, _)| method == "turn/start")
                .unwrap()
                .1["input"][0]["text"]
                .as_str()
                .unwrap();
            assert!(body.contains("browser-secret-result") && body.contains(id));
            assert!(!body.contains(&secret));
            assert!(state.task_store.recent_prompts(&task)?.is_empty());
            assert!(!json!(calls).to_string().contains(&secret));

            let mut dirs = vec![PathBuf::from(session["directory"].as_str().unwrap())];
            while let Some(dir) = dirs.pop() {
                for entry in std::fs::read_dir(dir)? {
                    let entry = entry?;
                    let kind = entry.file_type()?;
                    if kind.is_dir() {
                        dirs.push(entry.path());
                    } else if kind.is_file() {
                        let bytes = std::fs::read(entry.path())?;
                        assert!(
                            !bytes
                                .windows(secret.len())
                                .any(|part| part == secret.as_bytes())
                        );
                    }
                }
            }

            anyhow::Ok(())
        }
        .await;

        host.retire(&task).await;
        serving.abort();
        verified
    }
}
