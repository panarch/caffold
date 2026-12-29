//! Browser settings through the public Caffold router and its data directory.
use anyhow::Result;
use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use caffold::fs::RootedFs;
use serde_json::{Value, json};
use tower::ServiceExt;

#[tokio::test]
async fn browser_rules_reject_cross_origin_writes() -> Result<()> {
    let data = tempfile::tempdir()?;
    let app = registered_browser(data.path()).await?;

    let refused = app
        .clone()
        .oneshot(rules_request("https://other.test"))
        .await?;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);

    let settings = app
        .oneshot(Request::get("/api/browser-use").body(Body::empty())?)
        .await?;
    let before: Value = serde_json::from_slice(&to_bytes(settings.into_body(), 8192).await?)?;
    assert_eq!(before["extraRules"], "");

    Ok(())
}

#[tokio::test]
async fn browser_rules_survive_reopening_the_same_data_directory() -> Result<()> {
    let data = tempfile::tempdir()?;
    let app = registered_browser(data.path()).await?;

    let saved = app.oneshot(rules_request("https://caffold.test")).await?;
    assert_eq!(saved.status(), StatusCode::OK);

    let reopened = registered_browser(data.path()).await?;
    let settings = reopened
        .oneshot(Request::get("/api/browser-use").body(Body::empty())?)
        .await?;
    let after: Value = serde_json::from_slice(&to_bytes(settings.into_body(), 8192).await?)?;
    assert_eq!(after["extraRules"], "Use a desktop viewport.");
    Ok(())
}

#[tokio::test]
#[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
async fn public_cli_readiness_starts_a_browser_and_retains_the_checked_version() -> Result<()> {
    let data = tempfile::tempdir()?;
    let app = registered_browser(data.path()).await?;

    let check = Request::post("/api/browser-use/check")
        .header("host", "caffold.test")
        .header("origin", "https://caffold.test")
        .body(Body::empty())?;
    let checked = app.clone().oneshot(check).await?;
    assert_eq!(checked.status(), StatusCode::OK);

    let report: Value = serde_json::from_slice(&to_bytes(checked.into_body(), 8192).await?)?;
    assert_eq!(report["state"], "ready");
    assert!(
        report["version"]
            .as_str()
            .is_some_and(|version| !version.is_empty())
    );

    let settings = app
        .oneshot(Request::get("/api/browser-use").body(Body::empty())?)
        .await?;
    let settings: Value = serde_json::from_slice(&to_bytes(settings.into_body(), 8192).await?)?;
    assert_eq!(settings["readiness"], report);
    Ok(())
}

fn rules_request(origin: &str) -> Request<Body> {
    Request::put("/api/browser-use/rules")
        .header("host", "caffold.test")
        .header("origin", origin)
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "extraRules": "Use a desktop viewport." }).to_string(),
        ))
        .unwrap()
}

async fn registered_browser(root: &std::path::Path) -> Result<axum::Router> {
    let router = caffold::app::router(RootedFs::new(root)?)?;
    let host = std::fs::read_to_string(root.join(".caffold-test/auth/host.key"))?;

    let issue = Request::post("/api/auth/pairing-keys")
        .header("x-caffold-host", host.lines().nth(1).unwrap())
        .body(Body::empty())?;
    let response = router.clone().oneshot(issue).await?;
    let issued: Value = serde_json::from_slice(&to_bytes(response.into_body(), 1024).await?)?;

    let pair = Request::post("/api/auth/pair")
        .header("host", "caffold.test")
        .header("origin", "https://caffold.test")
        .header("x-caffold", "1")
        .header("content-type", "application/json")
        .body(Body::from(json!({ "key": issued["key"] }).to_string()))?;
    let response = router.clone().oneshot(pair).await?;

    let cookie = response.headers()["set-cookie"]
        .to_str()?
        .split(';')
        .next()
        .unwrap()
        .parse::<axum::http::HeaderValue>()?;

    Ok(router.layer(axum::middleware::map_request(
        move |mut req: Request<Body>| {
            let cookie = cookie.clone();
            async move {
                req.headers_mut().insert("cookie", cookie);
                req.headers_mut().insert("x-caffold", "1".parse().unwrap());
                req
            }
        },
    )))
}
