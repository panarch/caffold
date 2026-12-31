use std::{env, time::Duration};

use chrono::{DateTime, Utc};
use reqwest::{Client, Response, StatusCode, header::HeaderMap};
use semver::Version;
use serde::Deserialize;
use tokio::time::timeout;
use tracing::warn;

/// GitHub answers with the newest release that is neither a draft nor a
/// pre-release; the menu-bar app reads the same endpoint.
const LATEST_RELEASE: &str = "https://api.github.com/repos/caffold/caffold/releases/latest";
/// Points the check somewhere else, so a test server does not depend on what
/// GitHub has published.
const LATEST_RELEASE_OVERRIDE: &str = "CAFFOLD_LATEST_RELEASE_URL";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);
const ERROR_MESSAGE_BYTES: usize = 1024;
// Allow room for JSON escapes and fields around the message.
const ERROR_BODY_BYTES: usize = 8 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LatestRelease {
    pub(crate) version: Version,
    pub(crate) url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub(crate) enum ReleaseError {
    #[error("{0}")]
    Other(String),
    /// The server chooses a backoff when GitHub gives no usable deadline.
    #[error("GitHub answered HTTP {status}.")]
    RateLimited {
        status: StatusCode,
        retry_at: Option<DateTime<Utc>>,
    },
}

impl From<String> for ReleaseError {
    fn from(message: String) -> Self {
        Self::Other(message)
    }
}

/// The newest stable Caffold release, or why Caffold could not learn it.
/// Only server checks carry a trigger. Keep response details out of the
/// Linux update worker's log, which is printed to the caller.
pub(crate) async fn fetch_latest_release(
    server_trigger: Option<&'static str>,
) -> Result<LatestRelease, ReleaseError> {
    let url = env::var(LATEST_RELEASE_OVERRIDE).unwrap_or_else(|_| LATEST_RELEASE.to_string());
    fetch_from(&Client::new(), &url, server_trigger).await
}

async fn fetch_from(
    client: &Client,
    url: &str,
    server_trigger: Option<&str>,
) -> Result<LatestRelease, ReleaseError> {
    let requested_at = Utc::now();
    let response = client
        .get(url)
        .timeout(REQUEST_TIMEOUT)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", concat!("Caffold/", env!("CARGO_PKG_VERSION")))
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|error| format!("Caffold could not reach GitHub: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        if let Some(trigger) = server_trigger {
            return Err(server_error(response, trigger, requested_at).await);
        }
        return Err(format!("GitHub answered HTTP {status}.").into());
    }

    let body = response
        .bytes()
        .await
        .map_err(|error| format!("Caffold could not read GitHub's answer: {error}"))?;
    let release = serde_json::from_slice::<GitHubRelease>(&body)
        .map_err(|error| format!("GitHub sent a release Caffold could not read: {error}"))?;

    if release.draft || release.prerelease {
        return Err(format!(
            "GitHub named a draft or pre-release as the latest Caffold: {}",
            release.tag_name
        )
        .into());
    }
    let version = release_version(&release.tag_name)?;
    Ok(LatestRelease {
        version,
        url: release.html_url,
    })
}

async fn server_error(
    mut response: Response,
    trigger: &str,
    requested_at: DateTime<Utc>,
) -> ReleaseError {
    // A slow error page should not hold up everyone waiting for the check.
    let message = timeout(Duration::from_secs(1), error_message(&mut response))
        .await
        .unwrap_or_else(|_| "[timed out]".to_string());
    let header = |name: &str| response.headers().get(name)?.to_str().ok();
    warn!(
        ?requested_at,
        trigger,
        status = response.status().as_u16(),
        "x-ratelimit-limit" = header("x-ratelimit-limit"),
        "x-ratelimit-remaining" = header("x-ratelimit-remaining"),
        "x-ratelimit-used" = header("x-ratelimit-used"),
        "x-ratelimit-reset" = header("x-ratelimit-reset"),
        "x-ratelimit-resource" = header("x-ratelimit-resource"),
        "retry-after" = header("retry-after"),
        github_message = ?message,
        "Caffold release check failed"
    );

    http_error(response.status(), response.headers(), &message, Utc::now())
}

/// Only a depleted primary quota makes the routine reset header a deadline.
/// A secondary limit can arrive while the primary quota is still available.
fn http_error(
    status: StatusCode,
    headers: &HeaderMap,
    message: &str,
    now: DateTime<Utc>,
) -> ReleaseError {
    let other = || ReleaseError::Other(format!("GitHub answered HTTP {status}."));
    if !matches!(
        status,
        StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS
    ) {
        return other();
    }

    let seconds = |name: &str| headers.get(name)?.to_str().ok()?.parse::<u32>().ok();
    let exhausted = seconds("x-ratelimit-remaining") == Some(0);
    let after = seconds("retry-after").filter(|s| *s > 0);
    if status == StatusCode::FORBIDDEN
        && !exhausted
        && after.is_none()
        && !message
            .to_ascii_lowercase()
            .contains("secondary rate limit")
    {
        return other();
    }

    let reset = seconds("x-ratelimit-reset")
        .and_then(|s| DateTime::from_timestamp(i64::from(s), 0))
        .filter(|at| exhausted && *at > now);
    let after = after.map(|s| now + Duration::from_secs(s.into()));
    ReleaseError::RateLimited {
        status,
        retry_at: reset.max(after),
    }
}

async fn error_message(response: &mut Response) -> String {
    let mut body = Vec::new();
    while body.len() < ERROR_BODY_BYTES {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                let take = chunk.len().min(ERROR_BODY_BYTES - body.len());
                body.extend_from_slice(&chunk[..take]);
            }
            Ok(None) => break,
            Err(_) => return "[unreadable]".to_string(),
        }
    }

    // A proxy may return plain text or HTML instead of GitHub's JSON.
    let mut message = match serde_json::from_slice::<GitHubError>(&body) {
        Ok(error) => error.message,
        Err(_) => String::from_utf8_lossy(&body).into_owned(),
    };
    if message.len() > ERROR_MESSAGE_BYTES {
        message.truncate(message.floor_char_boundary(ERROR_MESSAGE_BYTES));
        message.push_str(" [truncated]");
    }
    message
}

#[derive(Deserialize)]
struct GitHubError {
    message: String,
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    html_url: String,
    draft: bool,
    prerelease: bool,
}

fn release_version(tag: &str) -> Result<Version, String> {
    tag.strip_prefix('v')
        .and_then(|version| Version::parse(version).ok())
        .ok_or_else(|| format!("GitHub named an unexpected Caffold release: {tag}"))
}

#[cfg(test)]
mod tests {
    use std::{fs, io};

    use axum::{
        Router,
        http::{self, HeaderMap, StatusCode},
        routing::get,
    };
    use futures_util::stream;
    use reqwest::Body;
    use tempfile::NamedTempFile;
    use tracing::subscriber::{DefaultGuard, set_default};

    use super::*;

    /// The fields `api.github.com` answered with for v0.18.2 on 2026-10-04,
    /// without the assets and author.
    const LATEST: &str = r#"{"tag_name":"v0.18.2","html_url":"https://github.com/panarch/caffold/releases/tag/v0.18.2","draft":false,"prerelease":false,"name":"v0.18.2"}"#;

    async fn github(status: StatusCode, body: &'static str) -> String {
        let app = Router::new().fallback(move || async move {
            (status, [("content-type", "application/json")], body)
        });
        serve(app).await
    }

    async fn serve(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        format!("http://{address}/repos/caffold/caffold/releases/latest")
    }

    #[tokio::test]
    async fn reads_the_newest_stable_release() {
        let url = github(StatusCode::OK, LATEST).await;

        assert_eq!(
            fetch_from(&Client::new(), &url, Some("startup")).await,
            Ok(LatestRelease {
                version: Version::new(0, 18, 2),
                url: "https://github.com/panarch/caffold/releases/tag/v0.18.2".to_string(),
            })
        );
    }

    #[tokio::test]
    async fn names_itself_to_github() {
        let app = Router::new().fallback(get(|headers: HeaderMap| async move {
            let header = |name: &str| {
                headers
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or_default()
                    .to_string()
            };

            let expected = (
                "application/vnd.github+json".to_string(),
                concat!("Caffold/", env!("CARGO_PKG_VERSION")).to_string(),
                "2022-11-28".to_string(),
            );
            let actual = (
                header("accept"),
                header("user-agent"),
                header("x-github-api-version"),
            );
            if actual == expected {
                (StatusCode::OK, LATEST)
            } else {
                (StatusCode::FORBIDDEN, "{}")
            }
        }));
        let url = serve(app).await;

        assert!(
            fetch_from(&Client::new(), &url, Some("startup"))
                .await
                .is_ok()
        );
    }

    #[tokio::test]
    async fn explains_an_answer_that_did_not_name_a_stable_release() {
        // If this 403 emits the first warning without a subscriber, tracing can
        // cache the callsite as disabled for the parallel log tests too.
        let _capture = capture_log();

        for (status, body, expected) in [
            (
                StatusCode::FORBIDDEN,
                "{}",
                "GitHub answered HTTP 403 Forbidden.",
            ),
            (
                StatusCode::OK,
                r#"{"name":"v0.18.2"}"#,
                "GitHub sent a release Caffold could not read",
            ),
            (
                StatusCode::OK,
                r#"{"tag_name":"v0.19.0","html_url":"https://example.test","draft":true,"prerelease":false}"#,
                "GitHub named a draft or pre-release as the latest Caffold: v0.19.0",
            ),
            (
                StatusCode::OK,
                r#"{"tag_name":"v0.19.0-rc.1","html_url":"https://example.test","draft":false,"prerelease":true}"#,
                "GitHub named a draft or pre-release as the latest Caffold: v0.19.0-rc.1",
            ),
            (
                StatusCode::OK,
                r#"{"tag_name":"next","html_url":"https://example.test","draft":false,"prerelease":false}"#,
                "GitHub named an unexpected Caffold release: next",
            ),
        ] {
            let url = github(status, body).await;

            let problem = fetch_from(&Client::new(), &url, Some("manual"))
                .await
                .unwrap_err();

            assert!(problem.to_string().starts_with(expected), "{problem}");
        }
    }

    #[tokio::test]
    async fn explains_github_it_could_not_reach() {
        let problem = fetch_from(&Client::new(), "http://127.0.0.1:9/", Some("startup"))
            .await
            .unwrap_err();

        assert!(
            problem
                .to_string()
                .starts_with("Caffold could not reach GitHub"),
            "{problem}"
        );
    }

    #[tokio::test]
    async fn keeps_github_details_in_the_server_log_only() {
        let app = Router::new().fallback(get(|| async {
            (
                StatusCode::FORBIDDEN,
                [
                    ("x-ratelimit-limit", "60"),
                    ("x-ratelimit-remaining", "0"),
                    ("x-ratelimit-used", "60"),
                    ("x-ratelimit-reset", "1798129000"),
                    ("x-ratelimit-resource", "core"),
                    ("retry-after", "45"),
                    ("set-cookie", "unrelated-cookie"),
                ],
                r#"{"message":"Unrecognized reason\nsecond line","extra":"unrelated-field"}"#,
            )
        }));
        let url = serve(app).await;
        let (log, _guard) = capture_log();

        let problem = fetch_from(&Client::new(), &url, Some("manual"))
            .await
            .unwrap_err();
        assert_eq!(problem.to_string(), "GitHub answered HTTP 403 Forbidden.");

        let logged = fs::read_to_string(log.path()).unwrap();
        assert_eq!(logged.lines().count(), 1);
        for field in [
            "requested_at=",
            r#"trigger="manual""#,
            "status=403",
            r#"x-ratelimit-limit="60""#,
            r#"x-ratelimit-remaining="0""#,
            r#"x-ratelimit-used="60""#,
            r#"x-ratelimit-reset="1798129000""#,
            r#"x-ratelimit-resource="core""#,
            r#"retry-after="45""#,
            r#"github_message="Unrecognized reason\nsecond line""#,
        ] {
            assert!(logged.contains(field), "{field} missing in {logged}");
        }
        assert!(!logged.contains("unrelated"));
    }

    #[tokio::test]
    async fn keeps_the_linux_update_worker_output_free_of_server_diagnostics() {
        let url = github(StatusCode::FORBIDDEN, r#"{"message":"not for the caller"}"#).await;
        let (log, _guard) = capture_log();

        let problem = fetch_from(&Client::new(), &url, None).await.unwrap_err();
        assert_eq!(problem.to_string(), "GitHub answered HTTP 403 Forbidden.");
        assert!(fs::read(log.path()).unwrap().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn logs_the_status_when_the_error_body_stalls() {
        let response = http::Response::builder()
            .status(StatusCode::TOO_MANY_REQUESTS)
            .body(Body::wrap_stream(stream::pending::<io::Result<Vec<u8>>>()))
            .unwrap();
        let (log, _guard) = capture_log();

        server_error(response.into(), "startup", Utc::now()).await;

        let logged = fs::read_to_string(log.path()).unwrap();
        assert!(logged.contains("status=429"));
        assert!(logged.contains("[timed out]"));
    }

    fn capture_log() -> (NamedTempFile, DefaultGuard) {
        let log = NamedTempFile::new().unwrap();
        let subscriber = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::WARN)
            .with_ansi(false)
            .with_writer(log.reopen().unwrap())
            .finish();
        (log, set_default(subscriber))
    }

    #[test]
    fn a_primary_limit_waits_for_both_deadlines() {
        let now = DateTime::from_timestamp(1_798_701_729, 0).unwrap();
        let status = StatusCode::FORBIDDEN;
        let mut headers = HeaderMap::new();
        headers.insert("x-ratelimit-remaining", "0".parse().unwrap());
        headers.insert("x-ratelimit-reset", "1798702849".parse().unwrap());
        headers.insert("retry-after", "30".parse().unwrap());
        assert_eq!(
            http_error(status, &headers, "", now),
            ReleaseError::RateLimited {
                status,
                retry_at: DateTime::from_timestamp(1_798_702_849, 0)
            }
        );

        headers.insert("retry-after", "1200".parse().unwrap());
        assert_eq!(
            http_error(status, &headers, "", now),
            ReleaseError::RateLimited {
                status,
                retry_at: Some(now + Duration::from_secs(1200))
            }
        );
    }

    #[test]
    fn a_secondary_limit_ignores_the_reset_of_a_quota_with_capacity() {
        let now = DateTime::from_timestamp(1_798_701_729, 0).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("x-ratelimit-remaining", "30".parse().unwrap());
        headers.insert("x-ratelimit-reset", "1798702849".parse().unwrap());
        let status = StatusCode::FORBIDDEN;
        assert!(matches!(
            http_error(status, &headers, "Access denied", now),
            ReleaseError::Other(_)
        ));
        assert_eq!(
            http_error(status, &headers, "Secondary rate limit exceeded", now),
            ReleaseError::RateLimited {
                status,
                retry_at: None
            }
        );

        headers.insert("retry-after", "10".parse().unwrap());
        assert_eq!(
            http_error(status, &headers, "", now),
            ReleaseError::RateLimited {
                status,
                retry_at: Some(now + Duration::from_secs(10))
            }
        );
        assert!(matches!(
            http_error(StatusCode::BAD_GATEWAY, &headers, "", now),
            ReleaseError::Other(_)
        ));
    }

    #[test]
    fn missing_or_malformed_deadlines_use_the_local_backoff() {
        let mut headers = HeaderMap::new();
        headers.insert("retry-after", "invalid".parse().unwrap());
        let status = StatusCode::TOO_MANY_REQUESTS;
        assert_eq!(
            http_error(status, &headers, "", Utc::now()),
            ReleaseError::RateLimited {
                status,
                retry_at: None
            }
        );

        headers.insert("x-ratelimit-remaining", "0".parse().unwrap());
        headers.insert("x-ratelimit-reset", "1".parse().unwrap());
        let status = StatusCode::FORBIDDEN;
        assert_eq!(
            http_error(status, &headers, "", Utc::now()),
            ReleaseError::RateLimited {
                status,
                retry_at: None
            }
        );
    }

    #[tokio::test]
    async fn handles_an_interrupted_error_body() {
        let broken = stream::iter([Err::<Vec<u8>, _>(io::Error::other("interrupted"))]);
        let mut response = http::Response::new(Body::wrap_stream(broken)).into();
        assert_eq!(error_message(&mut response).await, "[unreadable]");
    }

    #[tokio::test]
    async fn keeps_a_message_of_exactly_one_kibibyte() {
        let text = "a".repeat(1024);
        let json = serde_json::json!({"message": text}).to_string();
        let mut response = http::Response::new(json).into();
        assert_eq!(error_message(&mut response).await, text);
    }

    #[tokio::test]
    async fn truncates_before_a_multibyte_character_across_chunks() {
        let prefix = "a".repeat(1023);
        let json = serde_json::json!({"message": format!("{prefix}끝")}).to_string();
        let (start, end) = json.as_bytes().split_at(json.find('끝').unwrap() + 1);
        let chunks = stream::iter([Ok::<_, io::Error>(start.to_vec()), Ok(end.to_vec())]);
        let mut response = http::Response::new(Body::wrap_stream(chunks)).into();
        assert_eq!(
            error_message(&mut response).await,
            format!("{prefix} [truncated]")
        );
    }

    #[tokio::test]
    async fn stops_reading_a_large_proxy_error_page() {
        let page = "<html>".repeat(ERROR_BODY_BYTES);
        let chunks = stream::iter([
            Ok(page.clone()),
            Err(io::Error::other("should not read past the limit")),
        ]);
        let mut response = http::Response::new(Body::wrap_stream(chunks)).into();
        assert_eq!(
            error_message(&mut response).await,
            format!("{} [truncated]", &page[..1024])
        );
    }
}
