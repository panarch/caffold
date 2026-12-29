use std::{
    path::PathBuf,
    sync::{Arc, Mutex as StdMutex},
};

use axum::{
    Json, Router,
    body::Body,
    http::{Request, StatusCode},
    response::{IntoResponse, Response},
    routing::{any, get, post},
};
use serde::Serialize;
use tokio::{
    net::TcpListener,
    sync::{Notify, RwLock, broadcast, mpsc},
};
use tower::ServiceExt;

use super::{HttpMcpHosts, TasksApp};
use crate::{
    app::{
        auth::BrowserAuth, decision_model::PermissionReviewer, tailscale::PreviewLinks,
        terminal::TaskTerminals,
    },
    fs::RootedFs,
    server_settings::DisplayLocaleReceiver,
    task_store::{TaskStoreError, migrate_task_store},
    watch::WatchHub,
};

/// Every Task request reaches this router until the store is ready. Only the
/// store's own status and retry answer; everything else is refused.
fn startup_router(state: StartupTaskState) -> Router {
    Router::new()
        .route(TASK_STORE_STATUS_PATH, get(startup_task_store_status))
        .route(
            "/api/task-store/migration/retry",
            post(retry_startup_migration),
        )
        .fallback(any(startup_task_blocked))
        .with_state(state)
}

/// The Task router as the gateway serves it once the store is ready, still
/// answering the store's status at the same path.
fn with_ready_task_store(router: Router) -> Router {
    router.route(TASK_STORE_STATUS_PATH, get(ready_task_store_status))
}

#[derive(Clone)]
struct TaskRouterGateway {
    router: Arc<RwLock<Router>>,
}

impl TaskRouterGateway {
    fn router(&self) -> Router {
        let gateway = self.clone();
        Router::new().fallback(any(move |request| {
            let gateway = gateway.clone();
            async move { gateway.dispatch(request).await }
        }))
    }

    async fn replace(&self, router: Router) {
        *self.router.write().await = router;
    }

    async fn dispatch(&self, request: Request<Body>) -> Response {
        let router = self.router.read().await.clone();
        match router.oneshot(request).await {
            Ok(response) => response,
            Err(error) => match error {},
        }
    }
}

const TASK_STORE_STATUS_PATH: &str = "/api/task-store/status";

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum TaskStoreReadinessState {
    Migrating,
    Failed,
    Ready,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskStoreReadiness {
    state: TaskStoreReadinessState,
    blocks_task_operations: bool,
    diagnostic_message: String,
}

impl TaskStoreReadiness {
    fn ready() -> Self {
        Self {
            state: TaskStoreReadinessState::Ready,
            blocks_task_operations: false,
            diagnostic_message: String::new(),
        }
    }
}

#[derive(Clone)]
struct StartupTaskState {
    status: Arc<RwLock<StartupTaskStatus>>,
    retry: Arc<Notify>,
}

#[derive(Clone)]
struct StartupTaskStatus {
    task_store: TaskStoreReadiness,
    error_code: &'static str,
}

pub(in crate::app) struct PersistentTasksGateway {
    router: Router,
    app: Arc<StdMutex<Option<TasksApp>>>,
    gateway: TaskRouterGateway,
    status: Arc<RwLock<StartupTaskStatus>>,
    retry: Arc<Notify>,
    fs: Arc<RootedFs>,
    default_cwd_path: String,
    shutdown: broadcast::Sender<()>,
    database_path: PathBuf,
    worktree_root: PathBuf,
    mcp: HttpMcpHosts,
    watch_hub: WatchHub,
    locale: DisplayLocaleReceiver,
    permission_reviewer: PermissionReviewer,
    terminals: TaskTerminals,
}

impl PersistentTasksGateway {
    pub(in crate::app) fn router(&self) -> Router {
        self.router.clone()
    }

    #[allow(clippy::too_many_arguments)]
    pub(in crate::app) fn new(
        fs: Arc<RootedFs>,
        default_cwd_path: String,
        shutdown: broadcast::Sender<()>,
        database_path: PathBuf,
        worktree_root: PathBuf,
        mcp: HttpMcpHosts,
        watch_hub: WatchHub,
        locale: DisplayLocaleReceiver,
        permission_reviewer: PermissionReviewer,
        terminals: TaskTerminals,
    ) -> Self {
        let status = Arc::new(RwLock::new(StartupTaskStatus {
            task_store: TaskStoreReadiness {
                state: TaskStoreReadinessState::Migrating,
                blocks_task_operations: true,
                diagnostic_message: "Caffold is preparing the Task store.".to_string(),
            },
            error_code: "task_store_migration_pending",
        }));
        let retry = Arc::new(Notify::new());
        let gateway = TaskRouterGateway {
            router: Arc::new(RwLock::new(startup_router(StartupTaskState {
                status: status.clone(),
                retry: retry.clone(),
            }))),
        };
        let router = gateway.router();
        let app = Arc::new(StdMutex::new(None));
        Self {
            router,
            app,
            gateway,
            status,
            retry,
            fs,
            default_cwd_path,
            shutdown,
            database_path,
            worktree_root,
            mcp,
            watch_hub,
            locale,
            permission_reviewer,
            terminals,
        }
    }

    pub(in crate::app) async fn run_startup(
        &self,
        listener: Option<TcpListener>,
        links: PreviewLinks,
        installed: bool,
        auth: BrowserAuth,
        registrations: mpsc::Receiver<()>,
    ) {
        let mut shutdown_receiver = self.shutdown.subscribe();
        loop {
            let result = migrate_existing_task_store(self.database_path.clone()).await;
            match result {
                Ok(()) => match TasksApp::persistent(
                    self.fs.clone(),
                    self.default_cwd_path.clone(),
                    self.shutdown.clone(),
                    self.database_path.clone(),
                    self.worktree_root.clone(),
                    self.mcp.clone(),
                    self.watch_hub.clone(),
                    self.locale.clone(),
                    self.permission_reviewer.clone(),
                    self.terminals.clone(),
                )
                .await
                {
                    Ok(tasks) => {
                        tasks.notify_registrations(registrations);
                        tasks.runtime.previews.start(
                            auth,
                            listener,
                            links.clone(),
                            self.shutdown.subscribe(),
                        );
                        if installed {
                            tokio::spawn(async move {
                                links.reconcile().await;
                            });
                        }
                        self.gateway
                            .replace(with_ready_task_store(tasks.router()))
                            .await;
                        *self
                            .app
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(tasks);
                        return;
                    }
                    Err(error) => {
                        set_storage_failure(self.status.clone(), error.to_string()).await;
                    }
                },
                Err(error) => {
                    set_storage_failure(self.status.clone(), error.to_string()).await;
                }
            }

            tokio::select! {
                _ = self.retry.notified() => {
                    let mut status = self.status.write().await;
                    status.task_store = TaskStoreReadiness {
                        state: TaskStoreReadinessState::Migrating,
                        blocks_task_operations: true,
                        diagnostic_message: "Caffold is retrying the Task-store migration.".to_string(),
                    };
                    status.error_code = "task_store_migration_pending";
                }
                _ = shutdown_receiver.recv() => return,
            }
        }
    }

    pub(in crate::app) async fn shutdown(self) {
        let app = self
            .app
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(app) = app {
            app.shutdown().await;
        }
    }
}

async fn startup_task_store_status(
    axum::extract::State(state): axum::extract::State<StartupTaskState>,
) -> Json<TaskStoreReadiness> {
    Json(state.status.read().await.task_store.clone())
}

async fn retry_startup_migration(
    axum::extract::State(state): axum::extract::State<StartupTaskState>,
) -> (StatusCode, Json<serde_json::Value>) {
    {
        let mut status = state.status.write().await;
        status.task_store = TaskStoreReadiness {
            state: TaskStoreReadinessState::Migrating,
            blocks_task_operations: true,
            diagnostic_message: "Caffold is retrying the Task-store migration.".to_string(),
        };
        status.error_code = "task_store_migration_pending";
    }
    state.retry.notify_one();
    (
        StatusCode::ACCEPTED,
        Json(serde_json::json!({ "accepted": true })),
    )
}

async fn startup_task_blocked(
    axum::extract::State(state): axum::extract::State<StartupTaskState>,
) -> Response {
    let status = state.status.read().await;
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(serde_json::json!({
            "error": {
                "code": status.error_code,
                "message": status.task_store.diagnostic_message,
            }
        })),
    )
        .into_response()
}

async fn ready_task_store_status() -> Json<TaskStoreReadiness> {
    Json(TaskStoreReadiness::ready())
}

#[derive(Debug, thiserror::Error)]
enum StartupMigrationError {
    #[error(transparent)]
    Store(#[from] TaskStoreError),
    #[error("Task-store migration worker failed: {0}")]
    Worker(#[from] tokio::task::JoinError),
}

async fn migrate_existing_task_store(path: PathBuf) -> Result<(), StartupMigrationError> {
    // A missing database is a fresh install, not a migration. TasksApp owns
    // creation of the current schema after this returns.
    if !path.exists() {
        return Ok(());
    }
    tokio::task::spawn_blocking(move || migrate_task_store(&path)).await??;
    Ok(())
}

async fn set_storage_failure(status: Arc<RwLock<StartupTaskStatus>>, message: String) {
    let mut status = status.write().await;
    status.task_store = TaskStoreReadiness {
        state: TaskStoreReadinessState::Failed,
        blocks_task_operations: true,
        diagnostic_message: format!("Task-store migration failed: {message}"),
    };
    status.error_code = "task_store_migration_failed";
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::task_store::TaskStore;

    fn startup_test_state(state: TaskStoreReadinessState) -> StartupTaskState {
        StartupTaskState {
            status: Arc::new(tokio::sync::RwLock::new(StartupTaskStatus {
                task_store: TaskStoreReadiness {
                    state,
                    blocks_task_operations: true,
                    diagnostic_message: "startup test state".to_string(),
                },
                error_code: "startup_test",
            })),
            retry: Arc::new(tokio::sync::Notify::new()),
        }
    }

    async fn get_json(router: &Router, uri: &str) -> (StatusCode, serde_json::Value) {
        let response = router
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, serde_json::from_slice(&body).unwrap())
    }

    #[tokio::test]
    async fn startup_status_get_is_observational_and_does_not_retry_migration() {
        let state = startup_test_state(TaskStoreReadinessState::Failed);

        let response = startup_task_store_status(axum::extract::State(state.clone())).await;

        assert!(matches!(response.0.state, TaskStoreReadinessState::Failed));
        assert!(
            tokio::time::timeout(Duration::from_millis(10), state.retry.notified())
                .await
                .is_err(),
            "status GET must not schedule a migration retry"
        );
    }

    #[tokio::test]
    async fn explicit_startup_retry_immediately_reports_migrating_and_notifies_the_owner() {
        let state = startup_test_state(TaskStoreReadinessState::Failed);

        let (status, _) = retry_startup_migration(axum::extract::State(state.clone())).await;

        assert_eq!(status, StatusCode::ACCEPTED);
        assert!(matches!(
            state.status.read().await.task_store.state,
            TaskStoreReadinessState::Migrating
        ));
        tokio::time::timeout(Duration::from_millis(10), state.retry.notified())
            .await
            .expect("explicit retry notifies the startup coordinator");
    }

    #[tokio::test]
    async fn while_preparing_only_the_store_answers_and_codex_status_is_refused_like_any_task_request()
     {
        let router = startup_router(startup_test_state(TaskStoreReadinessState::Migrating));

        let (status, store) = get_json(&router, TASK_STORE_STATUS_PATH).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            store,
            serde_json::json!({
                "state": "migrating",
                "blocksTaskOperations": true,
                "diagnosticMessage": "startup test state",
            })
        );

        let refused = serde_json::json!({
            "error": { "code": "startup_test", "message": "startup test state" }
        });
        for uri in ["/api/codex/status", "/api/claude/status", "/api/tasks"] {
            assert_eq!(
                get_json(&router, uri).await,
                (StatusCode::SERVICE_UNAVAILABLE, refused.clone()),
                "{uri}"
            );
        }
    }

    #[tokio::test]
    async fn the_activated_task_router_reports_a_ready_store_and_keeps_its_own_routes() {
        let router = with_ready_task_store(
            Router::new().route("/api/tasks", get(|| async { Json(serde_json::json!([])) })),
        );

        assert_eq!(
            get_json(&router, TASK_STORE_STATUS_PATH).await,
            (
                StatusCode::OK,
                serde_json::json!({
                    "state": "ready",
                    "blocksTaskOperations": false,
                    "diagnosticMessage": "",
                })
            )
        );
        assert_eq!(
            get_json(&router, "/api/tasks").await,
            (StatusCode::OK, serde_json::json!([]))
        );
    }

    #[tokio::test]
    async fn task_router_gateway_can_activate_the_current_task_router_without_restart() {
        use axum::{body::Body, http::Request, routing::get};
        use tower::ServiceExt;

        let state = startup_test_state(TaskStoreReadinessState::Migrating);
        let startup = Router::new()
            .fallback(any(startup_task_blocked))
            .with_state(state);
        let gateway = TaskRouterGateway {
            router: Arc::new(tokio::sync::RwLock::new(startup)),
        };
        let shell = gateway.router();

        let blocked = shell
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/tasks")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(blocked.status(), StatusCode::SERVICE_UNAVAILABLE);

        gateway
            .replace(Router::new().route("/api/tasks", get(|| async { StatusCode::OK })))
            .await;
        let ready = shell
            .oneshot(
                Request::builder()
                    .uri("/api/tasks")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ready.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn a_missing_database_is_left_for_fresh_schema_initialization() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("caffold.redb");

        migrate_existing_task_store(path.clone()).await.unwrap();

        assert!(!path.exists());
        let store = TaskStore::redb(&path).unwrap();
        assert!(path.is_file());
        assert_eq!(
            store
                .read(|tables| Ok((tables.managed_sections()?, tables.active_managed_tasks()?)))
                .unwrap(),
            (Vec::new(), Vec::new())
        );
    }

    #[tokio::test]
    async fn a_current_store_passes_through_without_being_replaced() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("caffold.redb");
        drop(TaskStore::redb(&path).unwrap());
        let before = std::fs::read(&path).unwrap();

        migrate_existing_task_store(path.clone()).await.unwrap();

        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert!(TaskStore::redb(&path).is_ok());
    }

    #[tokio::test]
    async fn a_store_older_than_v5_fails_as_storage_and_stays_unchanged() {
        use gluesql::{
            core::query_builder::{Execute, table},
            prelude::{Glue, RedbStorage},
        };

        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("caffold.redb");
        {
            let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
            table("managed_threads")
                .create_table()
                .add_column("thread_id TEXT PRIMARY KEY")
                .execute(&mut glue)
                .unwrap();
        }
        let before = std::fs::read(&path).unwrap();

        assert!(matches!(
            migrate_existing_task_store(path.clone()).await,
            Err(StartupMigrationError::Store(
                TaskStoreError::UnsupportedOlderSchemaVersion { found: 0, .. }
            ))
        ));
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
}
