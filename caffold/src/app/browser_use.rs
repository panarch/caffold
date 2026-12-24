//! Host-owned browser profiles, settings and Task-scoped views of Playwright CLI tabs.

mod cdp;
mod cli;
mod secret;
mod store;
mod viewer;

pub(super) use secret::{Delivery, Outcome, Request, RequestInfo};

use axum::{
    Json, Router,
    extract::{Path as RoutePath, State},
    http::{HeaderMap, header},
    routing::{delete, get, post, put},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fmt::Display,
    io,
    path::{Path, absolute},
    sync::Arc,
};
use tokio::sync::Mutex;
use uuid::Uuid;

use self::{
    cli::{Readiness, Session},
    secret::Requests,
    store::{Profile, Store},
};
use super::{
    error::ApiError,
    origin::same_origin_host,
    tasks::{bot_path, task_path},
};
use crate::agent::browser_tools::BrowserCall;

#[derive(Clone)]
pub(super) struct BrowserUse {
    sessions: Arc<Path>,
    store: Arc<Mutex<Store>>,
    readiness: Arc<Mutex<Option<Readiness>>>,
    requests: Requests,
}

impl BrowserUse {
    pub(super) fn router(&self) -> Router {
        Router::new()
            .route("/api/browser-use", get(get_settings))
            .route("/api/browser-use/check", post(check))
            .route("/api/browser-use/rules", put(set_rules))
            .route("/api/browser-use/profiles/{id}", delete(delete_profile))
            .with_state(self.clone())
    }

    pub(super) fn new(data: &Path) -> io::Result<Self> {
        let root = absolute(data)?.join("browser-use");
        Ok(Self {
            sessions: root.join("sessions").into(),
            store: Arc::new(Mutex::new(Store { root })),
            readiness: Arc::default(),
            requests: Requests::default(),
        })
    }

    pub(super) async fn execute(
        &self,
        task: &str,
        bot_id: Option<&str>,
        call: BrowserCall,
    ) -> Result<(String, Option<Arc<Request>>), ApiError> {
        let mut notice = None;
        // The session and pending input belong to the native conversation.
        // Only the link shown to the user uses the public bot ID.
        let owner = bot_id.map(bot_path).unwrap_or_else(|| task_path(task));
        let path = format!("{owner}/browser");
        let value = match call {
            BrowserCall::Setup | BrowserCall::Prepare(_) => {
                let report = self.readiness().await;
                let store = self.store.lock().await;
                let settings = store.read()?;
                let session = self.session(task);
                session.prepare()?;

                if let BrowserCall::Prepare(id) = call {
                    let profile = settings
                        .profiles
                        .iter()
                        .find(|p| p.id == id)
                        .ok_or_else(store::missing)?;
                    let directory = store.directory(profile)?;
                    session
                        .attach_profile(&self.sessions, profile, &directory)
                        .await?;
                }

                let profiles = settings
                    .profiles
                    .iter()
                    .map(|p| profile_info(&store, p))
                    .collect::<Result<Vec<_>, _>>()?;
                json!({
                    "readiness": report,
                    "settingsPath": "/settings/browser-use",
                    "extraRules": settings.extra_rules,
                    "profiles": profiles,
                    "session": session,
                    "browserViewPath": path,
                    "instructions": "Run playwright-cli with -s=session.name from session.directory. \
                        For a temporary browser run open. For a saved login call get_browser_setup with profileId; \
                        Caffold connects this Task to its own tab in the running profile. Continue with goto and \
                        other CLI commands in that session. Work in your own tabs. Link browserViewPath to show the \
                        currently selected tab. When you no longer need the browser, close the tabs you opened and \
                        detach from a shared profile, or close a temporary browser. Keep it open while the user \
                        still needs the page or a password request is pending."
                })
            }

            BrowserCall::Save(input) => {
                let store = self.store.lock().await;
                let profile = store.save(input)?;
                profile_info(&store, &profile)?
            }

            BrowserCall::Request(spec) => {
                let session = self.session(task);
                let browser = session
                    .live()
                    .await?
                    .ok_or_else(|| bad("No open Task browser."))?;
                let target = session
                    .current(&browser)
                    .await?
                    .ok_or_else(|| bad("No open tab."))?;
                let (request, fresh) = self.requests.register(task, target, spec).await?;

                let path = format!("{path}?request={}", request.id);
                let result = json!({
                    "requestId": request.id,
                    "path": path,
                    "markdown": format!("[Enter password]({path})")
                });
                if fresh {
                    notice = Some(request);
                }
                result
            }
        };

        Ok((value.to_string(), notice))
    }

    // Task details can read the setup file without waiting for a profile operation.
    fn session(&self, task: &str) -> Session {
        Session::for_task(&self.sessions, task)
    }

    pub(super) fn prepared(&self, task: &str) -> bool {
        self.session(task).prepared()
    }

    pub(super) fn request(&self, task: &str, id: Uuid) -> Result<Arc<Request>, ApiError> {
        self.requests.get(task, id).ok_or(ApiError::NotFound {
            code: "browser_request_expired",
            message: "This input request has expired.".into(),
        })
    }

    pub(super) async fn retire(&self, task: &str) {
        self.requests.retire(task);
        let store = self.store.lock().await;
        let session = self.session(task);

        if let Ok(Some(running)) = session.running().await {
            if running.attached {
                if session.run(&["detach"]).await.is_ok()
                    && let Some(profile) = running.user_data_dir
                    && let Ok(relative) = profile.strip_prefix(store.root.join("profiles"))
                    && let Some(id) = relative.to_str()
                    && Uuid::parse_str(id).is_ok()
                {
                    let _ = Session::for_profile(&self.sessions, id)
                        .close_unused(&profile)
                        .await;
                }
            } else {
                let _ = session.run(&["close"]).await;
            }
        }
    }

    async fn readiness(&self) -> Readiness {
        let mut readiness = self.readiness.lock().await;
        if let Some(report) = readiness.as_ref() {
            return report.clone();
        }

        let report = Readiness::inspect().await;
        *readiness = Some(report.clone());
        report
    }
}

async fn get_settings(State(host): State<BrowserUse>) -> Result<Json<Value>, ApiError> {
    let readiness = host.readiness().await;
    let settings = host.store.lock().await.read()?;
    Ok(Json(json!({
        "readiness": readiness,
        "profiles": settings.profiles,
        "extraRules": settings.extra_rules
    })))
}

async fn check(
    State(host): State<BrowserUse>,
    headers: HeaderMap,
) -> Result<Json<Readiness>, ApiError> {
    same_origin(&headers)?;
    let mut state = host.readiness.lock().await;
    let report = Readiness::check().await;
    *state = Some(report.clone());
    Ok(Json(report))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Rules {
    extra_rules: String,
}

async fn set_rules(
    State(host): State<BrowserUse>,
    headers: HeaderMap,
    Json(input): Json<Rules>,
) -> Result<Json<Value>, ApiError> {
    same_origin(&headers)?;
    host.store.lock().await.rules(input.extra_rules)?;
    Ok(Json(json!({})))
}

async fn delete_profile(
    State(host): State<BrowserUse>,
    RoutePath(id): RoutePath<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    same_origin(&headers)?;
    let store = host.store.lock_owned().await;
    let settings = store.read()?;
    let profile = settings
        .profiles
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(store::missing)?;
    let directory = store.directory(profile)?;

    if !Session::for_profile(&host.sessions, &id)
        .close_unused(&directory)
        .await?
    {
        return Err(busy("A Task is still using this browser profile."));
    }

    tokio::task::spawn_blocking(move || store.delete(&id))
        .await
        .map_err(failure)??;
    Ok(Json(json!({})))
}

fn profile_info(store: &Store, profile: &Profile) -> Result<Value, ApiError> {
    Ok(json!({
        "id": profile.id,
        "name": profile.name,
        "purpose": profile.purpose,
        "directory": store.directory(profile)?
    }))
}

pub(super) fn same_origin(headers: &HeaderMap) -> Result<(), ApiError> {
    let origin = headers.get(header::ORIGIN).and_then(|h| h.to_str().ok());
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
    if let (Some(origin), Some(host)) = (origin, host)
        && same_origin_host(origin, host)
    {
        return Ok(());
    }

    Err(ApiError::Forbidden {
        code: "browser_use_origin",
        message: "Browser controls require a same-origin request.".into(),
    })
}

fn failure(error: impl Display) -> ApiError {
    ApiError::Internal(error.to_string())
}

fn bad(message: &str) -> ApiError {
    ApiError::BadRequest {
        code: "browser_use_invalid",
        message: message.into(),
    }
}

fn busy(message: &str) -> ApiError {
    ApiError::Conflict {
        code: "browser_profile_busy",
        message: message.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::agent::browser_tools::{ProfileInput, SecretInput, SecretTarget};
    use anyhow::{Context, Result};
    use axum::{
        body::Body,
        extract::{Query, WebSocketUpgrade},
        http::{Request as HttpRequest, StatusCode},
        response::Html,
    };
    use futures_util::{FutureExt, StreamExt};
    use std::{fs, net::SocketAddr, panic::AssertUnwindSafe, path::PathBuf, time::Duration};
    use tokio::{
        net::{TcpListener, TcpStream},
        time::timeout,
    };
    use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};
    use tower::ServiceExt;

    #[test]
    fn a_relative_host_data_directory_gives_tasks_absolute_cli_and_profile_paths() {
        let relative = PathBuf::from(Uuid::new_v4().to_string());
        let host = BrowserUse::new(&relative).unwrap();
        let store = host.store.try_lock().unwrap();
        let root = std::env::current_dir()
            .unwrap()
            .join(relative)
            .join("browser-use");

        let session = host.session("fixture");
        assert_eq!(session.directory, root.join("sessions").join(session.name));

        let profile = Profile {
            id: Uuid::new_v4().to_string(),
            name: "Work".into(),
            purpose: String::new(),
        };
        assert_eq!(
            store.directory(&profile).unwrap(),
            root.join("profiles").join(profile.id)
        );
    }

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_tasks_share_a_profile_and_recover_its_login_after_closing() -> Result<()> {
        with_portal(async |site| {
            let host = &site.host;
            let task = &site.task;
            let peer = &site.peer;

            let (setup, _) = host.execute(&task.id, None, BrowserCall::Setup).await?;
            let setup: Value = serde_json::from_str(&setup)?;
            assert_eq!(
                setup["browserViewPath"],
                format!("/tasks/{}/browser", task.id)
            );
            assert!(host.prepared(&task.id));
            assert!(task.session.live().await?.is_none());

            site.open(task, "").await?;
            let browser = task.session.live().await?.unwrap();
            let original = task.session.current(&browser).await?.unwrap();
            evaluate(
                &task.session,
                "() => { document.cookie = 'portal=fixture; max-age=3600; path=/' }",
            )
            .await?;

            site.open(peer, "").await?;
            assert_eq!(peer.session.live().await?.unwrap(), browser);
            assert_ne!(
                peer.session.current(&browser).await?.unwrap().page,
                original.page
            );
            assert_eq!(
                evaluate(&peer.session, "() => document.cookie").await?,
                "portal=fixture"
            );

            host.execute(
                &task.id,
                None,
                BrowserCall::Prepare(site.profile_id.clone()),
            )
            .await?;
            assert_eq!(
                task.session.current(&browser).await?.unwrap().page,
                original.page
            );

            let (other, _) = host
                .execute(
                    &task.id,
                    None,
                    BrowserCall::Save(ProfileInput {
                        name: "Other".into(),
                        purpose: String::new(),
                        profile_id: None,
                    }),
                )
                .await?;
            let other: Value = serde_json::from_str(&other)?;
            let other_id = other["id"].as_str().unwrap().to_owned();
            assert!(
                host.execute(&task.id, None, BrowserCall::Prepare(other_id))
                    .await
                    .is_err()
            );
            assert_eq!(
                task.session.current(&browser).await?.unwrap().page,
                original.page
            );

            let reopened = BrowserUse::new(&site.root)?;
            assert!(reopened.prepared(&task.id));

            host.retire(&task.id).await;
            assert!(host.prepared(&task.id));
            assert!(task.session.live().await?.is_none());
            assert!(peer.session.live().await?.is_some());
            host.retire(&peer.id).await;

            site.open(task, "").await?;
            assert_eq!(
                evaluate(&task.session, "() => document.cookie").await?,
                "portal=fixture"
            );

            let restarted = task.session.live().await?.unwrap();
            assert_ne!(restarted.generation, browser.generation);
            assert!(cdp::Page::connect(&original).await.is_err());
            Ok(())
        })
        .await
    }

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_only_explicit_setup_opens_a_tab_in_an_empty_browser() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "").await?;
            let session = &site.task.session;
            let browser = session.live().await?.unwrap();
            let selected = session.current(&browser).await?.unwrap();
            let mut inspector = cdp::Page::browser(&browser).await?;
            let tabs = inspector.pages().await?;

            assert!(site.host.prepared(&site.task.id));
            assert_eq!(inspector.pages().await?, tabs);
            assert_eq!(
                session.current(&browser).await?.unwrap().page,
                selected.page
            );

            for tab in tabs {
                inspector
                    .call("Target.closeTarget", json!({ "targetId": tab }))
                    .await?;
            }
            tokio::time::timeout(Duration::from_secs(5), async {
                while !inspector.pages().await?.is_empty() {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                anyhow::Ok(())
            })
            .await??;

            let mut viewer = site.watch(None).await?;
            for _ in 0..3 {
                assert_eq!(next_frame(&mut viewer).await?["kind"], "empty");
            }
            assert!(site.host.prepared(&site.task.id));
            assert!(inspector.pages().await?.is_empty());

            site.host
                .execute(
                    &site.task.id,
                    None,
                    BrowserCall::Prepare(site.profile_id.clone()),
                )
                .await?;
            assert_eq!(inspector.pages().await?.len(), 1);
            assert!(site.task.session.live().await?.is_some());

            site.open(&site.task, "").await?;
            while next_frame(&mut viewer).await?["kind"] != "frame" {}
            Ok(())
        })
        .await
    }

    #[tokio::test]
    async fn settings_can_remove_a_profile_registered_by_an_agent() -> Result<()> {
        let data = tempfile::tempdir()?;
        let host = BrowserUse::new(data.path())?;

        let (saved, _) = host
            .execute(
                "task",
                None,
                BrowserCall::Save(ProfileInput {
                    name: "Work".into(),
                    purpose: "Fixture".into(),
                    profile_id: None,
                }),
            )
            .await?;

        let profile: Value = serde_json::from_str(&saved)?;
        let id = profile["id"].as_str().unwrap();
        let directory = PathBuf::from(profile["directory"].as_str().unwrap());
        fs::create_dir(&directory)?;
        fs::write(directory.join("Cookies"), "fixture")?;

        let delete = HttpRequest::delete(format!("/api/browser-use/profiles/{id}"))
            .header("host", "caffold.test")
            .header("origin", "https://caffold.test")
            .body(Body::empty())?;
        let response = host.router().oneshot(delete).await?;
        assert_eq!(response.status(), StatusCode::OK);
        assert!(!directory.exists());

        let (setup, _) = host.execute("task", None, BrowserCall::Setup).await?;
        let setup: Value = serde_json::from_str(&setup)?;
        assert_eq!(setup["profiles"], json!([]));
        Ok(())
    }

    #[tokio::test]
    async fn settings_can_delete_a_profile_before_its_first_launch() -> Result<()> {
        let data = tempfile::tempdir()?;
        let host = BrowserUse::new(data.path())?;
        let profile = host.store.lock().await.save(ProfileInput {
            name: "Work".into(),
            purpose: "Orders".into(),
            profile_id: None,
        })?;
        let id = profile.id;
        host.store.lock().await.rules("Keep these rules.".into())?;

        let delete = HttpRequest::delete(format!("/api/browser-use/profiles/{id}"))
            .header("host", "caffold.test")
            .header("origin", "https://caffold.test")
            .body(Body::empty())?;
        let response = host.router().oneshot(delete).await?;
        assert_eq!(response.status(), StatusCode::OK);

        let settings = host.store.lock().await.read()?;
        assert!(settings.profiles.is_empty());
        assert_eq!(settings.extra_rules, "Keep these rules.");
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_settings_keep_a_profile_while_a_task_is_attached() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "").await?;

            let delete =
                HttpRequest::delete(format!("/api/browser-use/profiles/{}", site.profile_id))
                    .header("host", "caffold.test")
                    .header("origin", "https://caffold.test")
                    .body(Body::empty())?;
            let response = site.host.router().oneshot(delete).await?;
            assert_eq!(response.status(), StatusCode::CONFLICT);
            assert!(site.task.session.live().await?.is_some());

            let settings = site.host.store.lock().await.read()?;
            assert_eq!(settings.profiles[0].id, site.profile_id);
            Ok(())
        })
        .await
    }

    const SITE: &str = include_str!("../../../frontend/tests/e2e/fixtures/browser-portal.html");

    pub(super) struct BrowserTask {
        pub(super) id: String,
        pub(super) session: Session,
    }

    pub(super) struct Portal {
        pub(super) host: BrowserUse,
        pub(super) task: BrowserTask,
        pub(super) peer: BrowserTask,
        pub(super) root: PathBuf,
        profile_id: String,
        pub(super) origin: String,
        address: SocketAddr,
    }

    pub(super) type Watcher = WebSocketStream<MaybeTlsStream<TcpStream>>;

    pub(super) async fn with_portal(test: impl AsyncFnOnce(&Portal) -> Result<()>) -> Result<()> {
        let data = tempfile::tempdir()?;
        let root = data.path().canonicalize()?;
        let host = BrowserUse::new(&root)?;
        let first = Uuid::new_v4().to_string();
        let second = Uuid::new_v4().to_string();
        let task = BrowserTask {
            session: host.session(&first),
            id: first,
        };
        let peer = BrowserTask {
            session: host.session(&second),
            id: second,
        };

        let (profile, _) = host
            .execute(
                &task.id,
                None,
                BrowserCall::Save(ProfileInput {
                    name: "Portal".into(),
                    purpose: "Test login".into(),
                    profile_id: None,
                }),
            )
            .await?;
        let profile: Value = serde_json::from_str(&profile)?;
        let profile_id = profile["id"]
            .as_str()
            .context("Missing profile ID")?
            .to_owned();

        #[derive(Deserialize)]
        struct Watch {
            request: Option<Uuid>,
        }

        let observer = host.clone();
        let watched_task = task.id.clone();
        let server = Router::new()
            .route("/site", get(|| async { Html(SITE) }))
            .route(
                "/watch",
                get(
                    move |Query(query): Query<Watch>, ws: WebSocketUpgrade| async move {
                        ws.on_upgrade(move |socket| async move {
                            observer.watch(watched_task, query.request, socket).await
                        })
                    },
                ),
            );

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let serving = tokio::spawn(async move { axum::serve(listener, server).await });

        let portal = Portal {
            host,
            task,
            peer,
            root,
            profile_id,
            origin: format!("http://{address}"),
            address,
        };

        let result = AssertUnwindSafe(test(&portal)).catch_unwind().await;
        portal.host.retire(&portal.task.id).await;
        portal.host.retire(&portal.peer.id).await;
        serving.abort();

        match result {
            Ok(result) => result,
            Err(panic) => std::panic::resume_unwind(panic),
        }
    }

    impl Portal {
        pub(super) async fn open(&self, task: &BrowserTask, query: &str) -> Result<()> {
            self.host
                .execute(
                    &task.id,
                    None,
                    BrowserCall::Prepare(self.profile_id.clone()),
                )
                .await?;

            task.session
                .run(&["goto", &format!("{}/site{query}", self.origin)])
                .await?;
            Ok(())
        }

        pub(super) async fn watch(&self, request: Option<Uuid>) -> Result<Watcher> {
            let mut url = format!("ws://{}/watch", self.address);
            if let Some(id) = request {
                url.push_str(&format!("?request={id}"));
            }
            Ok(connect_async(url).await?.0)
        }

        pub(super) fn passwords(&self) -> SecretInput {
            SecretInput {
                origin: self.origin.clone(),
                target: SecretTarget::Password {
                    selectors: vec!["#pin".into(), "#confirm".into()],
                },
            }
        }

        pub(super) async fn request(&self, input: SecretInput) -> Result<Arc<Request>> {
            let (_, request) = self
                .host
                .execute(&self.task.id, None, BrowserCall::Request(input))
                .await?;
            request.context("Expected a new browser input request")
        }
    }

    pub(super) async fn next_frame(socket: &mut Watcher) -> Result<Value> {
        let frame = timeout(Duration::from_secs(12), socket.next())
            .await?
            .context("Stream ended")??;
        Ok(serde_json::from_str(frame.to_text()?)?)
    }

    pub(super) async fn evaluate(session: &Session, expression: &str) -> Result<Value> {
        // Wrap primitive results and map a statement's undefined to JSON null.
        let wrapped = format!("async () => ({{ value: (await ({expression})()) ?? null }})");
        let output = session.run(&["--raw", "eval", &wrapped]).await?;
        let mut response: Value = serde_json::from_slice(&output)?;
        Ok(response["value"].take())
    }
}
