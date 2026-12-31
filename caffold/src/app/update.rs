//! What the browser shows about updating the Caffold app: the newest release
//! on GitHub, the latest update attempt, and whether this server can start an
//! update Task.

use std::{
    fs::File,
    future::Future,
    io::{self, Read},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    pin::Pin,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use reqwest::StatusCode;
use semver::Version;
use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;
use tokio::sync::Mutex;

#[cfg(target_os = "linux")]
use crate::update::caffold_link;
#[cfg(target_os = "macos")]
use crate::update::{HomebrewRecord, homebrew_record};
use crate::{
    fs::RootedFs,
    update::{
        Attempt, AttemptOutcome, AttemptRecords, LatestRelease, ReleaseError, UPDATES_DIRECTORY,
        fetch_latest_release, process_alive,
    },
};

/// Automatic checks reuse successful answers for as long as the menu bar does.
const RELEASE_CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const FAILURE_INTERVAL: Duration = Duration::from_secs(5 * 60);
const LIMIT_FILE: &str = "release-limit.json";

/// The server's place among Caffold's files.
pub(super) struct UpdateConfig {
    pub(super) data_dir: PathBuf,
    /// The Caffold Server app that runs this server, when one does.
    #[cfg(target_os = "macos")]
    pub(super) app_bundle: Option<PathBuf>,
    /// The install directory of the systemd service that runs this server,
    /// when the service does.
    #[cfg(target_os = "linux")]
    pub(super) install_root: Option<PathBuf>,
    pub(super) port: u16,
}

#[derive(Clone)]
pub(super) struct UpdateRoutes {
    service: UpdateService,
}

impl UpdateRoutes {
    pub(super) fn router(&self) -> Router {
        Router::new()
            .route("/api/caffold/update", get(update_status))
            .route("/api/caffold/update/check", post(check_for_update))
            .with_state(self.service.clone())
    }

    pub(super) fn new(fs: Arc<RootedFs>, config: UpdateConfig) -> Self {
        Self::with_sources(fs, config, Arc::new(SystemSources))
    }

    fn with_sources(
        fs: Arc<RootedFs>,
        config: UpdateConfig,
        sources: Arc<dyn UpdateSources>,
    ) -> Self {
        let release = ReleaseCheck::restore(&config.data_dir);
        Self {
            service: UpdateService {
                fs,
                records: Arc::new(AttemptRecords::new(config.data_dir.join(UPDATES_DIRECTORY))),
                data_dir: config.data_dir,
                #[cfg(target_os = "macos")]
                app_bundle: config.app_bundle,
                #[cfg(target_os = "linux")]
                install_root: config.install_root,
                port: config.port,
                sources,
                release: Arc::new(Mutex::new(release)),
            },
        }
    }

    /// Checks on startup unless a GitHub rate limit is still in force.
    pub(super) fn check_release_in_background(&self) {
        let service = self.service.clone();
        tokio::spawn(async move {
            let _ = service.latest_release(ReleaseRequest::Startup).await;
        });
    }

    /// The directory an update Task works in, which must exist before a
    /// Task can start there.
    pub(super) fn update_directory(&self) -> Option<PathBuf> {
        self.service
            .installation()
            .map(|_| self.service.data_dir.join(UPDATES_DIRECTORY))
    }
}

async fn update_status(State(service): State<UpdateService>) -> Json<UpdateStatusResponse> {
    let release = service.latest_release(ReleaseRequest::Status).await;
    Json(service.status(release).await)
}

/// A manual check bypasses an ordinary cached answer, including a failure.
/// GitHub's rate limit applies to manual requests too.
async fn check_for_update(State(service): State<UpdateService>) -> Json<UpdateStatusResponse> {
    let release = service.latest_release(ReleaseRequest::Manual).await;
    Json(service.status(release).await)
}

#[derive(Clone)]
struct UpdateService {
    fs: Arc<RootedFs>,
    records: Arc<AttemptRecords>,
    data_dir: PathBuf,
    #[cfg(target_os = "macos")]
    app_bundle: Option<PathBuf>,
    #[cfg(target_os = "linux")]
    install_root: Option<PathBuf>,
    port: u16,
    sources: Arc<dyn UpdateSources>,
    release: Arc<Mutex<Option<ReleaseCheck>>>,
}

#[derive(Clone, Copy)]
enum ReleaseRequest {
    Startup,
    Status,
    Manual,
}

#[derive(Clone)]
struct ReleaseCheck {
    checked_at: Instant,
    result: Result<LatestRelease, String>,
    limit: Option<ReleaseLimit>,
}

/// Persist only the cooldown, never response bodies or cached releases.
#[derive(Clone, Copy, Serialize, Deserialize)]
struct ReleaseLimit {
    status: u16,
    retry_at: DateTime<Utc>,
    backoff_seconds: u32,
}

impl UpdateService {
    async fn status(&self, check: ReleaseCheck) -> UpdateStatusResponse {
        let release = check.result;
        let version =
            Version::parse(env!("CARGO_PKG_VERSION")).expect("the package version is semver");
        let update_available = release
            .as_ref()
            .is_ok_and(|release| release.version > version);
        let (last_attempt, running_attempt) = self.attempts().await;
        let update_task = if update_available {
            self.update_task().await
        } else {
            None
        };
        let (latest_release, release_error) = match release {
            Ok(release) => (
                Some(ReleaseResponse {
                    version: release.version.to_string(),
                    url: release.url,
                }),
                None,
            ),
            Err(problem) => (None, Some(problem)),
        };
        UpdateStatusResponse {
            version: version.to_string(),
            latest_release,
            release_error,
            release_retry_at: check.limit.map(|limit| limit.retry_at),
            update_available,
            update_task,
            last_attempt,
            running_attempt,
        }
    }

    /// One request at a time. An answer completed while a manual check
    /// waited satisfies that check too.
    async fn latest_release(&self, request: ReleaseRequest) -> ReleaseCheck {
        let arrived_at = Instant::now();
        let mut cached = self.release.lock().await;
        if let Some(check) = cached.as_ref()
            && (check.checked_at > arrived_at || check.reusable(request))
        {
            return check.clone();
        }

        let trigger = match request {
            ReleaseRequest::Manual => "manual",
            _ if cached.is_some() => "expired",
            ReleaseRequest::Startup => "startup",
            ReleaseRequest::Status => "status",
        };
        let answer = self.sources.latest_release(trigger).await;
        let previous = cached.as_ref().and_then(|check| check.limit);
        let limit = match &answer {
            Err(ReleaseError::RateLimited { status, retry_at }) => {
                Some(ReleaseLimit::new(*status, *retry_at, previous))
            }
            _ => None,
        };
        let check = ReleaseCheck {
            checked_at: Instant::now(),
            result: answer.map_err(|error| error.to_string()),
            limit,
        };
        *cached = Some(check.clone());

        if let Some(limit) = limit {
            let directory = self.data_dir.clone();
            let saved = tokio::task::spawn_blocking(move || limit.save(&directory)).await;
            if !matches!(saved, Ok(Ok(()))) {
                tracing::warn!("Could not save the Caffold release check retry time");
            }
        }
        check
    }

    /// The newest finished attempt, and the attempt still running in a live
    /// process.
    async fn attempts(&self) -> (Option<AttemptResponse>, Option<AttemptResponse>) {
        let records = self.records.clone();
        let sources = self.sources.clone();
        tokio::task::spawn_blocking(move || {
            (
                records
                    .latest_finished()
                    .ok()
                    .flatten()
                    .map(AttemptResponse::from),
                records
                    .running(|pid| sources.alive(pid))
                    .ok()
                    .flatten()
                    .map(AttemptResponse::from),
            )
        })
        .await
        .unwrap_or_default()
    }

    /// What runs this server and can update it, when anything does.
    #[cfg(target_os = "macos")]
    fn installation(&self) -> Option<&Path> {
        self.app_bundle.as_deref()
    }

    #[cfg(target_os = "linux")]
    fn installation(&self) -> Option<&Path> {
        self.install_root.as_deref()
    }

    /// Where and how an update Task updates the app this server runs from.
    /// Only a server the app runs, from an app Homebrew installed, offers one.
    #[cfg(target_os = "macos")]
    async fn update_task(&self) -> Option<UpdateTaskResponse> {
        let app = self.app_bundle.as_ref()?;
        if !matches!(
            self.sources.homebrew_record().await,
            HomebrewRecord::Installed(_)
        ) {
            return None;
        }
        let cwd = self
            .fs
            .logical_path_for_absolute(&self.data_dir.join(UPDATES_DIRECTORY))
            .ok()?;
        Some(UpdateTaskResponse {
            cwd,
            command: update_command(app, &self.data_dir, self.port),
        })
    }

    /// Where and how an update Task updates the install this server runs
    /// from. Only a server its systemd service runs offers one.
    #[cfg(target_os = "linux")]
    async fn update_task(&self) -> Option<UpdateTaskResponse> {
        let install_root = self.install_root.as_ref()?;
        let caffold = caffold_link(&RootedFs::home_dir().ok()?);
        let cwd = self
            .fs
            .logical_path_for_absolute(&self.data_dir.join(UPDATES_DIRECTORY))
            .ok()?;
        Some(UpdateTaskResponse {
            cwd,
            command: update_command(&caffold, install_root, &self.data_dir, self.port),
        })
    }
}

impl ReleaseCheck {
    fn reusable(&self, request: ReleaseRequest) -> bool {
        if let Some(limit) = self.limit {
            return limit.retry_at > Utc::now();
        }
        let interval = if self.result.is_ok() {
            RELEASE_CHECK_INTERVAL
        } else {
            FAILURE_INTERVAL
        };
        !matches!(request, ReleaseRequest::Manual) && self.checked_at.elapsed() < interval
    }

    fn restore(directory: &Path) -> Option<Self> {
        let file = File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(directory.join(LIMIT_FILE))
            .ok()?;
        if !file.metadata().ok()?.is_file() {
            return None;
        }
        let limit: ReleaseLimit = serde_json::from_reader(file.take(1024)).ok()?;
        if !matches!(limit.status, 403 | 429) || limit.retry_at <= Utc::now() {
            return None;
        }
        let status = StatusCode::from_u16(limit.status).ok()?;
        Some(Self {
            checked_at: Instant::now(),
            result: Err(format!("GitHub answered HTTP {status}.")),
            limit: Some(limit),
        })
    }
}

impl ReleaseLimit {
    fn new(status: StatusCode, retry_at: Option<DateTime<Utc>>, previous: Option<Self>) -> Self {
        // A secondary limit without timing hints starts at one minute.
        // There is no polling loop. Only the next use can ask again.
        let backoff_seconds = if retry_at.is_some() {
            0
        } else {
            previous.map_or(60, |limit| {
                limit.backoff_seconds.saturating_mul(2).clamp(60, 3600)
            })
        };
        Self {
            status: status.as_u16(),
            retry_at: retry_at
                .unwrap_or_else(|| Utc::now() + Duration::from_secs(backoff_seconds.into())),
            backoff_seconds,
        }
    }

    fn save(self, directory: &Path) -> io::Result<()> {
        let file = NamedTempFile::new_in(directory)?;
        serde_json::to_writer(&file, &self)?;
        file.persist(directory.join(LIMIT_FILE))?;
        Ok(())
    }
}

/// The command an update Task runs, with every path quoted for the shell.
#[cfg(target_os = "linux")]
fn update_command(caffold: &Path, install_root: &Path, data_dir: &Path, port: u16) -> String {
    format!(
        "{} update --install-root {} --data-dir {} --port {port}",
        quote(caffold),
        quote(install_root),
        quote(data_dir),
    )
}

/// The command an update Task runs, with every path quoted for the shell.
#[cfg(target_os = "macos")]
fn update_command(app: &Path, data_dir: &Path, port: u16) -> String {
    format!(
        "{} update --app {} --data-dir {} --port {port}",
        quote(&app.join("Contents/Resources/caffold")),
        quote(app),
        quote(data_dir),
    )
}

fn quote(path: &Path) -> String {
    let mut quoted = String::from("\"");
    for character in path.to_string_lossy().chars() {
        if matches!(character, '"' | '\\' | '$' | '`') {
            quoted.push('\\');
        }
        quoted.push(character);
    }
    quoted.push('"');
    quoted
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateStatusResponse {
    /// The version this server runs.
    version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_release: Option<ReleaseResponse>,
    /// Why the newest release is unknown.
    #[serde(skip_serializing_if = "Option::is_none")]
    release_error: Option<String>,
    /// Earliest time a rate-limited check may reach GitHub again.
    #[serde(skip_serializing_if = "Option::is_none")]
    release_retry_at: Option<DateTime<Utc>>,
    update_available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    update_task: Option<UpdateTaskResponse>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_attempt: Option<AttemptResponse>,
    #[serde(skip_serializing_if = "Option::is_none")]
    running_attempt: Option<AttemptResponse>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseResponse {
    version: String,
    url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateTaskResponse {
    /// The update directory, as a Task `cwd`.
    cwd: String,
    command: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AttemptResponse {
    id: String,
    started_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    finished_at: Option<String>,
    from_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    to_version: Option<String>,
    started_from_menu_bar: bool,
    outcome: AttemptOutcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

impl From<Attempt> for AttemptResponse {
    fn from(attempt: Attempt) -> Self {
        Self {
            id: attempt.id,
            started_at: attempt.started_at,
            finished_at: attempt.finished_at,
            from_version: attempt.from_version,
            to_version: attempt.to_version,
            started_from_menu_bar: attempt.started_from_menu_bar,
            outcome: attempt.outcome,
            reason: attempt.reason,
        }
    }
}

type SourceFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// What the status reads outside this server.
trait UpdateSources: Send + Sync {
    fn latest_release(
        &self,
        trigger: &'static str,
    ) -> SourceFuture<Result<LatestRelease, ReleaseError>>;
    #[cfg(target_os = "macos")]
    fn homebrew_record(&self) -> SourceFuture<HomebrewRecord>;
    fn alive(&self, pid: u32) -> bool;
}

struct SystemSources;

impl UpdateSources for SystemSources {
    fn latest_release(
        &self,
        trigger: &'static str,
    ) -> SourceFuture<Result<LatestRelease, ReleaseError>> {
        Box::pin(fetch_latest_release(Some(trigger)))
    }

    #[cfg(target_os = "macos")]
    fn homebrew_record(&self) -> SourceFuture<HomebrewRecord> {
        Box::pin(homebrew_record())
    }

    fn alive(&self, pid: u32) -> bool {
        process_alive(pid)
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, os::unix::fs::symlink, sync::RwLock};

    use axum::{
        body::Body,
        http::{Request, request::Builder},
    };
    use tower::ServiceExt;

    use super::*;

    /// What runs the server in these tests.
    #[cfg(target_os = "macos")]
    const INSTALLATION: &str = "/Applications/Caffold Server.app";
    #[cfg(target_os = "linux")]
    const INSTALLATION: &str = "/home/me/.local/share/caffold";

    struct FakeSources {
        /// What GitHub answers now.
        release: RwLock<Result<LatestRelease, ReleaseError>>,
        #[cfg(target_os = "macos")]
        homebrew: HomebrewRecord,
        alive: bool,
        release_requests: RwLock<Vec<&'static str>>,
    }

    impl FakeSources {
        fn new(release: Result<&str, &str>) -> Self {
            Self {
                release: RwLock::new(release.map(published).map_err(|s| s.to_string().into())),
                #[cfg(target_os = "macos")]
                homebrew: HomebrewRecord::Installed(None),
                alive: true,
                release_requests: RwLock::new(Vec::new()),
            }
        }
    }

    fn published(version: &str) -> LatestRelease {
        LatestRelease {
            version: Version::parse(version).unwrap(),
            url: format!("https://github.com/caffold/caffold/releases/tag/v{version}"),
        }
    }

    impl UpdateSources for FakeSources {
        fn latest_release(
            &self,
            trigger: &'static str,
        ) -> SourceFuture<Result<LatestRelease, ReleaseError>> {
            self.release_requests.write().unwrap().push(trigger);
            let release = self.release.read().unwrap().clone();
            Box::pin(async move { release })
        }

        #[cfg(target_os = "macos")]
        fn homebrew_record(&self) -> SourceFuture<HomebrewRecord> {
            let record = self.homebrew.clone();
            Box::pin(async move { record })
        }

        fn alive(&self, _pid: u32) -> bool {
            self.alive
        }
    }

    struct Server {
        _root: tempfile::TempDir,
        data_dir: PathBuf,
        routes: UpdateRoutes,
        sources: Arc<FakeSources>,
    }

    fn server(sources: FakeSources, installation: Option<&str>) -> Server {
        let root = tempfile::tempdir().unwrap();
        let data_dir = root.path().canonicalize().unwrap().join("data");
        std::fs::create_dir_all(data_dir.join(UPDATES_DIRECTORY)).unwrap();
        let sources = Arc::new(sources);
        let routes = UpdateRoutes::with_sources(
            Arc::new(RootedFs::new(root.path().to_path_buf()).unwrap()),
            UpdateConfig {
                data_dir: data_dir.clone(),
                #[cfg(target_os = "macos")]
                app_bundle: installation.map(PathBuf::from),
                #[cfg(target_os = "linux")]
                install_root: installation.map(PathBuf::from),
                port: 5178,
            },
            sources.clone(),
        );
        Server {
            _root: root,
            data_dir,
            routes,
            sources,
        }
    }

    async fn status(server: &Server) -> serde_json::Value {
        answer(server, Request::get("/api/caffold/update")).await
    }

    async fn check(server: &Server) -> serde_json::Value {
        answer(server, Request::post("/api/caffold/update/check")).await
    }

    async fn answer(server: &Server, request: Builder) -> serde_json::Value {
        let response = server
            .routes
            .router()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    fn newer() -> String {
        let version = Version::parse(env!("CARGO_PKG_VERSION")).unwrap();
        Version::new(version.major, version.minor + 1, 0).to_string()
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn offers_an_update_task_for_the_app_homebrew_installed() {
        let newer = newer();
        let server = server(FakeSources::new(Ok(&newer)), Some(INSTALLATION));

        let status = status(&server).await;

        assert_eq!(status["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(status["latestRelease"]["version"], newer);
        assert_eq!(
            status["latestRelease"]["url"],
            format!("https://github.com/caffold/caffold/releases/tag/v{newer}")
        );
        assert_eq!(status["updateAvailable"], true);
        assert_eq!(status["updateTask"]["cwd"], "data/caffold-updates");
        assert_eq!(
            status["updateTask"]["command"],
            format!(
                "\"{INSTALLATION}/Contents/Resources/caffold\" update --app \"{INSTALLATION}\" --data-dir \"{}\" --port 5178",
                server.data_dir.display()
            )
        );
        assert!(status.get("releaseError").is_none());
        assert!(status.get("lastAttempt").is_none());
        assert!(status.get("runningAttempt").is_none());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn offers_an_update_task_for_the_install_the_service_runs() {
        let newer = newer();
        let server = server(FakeSources::new(Ok(&newer)), Some(INSTALLATION));

        let status = status(&server).await;

        assert_eq!(status["updateAvailable"], true);
        assert_eq!(status["updateTask"]["cwd"], "data/caffold-updates");
        assert_eq!(
            status["updateTask"]["command"],
            format!(
                "\"{}\" update --install-root \"{INSTALLATION}\" --data-dir \"{}\" --port 5178",
                caffold_link(&RootedFs::home_dir().unwrap()).display(),
                server.data_dir.display()
            )
        );
    }

    #[tokio::test]
    async fn offers_no_update_task_without_a_newer_release_or_an_installation() {
        let current = env!("CARGO_PKG_VERSION");
        let status_of = |server: Server| async move { status(&server).await };

        let up_to_date = status_of(server(FakeSources::new(Ok(current)), Some(INSTALLATION))).await;
        assert_eq!(up_to_date["updateAvailable"], false);
        assert!(up_to_date.get("updateTask").is_none());

        let developer = status_of(server(FakeSources::new(Ok(&newer())), None)).await;
        assert_eq!(developer["updateAvailable"], true);
        assert!(developer.get("updateTask").is_none());
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn offers_no_update_task_for_an_app_homebrew_did_not_install() {
        let status_of = |server: Server| async move { status(&server).await };

        let mut sources = FakeSources::new(Ok(&newer()));
        sources.homebrew = HomebrewRecord::NotInstalled;
        let copied = status_of(server(sources, Some(INSTALLATION))).await;
        assert_eq!(copied["updateAvailable"], true);
        assert!(copied.get("updateTask").is_none());

        let mut sources = FakeSources::new(Ok(&newer()));
        sources.homebrew = HomebrewRecord::NoHomebrew;
        assert!(
            status_of(server(sources, Some(INSTALLATION)))
                .await
                .get("updateTask")
                .is_none()
        );
    }

    #[tokio::test]
    async fn says_why_the_newest_release_is_unknown() {
        let server = server(
            FakeSources::new(Err("Caffold could not reach GitHub: timed out")),
            Some(INSTALLATION),
        );

        let status = status(&server).await;

        assert_eq!(
            status["releaseError"],
            "Caffold could not reach GitHub: timed out"
        );
        assert_eq!(status["updateAvailable"], false);
        assert!(status.get("latestRelease").is_none());
        assert!(status.get("updateTask").is_none());
    }

    #[tokio::test]
    async fn asks_github_once_until_its_answer_is_old() {
        let server = server(FakeSources::new(Ok(&newer())), Some(INSTALLATION));

        status(&server).await;
        status(&server).await;
        assert_eq!(*server.sources.release_requests.read().unwrap(), ["status"]);

        server
            .routes
            .service
            .release
            .lock()
            .await
            .as_mut()
            .unwrap()
            .checked_at = Instant::now() - RELEASE_CHECK_INTERVAL;
        status(&server).await;
        assert_eq!(
            *server.sources.release_requests.read().unwrap(),
            ["status", "expired"]
        );
    }

    #[tokio::test]
    async fn failures_expire_early_and_allow_an_immediate_manual_check() {
        let server = server(FakeSources::new(Err("offline")), None);
        let failed = status(&server).await;
        assert!(failed.get("releaseRetryAt").is_none());
        assert_eq!(status(&server).await, failed);

        server
            .routes
            .service
            .release
            .lock()
            .await
            .as_mut()
            .unwrap()
            .checked_at = Instant::now() - FAILURE_INTERVAL;
        assert_eq!(status(&server).await, failed);
        *server.sources.release.write().unwrap() = Ok(published(&newer()));
        assert_eq!(check(&server).await["updateAvailable"], true);
        assert_eq!(
            *server.sources.release_requests.read().unwrap(),
            ["status", "expired", "manual"]
        );
    }

    #[tokio::test]
    async fn only_the_first_read_after_a_limit_refreshes_the_answer() {
        let server = server(FakeSources::new(Ok(&newer())), None);
        *server.sources.release.write().unwrap() = Err(ReleaseError::RateLimited {
            status: StatusCode::TOO_MANY_REQUESTS,
            retry_at: None,
        });
        let limited = status(&server).await;
        assert_eq!(
            limited["releaseError"],
            "GitHub answered HTTP 429 Too Many Requests."
        );
        assert!(limited["releaseRetryAt"].is_string());
        assert_eq!(check(&server).await, limited);
        assert_eq!(status(&server).await, limited);

        server
            .routes
            .service
            .release
            .lock()
            .await
            .as_mut()
            .unwrap()
            .limit
            .as_mut()
            .unwrap()
            .retry_at = DateTime::UNIX_EPOCH;
        *server.sources.release.write().unwrap() = Ok(published(&newer()));
        let (first, second) = tokio::join!(status(&server), status(&server));
        assert_eq!(first, second);
        assert!(first.get("releaseRetryAt").is_none());
        assert_eq!(first["updateAvailable"], true);
        assert_eq!(
            *server.sources.release_requests.read().unwrap(),
            ["status", "expired"]
        );
    }

    #[tokio::test]
    async fn a_storage_failure_still_blocks_manual_checks_in_memory() {
        let server = server(FakeSources::new(Err("offline")), None);
        fs::create_dir(server.data_dir.join(LIMIT_FILE)).unwrap();
        assert!(ReleaseCheck::restore(&server.data_dir).is_none());
        *server.sources.release.write().unwrap() = Err(ReleaseError::RateLimited {
            status: StatusCode::FORBIDDEN,
            retry_at: Some(Utc::now() + Duration::from_secs(120)),
        });

        let limited = status(&server).await;
        assert!(limited["releaseRetryAt"].is_string());
        assert_eq!(check(&server).await, limited);
        assert_eq!(*server.sources.release_requests.read().unwrap(), ["status"]);
    }

    #[test]
    fn ignores_invalid_and_expired_cooldowns_on_startup() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(LIMIT_FILE);
        fs::write(&path, "invalid").unwrap();
        assert!(ReleaseCheck::restore(directory.path()).is_none());
        let expired = ReleaseLimit::new(StatusCode::FORBIDDEN, Some(DateTime::UNIX_EPOCH), None);
        expired.save(directory.path()).unwrap();
        assert!(ReleaseCheck::restore(directory.path()).is_none());
    }

    #[test]
    fn restoring_and_saving_a_limit_never_follows_a_link() {
        let directory = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let limit = ReleaseLimit::new(StatusCode::FORBIDDEN, None, None);
        limit.save(other.path()).unwrap();
        let target = other.path().join(LIMIT_FILE);
        symlink(&target, directory.path().join(LIMIT_FILE)).unwrap();
        assert!(ReleaseCheck::restore(directory.path()).is_none());

        let replacement = ReleaseLimit::new(StatusCode::TOO_MANY_REQUESTS, None, None);
        replacement.save(directory.path()).unwrap();
        let original = ReleaseCheck::restore(other.path()).unwrap();
        assert_eq!(original.limit.unwrap().status, 403);
        assert_eq!(
            ReleaseCheck::restore(directory.path())
                .unwrap()
                .limit
                .unwrap()
                .status,
            429
        );
    }

    #[test]
    fn repeated_limits_without_a_deadline_back_off_to_an_hour() {
        let status = StatusCode::TOO_MANY_REQUESTS;
        let mut limit = ReleaseLimit::new(status, None, None);
        for expected in [60, 120, 240, 480, 960, 1920, 3600, 3600] {
            assert_eq!(limit.backoff_seconds, expected);
            limit = ReleaseLimit::new(status, None, Some(limit));
        }
    }

    #[tokio::test]
    async fn reports_the_latest_finished_and_the_running_attempt() {
        let server = server(
            FakeSources::new(Ok(env!("CARGO_PKG_VERSION"))),
            Some(INSTALLATION),
        );
        write_attempt(
            &server.data_dir,
            "20261004T100000Z",
            AttemptOutcome::RolledBack,
            1,
        );
        write_attempt(
            &server.data_dir,
            "20261004T110000Z",
            AttemptOutcome::Running,
            2,
        );

        let status = status(&server).await;

        assert_eq!(status["lastAttempt"]["id"], "20261004T100000Z");
        assert_eq!(status["lastAttempt"]["outcome"], "rolledBack");
        assert_eq!(status["lastAttempt"]["reason"], "0.18.3 could not start");
        assert_eq!(status["lastAttempt"]["fromVersion"], "0.18.2");
        assert_eq!(status["lastAttempt"]["toVersion"], "0.18.3");
        assert_eq!(status["lastAttempt"]["startedFromMenuBar"], true);
        assert!(status["lastAttempt"].get("pid").is_none());
        assert_eq!(status["runningAttempt"]["id"], "20261004T110000Z");
        assert_eq!(status["runningAttempt"]["outcome"], "running");
    }

    #[tokio::test]
    async fn leaves_out_an_attempt_whose_process_is_gone() {
        let mut sources = FakeSources::new(Ok(env!("CARGO_PKG_VERSION")));
        sources.alive = false;
        let server = server(sources, Some(INSTALLATION));
        write_attempt(
            &server.data_dir,
            "20261004T110000Z",
            AttemptOutcome::Running,
            2,
        );

        let status = status(&server).await;

        assert!(status.get("runningAttempt").is_none());
        assert!(status.get("lastAttempt").is_none());
    }

    #[tokio::test]
    async fn a_check_asks_github_at_once_for_a_release_the_last_answer_missed() {
        let current = env!("CARGO_PKG_VERSION");
        let server = server(FakeSources::new(Ok(current)), Some(INSTALLATION));
        assert_eq!(status(&server).await["updateAvailable"], false);

        let newer = newer();
        *server.sources.release.write().unwrap() = Ok(published(&newer));
        assert_eq!(status(&server).await["updateAvailable"], false);
        assert_eq!(*server.sources.release_requests.read().unwrap(), ["status"]);

        let checked = check(&server).await;
        assert_eq!(
            *server.sources.release_requests.read().unwrap(),
            ["status", "manual"]
        );
        assert_eq!(checked["version"], current);
        assert_eq!(checked["latestRelease"]["version"], newer);
        assert_eq!(checked["updateAvailable"], true);
        assert_eq!(checked["updateTask"]["cwd"], "data/caffold-updates");

        // The check is the server's newest answer now.
        assert_eq!(status(&server).await, checked);
        assert_eq!(
            *server.sources.release_requests.read().unwrap(),
            ["status", "manual"]
        );
    }

    #[tokio::test]
    async fn a_check_takes_an_answer_that_ended_after_it_arrived() {
        let server = server(FakeSources::new(Ok(&newer())), Some(INSTALLATION));
        check(&server).await;
        assert_eq!(*server.sources.release_requests.read().unwrap(), ["manual"]);

        // As if a check this request waited for ended after it arrived.
        server
            .routes
            .service
            .release
            .lock()
            .await
            .as_mut()
            .unwrap()
            .checked_at = Instant::now() + Duration::from_secs(1);
        check(&server).await;
        assert_eq!(*server.sources.release_requests.read().unwrap(), ["manual"]);
    }

    #[test]
    fn needs_the_update_directory_only_for_an_installation() {
        assert_eq!(
            server(FakeSources::new(Ok("0.0.1")), None)
                .routes
                .update_directory(),
            None
        );

        let installed = server(FakeSources::new(Ok("0.0.1")), Some(INSTALLATION));
        assert_eq!(
            installed.routes.update_directory(),
            Some(installed.data_dir.join(UPDATES_DIRECTORY))
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn quotes_paths_for_the_shell() {
        assert_eq!(
            update_command(
                Path::new("/Applications/Caffold \"Dev\" $HOME.app"),
                Path::new("/data"),
                5178
            ),
            "\"/Applications/Caffold \\\"Dev\\\" \\$HOME.app/Contents/Resources/caffold\" update --app \"/Applications/Caffold \\\"Dev\\\" \\$HOME.app\" --data-dir \"/data\" --port 5178"
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn quotes_paths_for_the_shell() {
        assert_eq!(
            update_command(
                Path::new("/home/me/.local/bin/caffold"),
                Path::new("/home/\"Dev\" $HOME/caffold"),
                Path::new("/data"),
                5178
            ),
            "\"/home/me/.local/bin/caffold\" update --install-root \"/home/\\\"Dev\\\" \\$HOME/caffold\" --data-dir \"/data\" --port 5178"
        );
    }

    /// Writes a record where `caffold update` keeps it.
    fn write_attempt(data_dir: &Path, id: &str, outcome: AttemptOutcome, pid: u32) {
        let attempt = Attempt {
            id: id.to_string(),
            started_at: "2026-10-04T10:00:00Z".to_string(),
            finished_at: (outcome != AttemptOutcome::Running)
                .then(|| "2026-10-04T10:02:00Z".to_string()),
            from_version: "0.18.2".to_string(),
            to_version: Some("0.18.3".to_string()),
            started_from_menu_bar: true,
            pid,
            outcome,
            reason: (outcome == AttemptOutcome::RolledBack)
                .then(|| "0.18.3 could not start".to_string()),
        };
        let directory = data_dir.join(UPDATES_DIRECTORY).join("attempts").join(id);
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::write(
            directory.join("attempt.json"),
            serde_json::to_vec(&attempt).unwrap(),
        )
        .unwrap();
    }
}
