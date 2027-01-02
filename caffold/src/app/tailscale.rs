mod cli;
mod status;

use std::{
    net::IpAddr,
    path::{Path, PathBuf},
    str::FromStr,
    sync::Arc,
};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Query, State},
    http::{
        HeaderMap, HeaderValue,
        header::{CACHE_CONTROL, CONTENT_TYPE, HOST, X_CONTENT_TYPE_OPTIONS},
        uri::Authority,
    },
    response::IntoResponse,
    routing::{get, put},
};
use qrcode::{EcLevel, QrCode, render::svg};
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, RwLock};
use tracing::warn;
use url::Url;

use super::error::ApiError;
use crate::server_settings::PreviewProxyPortReceiver;
use cli::{
    ProcessTailscaleRunner, TailscaleExecutable, TailscaleExecutables, TailscaleRunner,
    summarize_output,
};
use status::{
    PreviewState, TailscaleNodeResponse, TailscaleReason, TailscaleState, TailscaleStatus,
    canonical_tailnet_url_value, classify_serve_status, command_failed_status, describe_node,
};

pub(super) fn router(port: u16) -> Router {
    router_with_service(TailscaleService::new(
        format!("http://127.0.0.1:{port}"),
        Arc::new(ProcessTailscaleRunner),
    ))
}

// The installer runs as the service owner and can operate Tailscale directly.
// It never receives a registered session or writes to the browser API.
#[cfg(target_os = "linux")]
pub(crate) async fn configure_installed_serve() -> anyhow::Result<()> {
    let response = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(5))
        .build()?
        .get("http://127.0.0.1:5178/api/health")
        .send()
        .await?
        .error_for_status()?;

    #[derive(Deserialize)]
    struct Health {
        #[serde(rename = "previewAvailable")]
        preview_available: bool,
    }

    let health: Health = serde_json::from_slice(&response.bytes().await?)?;
    let (_, links) = with_previews(
        5178,
        5179,
        health.preview_available,
        tokio::sync::watch::channel(None).1,
    );

    let status = links
        .service
        .set_serve(true)
        .await
        .map_err(|_| anyhow::anyhow!("Serve is busy"))?;

    println!(
        "{}",
        serde_json::to_string(&TailscaleStatusResponse::new(status, true))?
    );
    Ok(())
}

pub(super) fn with_previews(
    port: u16,
    preview_port: u16,
    available: bool,
    proxy_port: PreviewProxyPortReceiver,
) -> (Router, PreviewLinks) {
    let mut service = TailscaleService::new(
        format!("http://127.0.0.1:{port}"),
        Arc::new(ProcessTailscaleRunner),
    );
    service.preview = Some(PreviewTarget {
        port: preview_port,
        listening: available,
    });
    (
        router_with_service(service.clone()),
        PreviewLinks {
            service,
            proxy_port,
        },
    )
}

#[derive(Clone)]
pub(super) struct PreviewLinks {
    service: TailscaleService,
    proxy_port: PreviewProxyPortReceiver,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PreviewServer {
    local_url: String,
    remote: PreviewRemote,
    #[serde(skip)]
    proxy_port: Option<u16>,
}

#[derive(Serialize)]
#[serde(tag = "state", content = "url", rename_all = "camelCase")]
enum PreviewRemote {
    Off,
    Ready(String),
    Unavailable,
}

impl PreviewServer {
    pub(super) fn for_browser(&self, host: &str) -> Option<String> {
        let host = host.parse::<Authority>().ok()?;

        match host.host() {
            "127.0.0.1" => Some(self.local_url.clone()),
            "localhost" => Some(self.local_url.replace("127.0.0.1", "localhost")),
            // The saved port belongs to the person's own proxy, so these
            // addresses never use it, even without a confirmed mapping.
            name if is_loopback_host(name) || name.ends_with(".ts.net") => {
                let PreviewRemote::Ready(url) = &self.remote else {
                    return None;
                };
                (Url::parse(url).ok()?.host_str()? == name).then(|| url.clone())
            }
            // A browser registers at any other address only over HTTPS.
            name => self.proxy_port.map(|port| format!("https://{name}:{port}")),
        }
    }
}

impl PreviewLinks {
    pub(super) async fn for_browser(&self, host: &str) -> Option<String> {
        self.server().await?.for_browser(host)
    }

    pub(super) async fn server(&self) -> Option<PreviewServer> {
        let PreviewTarget {
            port,
            listening: true,
        } = self.service.preview?
        else {
            return None;
        };
        let _operation = self.service.operation.lock().await;
        let status = self.service.inspect().await.status;
        let remote = match (
            status.state,
            status.preview,
            status.tailnet_url,
            status.preview_https_port,
        ) {
            (TailscaleState::Ready, Some(PreviewState::Ready), Some(url), Some(https_port)) => {
                PreviewRemote::Ready(format!("{}:{https_port}", url.trim_end_matches('/')))
            }
            (TailscaleState::ServeOff, preview, _, _) if preview != Some(PreviewState::Ready) => {
                PreviewRemote::Off
            }
            (TailscaleState::NotInstalled | TailscaleState::Disconnected, _, _, _) => {
                PreviewRemote::Off
            }
            _ => PreviewRemote::Unavailable,
        };
        Some(PreviewServer {
            local_url: format!("http://127.0.0.1:{port}"),
            remote,
            proxy_port: *self.proxy_port.borrow(),
        })
    }

    // Upgrade only an already owned 443 mapping. A status GET never mutates Serve.
    pub(super) async fn reconcile(&self) {
        let _operation = self.service.operation.lock().await;
        let observed = self.service.inspect().await;
        if observed.status.state == TailscaleState::Ready {
            let latest = self.service.configure_preview(true, observed).await;
            self.service.publish(latest.status, latest.failure).await;
        }
    }
}

fn router_with_service(service: TailscaleService) -> Router {
    Router::new()
        .route("/api/tailscale/status", get(tailscale_status))
        .route(
            "/api/tailscale/serve",
            put(update_tailscale_serve).layer(DefaultBodyLimit::max(1_024)),
        )
        .route("/api/tailscale/qr.svg", get(tailscale_qr))
        .with_state(service)
}

const STATUS_COMMAND: &[&str] = &["status", "--json"];
const SERVE_STATUS_COMMAND: &[&str] = &["serve", "status", "--json"];

async fn tailscale_status(
    State(service): State<TailscaleService>,
    headers: HeaderMap,
) -> Json<TailscaleStatusResponse> {
    Json(TailscaleStatusResponse::new(
        service.refresh().await,
        is_local_request(&headers),
    ))
}

async fn update_tailscale_serve(
    State(service): State<TailscaleService>,
    headers: HeaderMap,
    Json(request): Json<UpdateTailscaleServeRequest>,
) -> Result<Json<TailscaleStatusResponse>, ApiError> {
    require_local_request(&headers)?;
    let status = service.set_serve(request.enabled).await.map_err(
        |TailscaleControlError::OperationInProgress| ApiError::Conflict {
            code: "tailscale_operation_in_progress",
            message: "A Tailscale Serve operation is already in progress.".to_string(),
        },
    )?;
    Ok(Json(TailscaleStatusResponse::new(status, true)))
}

async fn tailscale_qr(
    Query(request): Query<TailscaleQrRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let url = canonical_tailnet_url_value(&request.url).ok_or_else(|| ApiError::BadRequest {
        code: "invalid_tailnet_qr_url",
        message: "The QR code URL must be a canonical private Tailnet address.".to_string(),
    })?;
    let code = QrCode::with_error_correction_level(url.as_bytes(), EcLevel::M).map_err(|_| {
        ApiError::BadRequest {
            code: "invalid_tailnet_qr_url",
            message: "The private Tailnet address could not be encoded as a QR code.".to_string(),
        }
    })?;
    let body = code
        .render::<svg::Color>()
        .min_dimensions(256, 256)
        .dark_color(svg::Color("#000000"))
        .light_color(svg::Color("#ffffff"))
        .build();

    let mut headers = HeaderMap::new();
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("image/svg+xml; charset=utf-8"),
    );
    headers.insert(
        CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    Ok((headers, body))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TailscaleStatusResponse {
    #[serde(flatten)]
    status: TailscaleStatus,
    can_manage: bool,
}

impl TailscaleStatusResponse {
    fn new(status: TailscaleStatus, can_manage: bool) -> Self {
        Self { status, can_manage }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateTailscaleServeRequest {
    enabled: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct TailscaleQrRequest {
    url: String,
}

#[derive(Clone, Copy)]
struct PreviewTarget {
    port: u16,
    listening: bool,
}

#[derive(Clone)]
struct TailscaleService {
    preview: Option<PreviewTarget>,
    target: Arc<str>,
    runner: Arc<dyn TailscaleRunner>,
    operation: Arc<Mutex<()>>,
    status: Arc<RwLock<TailscaleStatus>>,
    failure_log: Arc<Mutex<FailureLog>>,
}

impl TailscaleService {
    fn new(target: String, runner: Arc<dyn TailscaleRunner>) -> Self {
        Self {
            target: target.into(),
            preview: None,
            runner,
            operation: Arc::new(Mutex::new(())),
            status: Arc::new(RwLock::new(TailscaleStatus::new(
                TailscaleState::Unavailable,
                TailscaleReason::StatusNotChecked,
                "Tailscale status has not been checked yet.",
            ))),
            failure_log: Arc::new(Mutex::new(FailureLog::default())),
        }
    }

    async fn refresh(&self) -> TailscaleStatus {
        let Ok(_operation) = self.operation.try_lock() else {
            return self.snapshot().await;
        };
        let inspection = self.inspect().await;
        self.publish(inspection.status, inspection.failure).await
    }

    async fn set_serve(&self, enabled: bool) -> Result<TailscaleStatus, TailscaleControlError> {
        let Ok(_operation) = self.operation.try_lock() else {
            return Err(TailscaleControlError::OperationInProgress);
        };

        let main = self.set_main(enabled).await;
        let latest =
            if !enabled && self.preview.is_some() && main.status.state == TailscaleState::Failed {
                self.finish_failed_disable(main).await
            } else {
                self.configure_preview(enabled, main).await
            };
        Ok(self.publish(latest.status, latest.failure).await)
    }

    // Even if removing 443 failed, remove our preview mapping. Report the failure
    // alongside the main URL if the CLI confirms it still works.
    async fn finish_failed_disable(&self, main: Inspection) -> Inspection {
        let observed = self.inspect().await;
        let mut latest = self.configure_preview(false, observed).await;
        if latest.status.state == TailscaleState::Ready {
            latest.status.reason_code = main.status.reason_code;
            latest.status.diagnostic_message = main.status.diagnostic_message;
            latest.failure = main.failure;
        }
        latest
    }

    async fn set_main(&self, enabled: bool) -> Inspection {
        let current = self.inspect().await;
        let should_run = if enabled {
            current.status.state == TailscaleState::ServeOff
        } else {
            current.status.state == TailscaleState::Ready
        };
        let Some((cli, node_description)) = current.cli.as_ref().filter(|_| should_run) else {
            return current;
        };

        let transition = if enabled {
            TailscaleStatus::new(
                TailscaleState::Configuring,
                TailscaleReason::ConfiguringServe,
                "Configuring Caffold's Tailscale Serve mapping.",
            )
        } else {
            TailscaleStatus::new(
                TailscaleState::Disabling,
                TailscaleReason::DisablingServe,
                "Disabling Caffold's Tailscale Serve mapping.",
            )
        };
        self.publish(transition, None).await;

        let arguments: &[&str] = if enabled {
            &["serve", "--bg", "--yes", "--https=443", &self.target]
        } else {
            &["serve", "--yes", "--https=443", "off"]
        };
        if let Err(error) = self.runner.run(cli, arguments).await {
            let failed = TailscaleStatus::new(
                TailscaleState::Failed,
                if enabled {
                    TailscaleReason::ServeEnableFailed
                } else {
                    TailscaleReason::ServeDisableFailed
                },
                if enabled {
                    "Caffold's Tailscale Serve mapping could not be enabled."
                } else {
                    "Caffold's Tailscale Serve mapping could not be disabled."
                },
            );
            let failure = Failure {
                event: if enabled {
                    "tailscale serve could not be enabled"
                } else {
                    "tailscale serve could not be disabled"
                },
                detail: format!(
                    "{} {error}; {node_description}",
                    command_line(cli, arguments)
                ),
            };
            return Inspection {
                status: failed,
                failure: Some(failure),
                cli: None,
            };
        }

        let inspected = self.inspect().await;
        let converged = if enabled {
            inspected.status.state == TailscaleState::Ready
        } else {
            inspected.status.state == TailscaleState::ServeOff
        };
        if converged
            || matches!(
                inspected.status.state,
                TailscaleState::Failed | TailscaleState::Unavailable
            )
        {
            return inspected;
        }

        let incomplete = TailscaleStatus::new(
            TailscaleState::Failed,
            if enabled {
                TailscaleReason::ServeEnableIncomplete
            } else {
                TailscaleReason::ServeDisableIncomplete
            },
            if enabled {
                "Tailscale completed the command, but Caffold's Serve mapping is not ready."
            } else {
                "Tailscale completed the command, but Caffold's Serve mapping is still enabled."
            },
        );
        let failure = Failure {
            event: "tailscale serve did not reach the requested state",
            detail: format!(
                "{} succeeded, but Tailscale then reported: {}; {node_description}",
                command_line(cli, arguments),
                inspected.status.diagnostic_message
            ),
        };
        Inspection {
            status: incomplete,
            failure: Some(failure),
            cli: None,
        }
    }

    async fn configure_preview(&self, enabled: bool, observed: Inspection) -> Inspection {
        let (Some(preview), Some((cli, _)), Some(port)) = (
            self.preview,
            &observed.cli,
            observed.status.preview_https_port,
        ) else {
            return observed;
        };
        if enabled && observed.status.state != TailscaleState::Ready {
            return observed;
        }

        let enable = enabled && preview.listening;
        let https = format!("--https={port}");
        let target = format!("http://127.0.0.1:{}", preview.port);
        let args: &[&str] = match (enable, observed.status.preview) {
            (true, Some(PreviewState::Off)) => &["serve", "--bg", "--yes", &https, &target],
            (false, Some(PreviewState::Ready)) => &["serve", "--yes", &https, "off"],
            _ => return observed,
        };

        if let Err(error) = self.runner.run(cli, args).await {
            warn!(%error, "Could not change preview Serve mapping");
        }

        let mut latest = self.inspect().await;
        if enable && latest.status.preview == Some(PreviewState::Off) {
            latest.status.preview = Some(PreviewState::Failed);
        }
        latest
    }

    async fn inspect(&self) -> Inspection {
        let candidates = match self.runner.find_executables() {
            TailscaleExecutables::Found(candidates) => candidates,
            TailscaleExecutables::Missing { searched } => {
                let searched = searched
                    .iter()
                    .map(|path| path.display().to_string())
                    .collect::<Vec<_>>();
                return Inspection {
                    status: TailscaleStatus::new(
                        TailscaleState::NotInstalled,
                        TailscaleReason::CliNotFound,
                        "Tailscale is not installed on this host.",
                    ),
                    failure: Some(Failure {
                        event: "tailscale CLI was not found",
                        detail: format!("searched {}", searched.join(", ")),
                    }),
                    cli: None,
                };
            }
        };

        let command_failed = || {
            command_failed_status(
                TailscaleReason::StatusCommandFailed,
                "Tailscale status could not be checked.",
            )
        };
        let mut reported = None;
        let mut attempts = Vec::new();
        for TailscaleExecutable {
            path: cli,
            resolved,
        } in candidates
        {
            let stdout = match self.runner.run(&cli, STATUS_COMMAND).await {
                Ok(stdout) => stdout,
                Err(error) => {
                    reported.get_or_insert_with(command_failed);
                    attempts.push(format!("{} {error}", command_line(&cli, STATUS_COMMAND)));
                    continue;
                }
            };
            let Ok(node) = serde_json::from_str::<TailscaleNodeResponse>(&stdout) else {
                reported.get_or_insert_with(|| {
                    command_failed_status(
                        TailscaleReason::StatusResponseInvalid,
                        "Tailscale returned an invalid status response.",
                    )
                });
                attempts.push(format!(
                    "{} returned an invalid response: {}",
                    command_line(&cli, STATUS_COMMAND),
                    summarize_output(&stdout)
                ));
                continue;
            };
            let node_description = if resolved == cli {
                describe_node(&stdout)
            } else {
                format!(
                    "{}, executable resolves to {}",
                    describe_node(&stdout),
                    resolved.display()
                )
            };
            return self.inspect_connection(cli, node, node_description).await;
        }

        Inspection {
            status: reported.unwrap_or_else(command_failed),
            failure: Some(Failure {
                event: "tailscale status could not be read",
                detail: attempts.join("; "),
            }),
            cli: None,
        }
    }

    async fn inspect_connection(
        &self,
        cli: PathBuf,
        node: TailscaleNodeResponse,
        node_description: String,
    ) -> Inspection {
        if node.backend_state != "Running" {
            return Inspection {
                status: TailscaleStatus::new(
                    TailscaleState::Disconnected,
                    TailscaleReason::BackendNotRunning,
                    "Tailscale is installed but disconnected.",
                ),
                failure: None,
                cli: Some((cli, node_description)),
            };
        }

        let stdout = match self.runner.run(&cli, SERVE_STATUS_COMMAND).await {
            Ok(stdout) => stdout,
            Err(error) => {
                return Inspection {
                    status: command_failed_status(
                        TailscaleReason::ServeStatusCommandFailed,
                        "Tailscale Serve status could not be checked.",
                    ),
                    failure: Some(Failure {
                        event: "tailscale serve status could not be read",
                        detail: format!(
                            "{} {error}; {node_description}",
                            command_line(&cli, SERVE_STATUS_COMMAND)
                        ),
                    }),
                    cli: Some((cli, node_description)),
                };
            }
        };

        let status = classify_serve_status(&stdout, &self.target, self.preview);
        let failure = (status.state == TailscaleState::Failed).then(|| Failure {
            event: "tailscale serve status could not be read",
            detail: format!(
                "{}: {} Output: {}; {node_description}",
                command_line(&cli, SERVE_STATUS_COMMAND),
                status.diagnostic_message,
                summarize_output(&stdout)
            ),
        });
        Inspection {
            status,
            failure,
            cli: Some((cli, node_description)),
        }
    }

    async fn snapshot(&self) -> TailscaleStatus {
        self.status.read().await.clone()
    }

    async fn publish(
        &self,
        mut status: TailscaleStatus,
        failure: Option<Failure>,
    ) -> TailscaleStatus {
        // A leftover mapping is removable, but cannot serve our files when
        // the local port belongs to another process.
        if self.preview.is_some_and(|preview| !preview.listening)
            && status.state == TailscaleState::Ready
        {
            status.preview = Some(PreviewState::LocalUnavailable);
        }
        status.failure_detail = failure.as_ref().map(|failure| failure.detail.clone());
        let mut failure_log = self.failure_log.lock().await;
        if let Some(failure) = failure_log.record(failure) {
            warn!(detail = %failure.detail, "{}", failure.event);
        }
        *self.status.write().await = status.clone();
        status
    }
}

struct Inspection {
    status: TailscaleStatus,
    failure: Option<Failure>,
    /// The CLI that answered, with what its `status --json` said about this
    /// host. The description only goes into failure details.
    cli: Option<(PathBuf, String)>,
}

#[derive(PartialEq)]
struct Failure {
    event: &'static str,
    detail: String,
}

#[derive(Default)]
struct FailureLog {
    last: Option<Failure>,
}

impl FailureLog {
    fn record(&mut self, failure: Option<Failure>) -> Option<&Failure> {
        let is_new = failure.is_some() && self.last != failure;
        self.last = failure;
        self.last.as_ref().filter(|_| is_new)
    }
}

fn command_line(cli: &Path, arguments: &[&str]) -> String {
    format!("{} {}", cli.display(), arguments.join(" "))
}

#[derive(Debug)]
enum TailscaleControlError {
    OperationInProgress,
}

fn require_local_request(headers: &HeaderMap) -> Result<(), ApiError> {
    if !is_local_request(headers) {
        return Err(ApiError::Forbidden {
            code: "local_tailscale_control_required",
            message: "Tailscale Serve can only be changed from the Caffold host.".to_string(),
        });
    }
    if let Some(origin) = headers.get("origin") {
        let origin = origin.to_str().ok();
        let host = headers.get(HOST).and_then(|value| value.to_str().ok());
        if !matches!((origin, host), (Some(origin), Some(host)) if same_origin(origin, host)) {
            return Err(ApiError::Forbidden {
                code: "same_origin_tailscale_control_required",
                message: "Tailscale Serve changes require a same-origin request.".to_string(),
            });
        }
    }
    Ok(())
}

fn is_local_request(headers: &HeaderMap) -> bool {
    headers
        .get(HOST)
        .and_then(|value| value.to_str().ok())
        .and_then(|host| Authority::from_str(host).ok())
        .is_some_and(|authority| is_loopback_host(authority.host()))
}

fn same_origin(origin: &str, request_host: &str) -> bool {
    let Ok(origin) = Url::parse(origin) else {
        return false;
    };
    let Ok(authority) = Authority::from_str(request_host) else {
        return false;
    };

    if !matches!(origin.scheme(), "http" | "https")
        || origin.path() != "/"
        || origin.query().is_some()
        || origin.fragment().is_some()
        || !origin.username().is_empty()
        || origin.password().is_some()
        || !origin
            .host_str()
            .is_some_and(|host| host.eq_ignore_ascii_case(authority.host()))
    {
        return false;
    }

    let request_port = authority.port_u16().or_else(|| match origin.scheme() {
        "http" => Some(80),
        "https" => Some(443),
        _ => None,
    });
    request_port == origin.port_or_known_default()
}

fn is_loopback_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost")
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|address| address.is_loopback())
}

#[cfg(test)]
mod tests {
    use std::{
        collections::VecDeque,
        sync::{Arc, Mutex as StdMutex},
    };

    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode},
    };
    use serde_json::Value;
    use tokio::sync::{Notify, watch};
    use tower::ServiceExt;

    use super::{
        cli::{TailscaleCommandError, TailscaleCommandFuture},
        *,
    };

    const CLI: &str = "/usr/local/bin/tailscale";
    const HOMEBREW_CLI: &str = "/opt/homebrew/bin/tailscale";
    const APP_CLI: &str = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

    #[tokio::test]
    async fn exposes_status_remotely_but_restricts_serve_changes_to_local_origin() {
        let remote_runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, serve_status("http://127.0.0.1:5178")),
        ]);
        let remote = router_with_service(service(remote_runner));
        let response = remote
            .oneshot(
                Request::get("/api/tailscale/status")
                    .header(HOST, "studio.example.ts.net")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(body["state"], "ready");
        assert_eq!(body["canManage"], false);

        let denied_runner = MockTailscaleRunner::with_responses([]);
        let denied = router_with_service(service(denied_runner.clone()));
        let response = denied
            .oneshot(
                Request::put("/api/tailscale/serve")
                    .header(HOST, "studio.example.ts.net")
                    .header("origin", "https://studio.example.ts.net")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"enabled":false}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(denied_runner.calls().is_empty());
    }

    #[tokio::test]
    async fn accepts_local_same_origin_control_and_rejects_foreign_origins() {
        let foreign_runner = MockTailscaleRunner::with_responses([]);
        let foreign = router_with_service(service(foreign_runner.clone()));
        let foreign_response = foreign
            .oneshot(
                Request::put("/api/tailscale/serve")
                    .header(HOST, "127.0.0.1:5178")
                    .header("origin", "https://example.test")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"enabled":true}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(foreign_response.status(), StatusCode::FORBIDDEN);
        assert!(foreign_runner.calls().is_empty());

        let local_runner =
            MockTailscaleRunner::with_responses([response(true, node_status("Stopped"))]);
        let local = router_with_service(service(local_runner.clone()));
        let local_response = local
            .oneshot(
                Request::put("/api/tailscale/serve")
                    .header(HOST, "127.0.0.1:5178")
                    .header("origin", "http://127.0.0.1:5178")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"enabled":true}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(local_response.status(), StatusCode::OK);
        assert_eq!(local_runner.calls(), [["status", "--json"]]);

        let expanded_runner = MockTailscaleRunner::with_responses([]);
        let expanded = router_with_service(service(expanded_runner.clone()));
        let expanded_response = expanded
            .oneshot(
                Request::put("/api/tailscale/serve")
                    .header(HOST, "127.0.0.1:5178")
                    .header("origin", "http://127.0.0.1:5178")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"enabled":true,"target":"http://127.0.0.1:9999"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(expanded_response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert!(expanded_runner.calls().is_empty());
    }

    #[tokio::test]
    async fn answers_with_the_failure_as_logged_wherever_the_request_comes_from() {
        let runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, r#"{"Web":{}}"#),
            response(false, "Access denied: serve config denied"),
            response(true, node_status("Running")),
            response(false, "failed to connect"),
        ]);
        let service = service(runner);
        let app = router_with_service(service.clone());
        let body = |response: axum::response::Response| async {
            serde_json::from_slice::<Value>(&to_bytes(response.into_body(), 8192).await.unwrap())
                .unwrap()
        };

        let local = body(
            app.clone()
                .oneshot(
                    Request::put("/api/tailscale/serve")
                        .header(HOST, "127.0.0.1:5178")
                        .header("origin", "http://127.0.0.1:5178")
                        .header("content-type", "application/json")
                        .body(Body::from(r#"{"enabled":true}"#))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        let (_, enable_failure) = logged_failure(&service).await.unwrap();
        assert_eq!(local["state"], "failed");
        assert!(enable_failure.contains("exited with code 1: Access denied: serve config denied"));
        assert_eq!(local["failureDetail"], enable_failure.as_str());

        let remote = body(
            app.oneshot(
                Request::get("/api/tailscale/status")
                    .header(HOST, "studio.example.ts.net")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
        )
        .await;
        let (_, status_failure) = logged_failure(&service).await.unwrap();
        assert_eq!(remote["state"], "failed");
        assert!(status_failure.contains("exited with code 1: failed to connect"));
        assert_eq!(remote["failureDetail"], status_failure.as_str());
    }

    #[tokio::test]
    async fn renders_qr_svg_only_for_a_canonical_private_tailnet_url() {
        let app = router_with_service(service(MockTailscaleRunner::with_responses([])));
        let response = app
            .oneshot(
                Request::get("/api/tailscale/qr.svg?url=https%3A%2F%2Fstudio.example.ts.net%2F")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[CONTENT_TYPE],
            "image/svg+xml; charset=utf-8"
        );
        assert_eq!(response.headers()[X_CONTENT_TYPE_OPTIONS], "nosniff");
        let body = to_bytes(response.into_body(), 65_536).await.unwrap();
        let svg = std::str::from_utf8(&body).unwrap();
        assert!(svg.starts_with("<?xml"));
        assert!(svg.contains("<svg"));
        assert!(svg.contains("<path"));

        let invalid = router_with_service(service(MockTailscaleRunner::with_responses([])));
        let response = invalid
            .oneshot(
                Request::get("/api/tailscale/qr.svg?url=https%3A%2F%2Fexample.com%2F")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn classifies_installation_connection_serve_and_failure_states() {
        let missing = service(MockTailscaleRunner::missing()).refresh().await;
        assert_eq!(missing.state, TailscaleState::NotInstalled);
        assert_eq!(missing.reason_code, TailscaleReason::CliNotFound);

        let disconnected = service(MockTailscaleRunner::with_responses([response(
            true,
            node_status("Stopped"),
        )]))
        .refresh()
        .await;
        assert_eq!(disconnected.state, TailscaleState::Disconnected);

        let off = service(MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, r#"{"Web":{}}"#),
        ]))
        .refresh()
        .await;
        assert_eq!(off.state, TailscaleState::ServeOff);

        let differently_shaped_details = service(MockTailscaleRunner::with_responses([
            response(
                true,
                r#"{"BackendState":"Running","Version":7,"Self":[],"Health":"degraded"}"#,
            ),
            response(true, r#"{"Web":{}}"#),
        ]))
        .refresh()
        .await;
        assert_eq!(differently_shaped_details.state, TailscaleState::ServeOff);

        let ready = service(MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, serve_status("http://127.0.0.1:5178")),
        ]))
        .refresh()
        .await;
        assert_eq!(ready.state, TailscaleState::Ready);
        assert_eq!(
            ready.tailnet_url.as_deref(),
            Some("https://studio.example.ts.net/")
        );

        let failed = service(MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(false, "serve status failed"),
        ]))
        .refresh()
        .await;
        assert_eq!(failed.state, TailscaleState::Failed);
        assert_eq!(
            failed.reason_code,
            TailscaleReason::ServeStatusCommandFailed
        );
    }

    #[tokio::test]
    async fn rejects_invalid_node_responses_and_foreign_serve_ownership() {
        let invalid_node = service(MockTailscaleRunner::with_responses([response(
            true, "not json",
        )]))
        .refresh()
        .await;
        assert_eq!(
            invalid_node.reason_code,
            TailscaleReason::StatusResponseInvalid
        );

        let conflict_runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, serve_status("http://127.0.0.1:9999")),
        ]);
        let conflict = service(conflict_runner.clone())
            .set_serve(true)
            .await
            .unwrap();
        assert_eq!(conflict.state, TailscaleState::Unavailable);
        assert_eq!(conflict.reason_code, TailscaleReason::ServeTargetConflict);
        assert_eq!(conflict_runner.calls().len(), 2);
    }

    #[tokio::test]
    async fn enabling_publishes_transition_and_uses_only_the_caffold_target() {
        let started = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());
        let runner = MockTailscaleRunner::with_mock_responses([
            immediate(true, node_status("Running")),
            immediate(true, r#"{"Web":{}}"#),
            MockResponse::Gated {
                started: started.clone(),
                release: release.clone(),
                output: String::new(),
            },
            immediate(true, node_status("Running")),
            immediate(true, serve_status("http://127.0.0.1:5178")),
        ]);
        let service = service(runner.clone());

        let operation = {
            let service = service.clone();
            tokio::spawn(async move { service.set_serve(true).await.unwrap() })
        };
        started.notified().await;
        assert_eq!(service.snapshot().await.state, TailscaleState::Configuring);
        assert!(matches!(
            service.set_serve(false).await,
            Err(TailscaleControlError::OperationInProgress)
        ));

        release.notify_one();
        assert_eq!(operation.await.unwrap().state, TailscaleState::Ready);
        assert_eq!(
            runner.calls()[2],
            [
                "serve",
                "--bg",
                "--yes",
                "--https=443",
                "http://127.0.0.1:5178",
            ]
        );
    }

    #[tokio::test]
    async fn disabling_revalidates_ownership_and_publishes_transition() {
        let started = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());
        let runner = MockTailscaleRunner::with_mock_responses([
            immediate(true, node_status("Running")),
            immediate(true, serve_status("http://127.0.0.1:5178")),
            MockResponse::Gated {
                started: started.clone(),
                release: release.clone(),
                output: String::new(),
            },
            immediate(true, node_status("Running")),
            immediate(true, r#"{"Web":{}}"#),
        ]);
        let service = service(runner.clone());

        let operation = {
            let service = service.clone();
            tokio::spawn(async move { service.set_serve(false).await.unwrap() })
        };
        started.notified().await;
        assert_eq!(service.snapshot().await.state, TailscaleState::Disabling);

        release.notify_one();
        assert_eq!(operation.await.unwrap().state, TailscaleState::ServeOff);
        assert_eq!(runner.calls()[2], ["serve", "--yes", "--https=443", "off"]);
    }

    #[tokio::test]
    async fn reports_command_and_convergence_failures_without_expanding_the_operation() {
        let enable_runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, r#"{"Web":{}}"#),
            response(false, "command details stay private"),
        ]);
        let failed_enable = service(enable_runner.clone())
            .set_serve(true)
            .await
            .unwrap();
        assert_eq!(failed_enable.state, TailscaleState::Failed);
        assert_eq!(
            failed_enable.reason_code,
            TailscaleReason::ServeEnableFailed
        );
        assert_eq!(enable_runner.calls().len(), 3);

        let disable_runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, serve_status("http://127.0.0.1:5178")),
            response(true, ""),
            response(true, node_status("Running")),
            response(true, serve_status("http://127.0.0.1:5178")),
        ]);
        let disable = service(disable_runner.clone());
        let incomplete_disable = disable.set_serve(false).await.unwrap();
        assert_eq!(incomplete_disable.state, TailscaleState::Failed);
        assert_eq!(
            incomplete_disable.reason_code,
            TailscaleReason::ServeDisableIncomplete
        );
        assert_eq!(disable_runner.calls().len(), 5);
        assert_eq!(
            logged_failure(&disable).await,
            Some((
                "tailscale serve did not reach the requested state",
                format!(
                    "{CLI} serve --yes --https=443 off succeeded, but Tailscale then reported: \
                     Caffold is available through Tailscale Serve.; \
                     Tailscale unknown version, HTTPS capability unknown, health: none"
                )
            ))
        );
    }

    #[tokio::test]
    async fn falls_back_to_the_next_cli_and_runs_serve_with_the_one_that_answered() {
        let runner = MockTailscaleRunner::with_executables(
            [HOMEBREW_CLI, APP_CLI],
            [
                response(false, "failed to connect to local Tailscale service"),
                response(true, node_status("Running")),
                response(true, r#"{"Web":{}}"#),
                response(true, ""),
                response(false, "failed to connect to local Tailscale service"),
                response(true, node_status("Running")),
                response(true, serve_status("http://127.0.0.1:5178")),
            ],
        );

        let ready = service(runner.clone()).set_serve(true).await.unwrap();
        assert_eq!(ready.state, TailscaleState::Ready);
        assert_eq!(
            runner.programs(),
            [
                HOMEBREW_CLI,
                APP_CLI,
                APP_CLI,
                APP_CLI,
                HOMEBREW_CLI,
                APP_CLI,
                APP_CLI
            ]
            .map(PathBuf::from)
        );
        assert_eq!(runner.calls()[3][..2], ["serve", "--bg"]);
    }

    #[test]
    fn logs_a_repeated_failure_once_until_it_changes_or_clears() {
        let mut log = FailureLog::default();
        let mut logged = |detail: Option<&str>| {
            log.record(detail.map(|detail| Failure {
                event: "tailscale status could not be read",
                detail: detail.to_string(),
            }))
            .map(|failure| failure.detail.clone())
        };

        assert_eq!(
            logged(Some("failed to connect")).as_deref(),
            Some("failed to connect")
        );
        assert_eq!(logged(Some("failed to connect")), None);
        assert_eq!(logged(Some("timed out")).as_deref(), Some("timed out"));
        assert_eq!(logged(None), None);
        assert_eq!(logged(Some("timed out")).as_deref(), Some("timed out"));
    }

    #[tokio::test]
    async fn logs_the_searched_paths_and_every_status_attempt() {
        let missing = service(MockTailscaleRunner::missing());
        missing.refresh().await;
        assert_eq!(
            logged_failure(&missing).await,
            Some(("tailscale CLI was not found", format!("searched {CLI}")))
        );

        let unreachable = service(MockTailscaleRunner::with_executables(
            [HOMEBREW_CLI, APP_CLI],
            [response(false, "failed to connect"), timed_out()],
        ));
        let failed = unreachable.refresh().await;
        assert_eq!(failed.state, TailscaleState::Failed);
        assert_eq!(failed.reason_code, TailscaleReason::StatusCommandFailed);
        assert_eq!(
            logged_failure(&unreachable).await,
            Some((
                "tailscale status could not be read",
                format!(
                    "{HOMEBREW_CLI} status --json exited with code 1: failed to connect; \
                     {APP_CLI} status --json did not finish within 10 seconds"
                )
            ))
        );
    }

    #[tokio::test]
    async fn logs_failed_serve_commands_and_unreadable_serve_status() {
        let enable = service(MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, r#"{"Web":{}}"#),
            response(false, "Serve is not enabled on your tailnet."),
        ]));
        let failed = enable.set_serve(true).await.unwrap();
        assert_eq!(
            failed.diagnostic_message,
            "Caffold's Tailscale Serve mapping could not be enabled."
        );
        assert_eq!(
            logged_failure(&enable).await,
            Some((
                "tailscale serve could not be enabled",
                format!(
                    "{CLI} serve --bg --yes --https=443 http://127.0.0.1:5178 exited with code 1: \
                     Serve is not enabled on your tailnet.; \
                     Tailscale unknown version, HTTPS capability unknown, health: none"
                )
            ))
        );

        let disable = service(MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, serve_status("http://127.0.0.1:5178")),
            response(false, "permission denied"),
        ]));
        disable.set_serve(false).await.unwrap();
        assert_eq!(
            logged_failure(&disable).await,
            Some((
                "tailscale serve could not be disabled",
                format!(
                    "{CLI} serve --yes --https=443 off exited with code 1: permission denied; \
                     Tailscale unknown version, HTTPS capability unknown, health: none"
                )
            ))
        );

        let serve_status_failed = service(MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(false, "failed to connect"),
        ]));
        serve_status_failed.refresh().await;
        assert_eq!(
            logged_failure(&serve_status_failed).await,
            Some((
                "tailscale serve status could not be read",
                format!(
                    "{CLI} serve status --json exited with code 1: failed to connect; \
                     Tailscale unknown version, HTTPS capability unknown, health: none"
                )
            ))
        );

        let unreadable = service(MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, "not json"),
        ]));
        assert_eq!(
            unreadable.refresh().await.reason_code,
            TailscaleReason::ServeStatusResponseInvalid
        );
        assert_eq!(
            logged_failure(&unreadable).await,
            Some((
                "tailscale serve status could not be read",
                format!(
                    "{CLI} serve status --json: Tailscale returned an invalid Serve status response. \
                     Output: not json; \
                     Tailscale unknown version, HTTPS capability unknown, health: none"
                )
            ))
        );
    }

    #[tokio::test]
    async fn logs_what_a_timed_out_serve_printed_and_what_tailscale_reports_about_the_host() {
        let mut runner = MockTailscaleRunner::with_mock_responses([
            immediate(
                true,
                r#"{"BackendState":"Running","Version":"1.90.0","Self":{"CapMap":{}},"Health":[]}"#,
            ),
            immediate(true, r#"{"Web":{}}"#),
            MockResponse::Immediate(Err(TailscaleCommandError::TimedOut {
                stdout: "Serve is not enabled on your tailnet. To enable, visit: \
                         https://login.tailscale.com/f/serve?node=n1"
                    .to_string(),
                stderr: "Warning: client version differs".to_string(),
            })),
        ]);
        runner.executables[0].1 = PathBuf::from(APP_CLI);

        let enable = service(runner);
        let failed = enable.set_serve(true).await.unwrap();
        assert_eq!(failed.reason_code, TailscaleReason::ServeEnableFailed);
        assert_eq!(
            failed.diagnostic_message,
            "Caffold's Tailscale Serve mapping could not be enabled."
        );
        assert_eq!(
            logged_failure(&enable).await,
            Some((
                "tailscale serve could not be enabled",
                format!(
                    "{CLI} serve --bg --yes --https=443 http://127.0.0.1:5178 did not finish within \
                     10 seconds; stdout: Serve is not enabled on your tailnet. To enable, visit: \
                     https://login.tailscale.com/f/serve?node=n1; stderr: Warning: client version \
                     differs; Tailscale 1.90.0, HTTPS capability absent, health: none, executable \
                     resolves to {APP_CLI}"
                )
            ))
        );
    }

    const BOTH: &str = r#"{
        "TCP": {"443": {"HTTPS": true}, "8443": {"HTTPS": true}},
        "Web": {
            "studio.example.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:5178"}}},
            "studio.example.ts.net:8443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:5179"}}}
        }
    }"#;

    const PREVIEW_ONLY: &str = r#"{
        "Web": {
            "studio.example.ts.net:8443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:5179"}}}
        }
    }"#;

    #[test]
    fn preview_links_keep_the_registered_browser_host_even_with_serve_enabled() {
        let remote = "https://studio.example.ts.net:8459";
        let server = PreviewServer {
            local_url: "http://127.0.0.1:5179".into(),
            remote: PreviewRemote::Ready(remote.into()),
            proxy_port: None,
        };

        for (host, url) in [
            ("127.0.0.1:5178", "http://127.0.0.1:5179"),
            ("localhost:5178", "http://localhost:5179"),
            ("studio.example.ts.net", remote),
        ] {
            assert_eq!(server.for_browser(host).as_deref(), Some(url));
        }
        assert!(server.for_browser("other.example").is_none());
    }

    #[test]
    fn a_saved_proxy_port_serves_other_hosts_but_never_local_or_tailnet_ones() {
        let mut server = PreviewServer {
            local_url: "http://127.0.0.1:5179".into(),
            remote: PreviewRemote::Unavailable,
            proxy_port: Some(9443),
        };
        for (host, url) in [
            ("caffold.example.com", "https://caffold.example.com:9443"),
            ("home.example.net:8443", "https://home.example.net:9443"),
            ("localhost:5178", "http://localhost:5179"),
            ("127.0.0.1:5178", "http://127.0.0.1:5179"),
        ] {
            assert_eq!(server.for_browser(host).as_deref(), Some(url));
        }
        for host in ["studio.example.ts.net", "[::1]:5178", ""] {
            assert!(server.for_browser(host).is_none(), "{host}");
        }

        let remote = "https://studio.example.ts.net:8443";
        server.remote = PreviewRemote::Ready(remote.into());
        assert_eq!(
            server.for_browser("studio.example.ts.net").as_deref(),
            Some(remote)
        );
    }

    #[tokio::test]
    async fn preview_links_use_the_proxy_port_saved_last() {
        let stopped = || response(true, node_status("Stopped"));
        let mut control = service(MockTailscaleRunner::with_responses([stopped(), stopped()]));
        control.preview = Some(PreviewTarget {
            port: 5179,
            listening: true,
        });
        let (saved, proxy_port) = watch::channel(None);
        let links = PreviewLinks {
            service: control,
            proxy_port,
        };
        assert!(links.for_browser("caffold.example.com").await.is_none());

        saved.send_replace(Some(9443));
        assert_eq!(
            links.for_browser("caffold.example.com").await.as_deref(),
            Some("https://caffold.example.com:9443")
        );
    }

    #[tokio::test]
    async fn preview_upgrade_adds_only_the_missing_mapping_and_uses_the_current_origin() {
        let runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, serve_status("http://127.0.0.1:5178")),
            response(true, ""),
            response(true, node_status("Running")),
            response(true, BOTH),
            response(true, node_status("Running")),
            response(true, BOTH),
            response(true, node_status("Running")),
            response(true, "{}"),
        ]);
        let mut service = service(runner.clone());
        service.preview = Some(PreviewTarget {
            port: 5179,
            listening: true,
        });
        let links = preview_links(service);
        links.reconcile().await;
        assert_eq!(
            runner.calls()[2],
            [
                "serve",
                "--bg",
                "--yes",
                "--https=8443",
                "http://127.0.0.1:5179"
            ]
        );
        assert_eq!(
            links.for_browser("studio.example.ts.net").await.as_deref(),
            Some("https://studio.example.ts.net:8443")
        );
        assert_eq!(
            links.for_browser("127.0.0.1:5178").await.as_deref(),
            Some("http://127.0.0.1:5179")
        );
    }

    #[tokio::test]
    async fn preview_server_reports_both_addresses_from_one_read_only_inspection() {
        let runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, BOTH.replace("8443", "8459")),
        ]);
        let mut control = service(runner.clone());
        control.preview = Some(PreviewTarget {
            port: 5179,
            listening: true,
        });
        let server = preview_links(control).server().await.unwrap();
        let remote = "https://studio.example.ts.net:8459";
        assert_eq!(
            server.for_browser("studio.example.ts.net").as_deref(),
            Some(remote)
        );
        assert_eq!(
            serde_json::to_value(server).unwrap(),
            serde_json::json!({
                "localUrl":"http://127.0.0.1:5179", "remote":{"state":"ready","url":remote}
            })
        );
        assert_eq!(runner.calls().len(), 2);
    }

    #[tokio::test]
    async fn preview_server_stays_local_when_tailscale_is_disconnected() {
        let runner = MockTailscaleRunner::with_responses([response(true, node_status("Stopped"))]);
        let mut control = service(runner);
        control.preview = Some(PreviewTarget {
            port: 5241,
            listening: true,
        });
        let server = preview_links(control).server().await.unwrap();

        assert_eq!(
            server.for_browser("127.0.0.1:5240").as_deref(),
            Some("http://127.0.0.1:5241")
        );
        assert!(matches!(server.remote, PreviewRemote::Off));
        assert!(server.for_browser("studio.example.ts.net").is_none());
    }

    #[tokio::test]
    async fn failed_preview_upgrade_leaves_the_main_mapping_ready_without_a_preview_link() {
        let main = serve_status("http://127.0.0.1:5178");
        let runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, &main),
            response(false, "denied"),
            response(true, node_status("Running")),
            response(true, &main),
            response(true, node_status("Running")),
            response(true, &main),
        ]);
        let mut service = service(runner.clone());
        service.preview = Some(PreviewTarget {
            port: 5179,
            listening: true,
        });
        let links = preview_links(service);
        links.reconcile().await;
        let status = links.service.snapshot().await;
        assert_eq!(status.state, TailscaleState::Ready);
        assert_eq!(status.preview, Some(PreviewState::Failed));
        assert!(links.for_browser("studio.example.ts.net").await.is_none());
        assert_eq!(runner.calls().len(), 7);
    }

    #[tokio::test]
    async fn preview_control_reports_a_failed_disable() {
        let main = serve_status("http://127.0.0.1:5178");
        let runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, "{}"),
            response(true, ""),
            response(true, node_status("Running")),
            response(true, &main),
            response(true, ""),
            response(true, node_status("Running")),
            response(true, BOTH),
            response(true, node_status("Running")),
            response(true, BOTH),
            response(true, ""),
            response(true, node_status("Running")),
            response(true, PREVIEW_ONLY),
            response(false, "denied"),
            response(true, node_status("Running")),
            response(true, PREVIEW_ONLY),
            response(true, node_status("Running")),
            response(true, PREVIEW_ONLY),
        ]);
        let mut control = service(runner.clone());
        control.preview = Some(PreviewTarget {
            port: 5179,
            listening: true,
        });
        let ready = control.set_serve(true).await.unwrap();
        assert_eq!(ready.state, TailscaleState::Ready);
        assert_eq!(ready.preview, Some(PreviewState::Ready));
        let off = control.set_serve(false).await.unwrap();
        assert_eq!(off.state, TailscaleState::ServeOff);
        assert_eq!(off.preview, Some(PreviewState::Ready));
        assert!(
            preview_links(control)
                .for_browser("studio.example.ts.net")
                .await
                .is_none()
        );
        assert_eq!(runner.calls()[10], ["serve", "--yes", "--https=443", "off"]);
        assert_eq!(
            runner.calls()[13],
            ["serve", "--yes", "--https=8443", "off"]
        );
    }

    #[tokio::test]
    async fn preview_upgrade_removes_our_mapping_if_the_local_port_is_occupied() {
        let main = serve_status("http://127.0.0.1:5178");
        let runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, BOTH),
            response(true, ""),
            response(true, node_status("Running")),
            response(true, &main),
        ]);
        let mut control = service(runner.clone());
        control.preview = Some(PreviewTarget {
            port: 5179,
            listening: false,
        });
        let links = preview_links(control);
        links.reconcile().await;
        assert_eq!(runner.calls()[2], ["serve", "--yes", "--https=8443", "off"]);
        assert_eq!(
            links.service.snapshot().await.preview,
            Some(PreviewState::LocalUnavailable)
        );
        assert!(links.for_browser("studio.example.ts.net").await.is_none());
    }

    #[tokio::test]
    async fn preview_disable_keeps_the_main_url_and_failure_when_only_443_remains() {
        let runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, BOTH),
            response(false, "denied"),
            response(true, node_status("Running")),
            response(true, BOTH),
            response(true, ""),
            response(true, node_status("Running")),
            response(true, serve_status("http://127.0.0.1:5178")),
        ]);
        let mut control = service(runner.clone());
        control.preview = Some(PreviewTarget {
            port: 5179,
            listening: true,
        });
        let status = control.set_serve(false).await.unwrap();
        assert_eq!(status, control.snapshot().await);
        assert_eq!(status.state, TailscaleState::Ready);
        assert_eq!(status.preview, Some(PreviewState::Off));
        assert_eq!(status.reason_code, TailscaleReason::ServeDisableFailed);
        assert_eq!(
            status.tailnet_url.as_deref(),
            Some("https://studio.example.ts.net/")
        );
        assert!(status.failure_detail.unwrap().contains("denied"));
        assert_eq!(runner.calls()[5], ["serve", "--yes", "--https=8443", "off"]);
    }

    #[tokio::test]
    async fn preview_disable_retries_only_an_owned_leftover() {
        let runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, PREVIEW_ONLY),
            response(true, ""),
            response(true, node_status("Running")),
            response(true, "{}"),
        ]);
        let mut service = service(runner.clone());
        service.preview = Some(PreviewTarget {
            port: 5179,
            listening: true,
        });
        let status = service.set_serve(false).await.unwrap();
        assert_eq!(runner.calls()[2], ["serve", "--yes", "--https=8443", "off"]);
        assert_eq!(status.preview, Some(PreviewState::Off));
    }

    #[tokio::test]
    async fn preview_skips_a_foreign_mapping_and_reuses_the_new_port_when_the_old_one_is_free() {
        let busy = BOTH.replace("5179", "5176");
        let mapped = BOTH.replace("8443", "8444");
        let both = mapped.replace(
            r#""Web": {"#,
            r#""Web": {
                "studio.example.ts.net:8443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:5176"}}},"#,
        );
        let runner = MockTailscaleRunner::with_responses([
            response(true, node_status("Running")),
            response(true, busy),
            response(true, ""),
            response(true, node_status("Running")),
            response(true, both),
            response(true, node_status("Running")),
            response(true, &mapped),
            response(true, node_status("Running")),
            response(true, &mapped),
            response(true, node_status("Running")),
            response(true, PREVIEW_ONLY.replace("8443", "8444")),
            response(true, ""),
            response(true, node_status("Running")),
            response(true, "{}"),
        ]);
        let mut control = service(runner.clone());
        control.preview = Some(PreviewTarget {
            port: 5179,
            listening: true,
        });
        let links = preview_links(control);
        links.reconcile().await;
        assert_eq!(
            runner.calls()[2],
            [
                "serve",
                "--bg",
                "--yes",
                "--https=8444",
                "http://127.0.0.1:5179"
            ]
        );
        assert_eq!(
            links.service.snapshot().await.preview,
            Some(PreviewState::Ready)
        );

        links.reconcile().await;
        assert_eq!(runner.calls().len(), 7);
        assert_eq!(
            links.for_browser("studio.example.ts.net").await.as_deref(),
            Some("https://studio.example.ts.net:8444")
        );

        let off = links.service.set_serve(false).await.unwrap();
        assert_eq!(off.preview, Some(PreviewState::Off));
        assert_eq!(
            runner.calls()[11],
            ["serve", "--yes", "--https=8444", "off"]
        );
    }

    fn service(runner: MockTailscaleRunner) -> TailscaleService {
        TailscaleService::new("http://127.0.0.1:5178".to_string(), Arc::new(runner))
    }

    fn preview_links(service: TailscaleService) -> PreviewLinks {
        PreviewLinks {
            service,
            proxy_port: watch::channel(None).1,
        }
    }

    fn node_status(state: &str) -> String {
        format!(r#"{{"BackendState":"{state}"}}"#)
    }

    fn serve_status(target: &str) -> String {
        format!(
            r#"{{"Web":{{"studio.example.ts.net:443":{{"Handlers":{{"/":{{"Proxy":"{target}"}}}}}}}}}}"#
        )
    }

    fn response(success: bool, output: impl Into<String>) -> MockResponse {
        immediate(success, output)
    }

    fn immediate(success: bool, output: impl Into<String>) -> MockResponse {
        let output = output.into();
        MockResponse::Immediate(if success {
            Ok(output)
        } else {
            Err(TailscaleCommandError::Exited {
                code: Some(1),
                output,
            })
        })
    }

    fn timed_out() -> MockResponse {
        MockResponse::Immediate(Err(TailscaleCommandError::TimedOut {
            stdout: String::new(),
            stderr: String::new(),
        }))
    }

    async fn logged_failure(service: &TailscaleService) -> Option<(&'static str, String)> {
        let log = service.failure_log.lock().await;
        log.last
            .as_ref()
            .map(|failure| (failure.event, failure.detail.clone()))
    }

    #[derive(Clone)]
    struct MockTailscaleRunner {
        /// Each executable's path and the path its links resolve to.
        executables: Vec<(PathBuf, PathBuf)>,
        responses: Arc<StdMutex<VecDeque<MockResponse>>>,
        calls: Arc<StdMutex<Vec<MockCall>>>,
    }

    struct MockCall {
        program: PathBuf,
        arguments: Vec<String>,
    }

    impl MockTailscaleRunner {
        fn missing() -> Self {
            Self::with_executables([], [])
        }

        fn with_responses<const N: usize>(responses: [MockResponse; N]) -> Self {
            Self::with_mock_responses(responses)
        }

        fn with_mock_responses<const N: usize>(responses: [MockResponse; N]) -> Self {
            Self::with_executables([CLI], responses)
        }

        fn with_executables<const E: usize, const N: usize>(
            executables: [&str; E],
            responses: [MockResponse; N],
        ) -> Self {
            Self {
                executables: executables
                    .map(|path| (PathBuf::from(path), PathBuf::from(path)))
                    .into(),
                responses: Arc::new(StdMutex::new(responses.into())),
                calls: Arc::new(StdMutex::new(Vec::new())),
            }
        }

        fn calls(&self) -> Vec<Vec<String>> {
            let calls = self.calls.lock().unwrap();
            calls.iter().map(|call| call.arguments.clone()).collect()
        }

        fn programs(&self) -> Vec<PathBuf> {
            let calls = self.calls.lock().unwrap();
            calls.iter().map(|call| call.program.clone()).collect()
        }
    }

    impl TailscaleRunner for MockTailscaleRunner {
        fn find_executables(&self) -> TailscaleExecutables {
            if self.executables.is_empty() {
                TailscaleExecutables::Missing {
                    searched: vec![PathBuf::from(CLI)],
                }
            } else {
                TailscaleExecutables::Found(
                    self.executables
                        .iter()
                        .map(|(path, resolved)| TailscaleExecutable {
                            path: path.clone(),
                            resolved: resolved.clone(),
                        })
                        .collect(),
                )
            }
        }

        fn run(&self, executable: &Path, arguments: &[&str]) -> TailscaleCommandFuture {
            self.calls.lock().unwrap().push(MockCall {
                program: executable.to_path_buf(),
                arguments: arguments.iter().map(ToString::to_string).collect(),
            });
            let response = self.responses.lock().unwrap().pop_front().unwrap();
            Box::pin(async move {
                match response {
                    MockResponse::Immediate(result) => result,
                    MockResponse::Gated {
                        started,
                        release,
                        output,
                    } => {
                        started.notify_one();
                        release.notified().await;
                        Ok(output)
                    }
                }
            })
        }
    }

    enum MockResponse {
        Immediate(Result<String, TailscaleCommandError>),
        Gated {
            started: Arc<Notify>,
            release: Arc<Notify>,
            output: String,
        },
    }
}
