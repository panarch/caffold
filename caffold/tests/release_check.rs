//! Exercise the real server's startup and manual release checks against loopback.
mod support;

use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use axum::{Router, http::StatusCode, routing::get};
use chrono::{DateTime, Utc};
use serde_json::json;
use support::Backend;
use tokio::net::TcpListener;

#[tokio::test]
async fn ordinary_test_servers_check_only_the_closed_local_port() {
    let server = Backend::start().await;
    let status = server.get("/api/caffold/update").await.unwrap();
    assert!(
        status["releaseError"]
            .as_str()
            .unwrap()
            .contains("127.0.0.1:9")
    );
    assert!(status.get("releaseRetryAt").is_none());
}

#[tokio::test]
async fn startup_and_manual_checks_observe_the_same_limit_across_replacement() {
    let requests = Arc::new(AtomicUsize::new(0));
    let count = requests.clone();
    let github = Router::new().route(
        "/latest",
        get(move || {
            count.fetch_add(1, Ordering::SeqCst);
            async {
                (
                    StatusCode::FORBIDDEN,
                    [("retry-after", "600")],
                    "private details",
                )
            }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/latest", listener.local_addr().unwrap());
    let fixture = tokio::spawn(async move { axum::serve(listener, github).await.unwrap() });

    let mut server = Backend::start_with_environment(&[("CAFFOLD_LATEST_RELEASE_URL", &url)]).await;
    let status = server.get("/api/caffold/update").await.unwrap();
    assert_eq!(
        status["releaseError"],
        "GitHub answered HTTP 403 Forbidden."
    );
    let retry = DateTime::parse_from_rfc3339(status["releaseRetryAt"].as_str().unwrap()).unwrap();
    assert!(retry > Utc::now());
    assert_eq!(requests.load(Ordering::SeqCst), 1);

    server.replace().await;
    assert_eq!(server.get("/api/caffold/update").await.unwrap(), status);
    assert_eq!(
        server
            .post("/api/caffold/update/check", json!({}))
            .await
            .unwrap(),
        status
    );
    assert_eq!(requests.load(Ordering::SeqCst), 1);
    fixture.abort();
}
