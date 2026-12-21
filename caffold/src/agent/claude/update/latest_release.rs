use std::time::Duration;

use reqwest::Client;
use semver::Version;

use super::Channel;

/// Where Claude Code's native installer reads each channel's newest release
/// from, one plain-text version per channel.
const RELEASES: &str = "https://downloads.claude.ai/claude-code-releases";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

/// The newest Claude Code on `channel`, or why Caffold could not learn it.
pub(super) async fn fetch(channel: Channel) -> Result<Version, String> {
    fetch_from(&Client::new(), &format!("{RELEASES}/{}", channel.name())).await
}

async fn fetch_from(client: &Client, url: &str) -> Result<Version, String> {
    let response = client
        .get(url)
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await
        .map_err(|error| {
            format!("Caffold could not reach the Claude Code release channel: {error}")
        })?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!(
            "The Claude Code release channel answered HTTP {status}."
        ));
    }
    let body = response.text().await.map_err(|error| {
        format!("Caffold could not read the Claude Code release channel: {error}")
    })?;
    let named = body.trim();
    Version::parse(named).map_err(|_| {
        format!("The Claude Code release channel named an unexpected release: {named}")
    })
}

#[cfg(test)]
mod tests {
    use axum::{Router, http::StatusCode};

    use super::*;

    async fn channel(status: StatusCode, body: &'static str) -> String {
        let app = Router::new()
            .fallback(move || async move { (status, [("content-type", "text/plain")], body) });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        format!("http://{address}/claude-code-releases/latest")
    }

    #[tokio::test]
    async fn explains_a_channel_it_could_not_reach() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        drop(listener);

        let problem = fetch_from(&Client::new(), &url).await.unwrap_err();

        assert!(
            problem.starts_with("Caffold could not reach the Claude Code release channel"),
            "{problem}"
        );
    }

    #[tokio::test]
    async fn explains_a_channel_that_did_not_name_a_release() {
        for (status, body, expected) in [
            (
                StatusCode::NOT_FOUND,
                "",
                "The Claude Code release channel answered HTTP 404 Not Found.",
            ),
            (
                StatusCode::OK,
                "<html>maintenance</html>",
                "The Claude Code release channel named an unexpected release: <html>maintenance</html>",
            ),
        ] {
            let url = channel(status, body).await;

            assert_eq!(
                fetch_from(&Client::new(), &url).await,
                Err(expected.to_string())
            );
        }
    }

    #[tokio::test]
    async fn reads_the_newest_release_from_the_channel() {
        // What `downloads.claude.ai` answered on 2026-12-21, newline and all.
        let url = channel(StatusCode::OK, "2.1.353\n").await;

        assert_eq!(
            fetch_from(&Client::new(), &url).await,
            Ok(Version::parse("2.1.353").unwrap())
        );
    }
}
