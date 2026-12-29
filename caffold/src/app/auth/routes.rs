use axum::{
    Extension, Json, Router,
    body::{Body, HttpBody},
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::json;
use subtle::ConstantTimeEq;

use super::{
    BrowserAuth, Hash, Issuer, PAIR_LIFETIME, TOKEN_LIFETIME, VerifiedDevice, audit::History,
    digest, now, storage,
};
use crate::app::{origin::same_origin_host, user_agent::browser_name};

impl BrowserAuth {
    pub(in crate::app) fn wrap(&self, routes: Router) -> Router {
        let devices = Router::new()
            .route("/api/auth/devices", get(list))
            .route("/api/auth/devices/{id}", patch(rename).delete(revoke))
            .route("/api/auth/events", get(events))
            .layer(DefaultBodyLimit::max(1024))
            .with_state(self.clone());

        self.protect(routes.merge(devices)).merge(
            Router::new()
                .route("/api/auth/pairing-keys", post(issue))
                .route("/api/auth/pair", post(redeem))
                .route("/api/auth/activity", post(activity))
                .layer(DefaultBodyLimit::max(1024))
                .with_state(self.clone()),
        )
    }

    pub(in crate::app) fn protect(&self, routes: Router) -> Router {
        routes.layer(middleware::from_fn_with_state(self.clone(), authenticate))
    }

    pub(in crate::app) fn check(
        &self,
        method: &Method,
        headers: &HeaderMap,
    ) -> Result<VerifiedDevice, StatusCode> {
        if !matches!(*method, Method::GET | Method::HEAD) {
            mutation(headers)?;
        } else if (headers.contains_key(header::UPGRADE) || headers.contains_key(header::ORIGIN))
            && !same_origin(headers)
            || single(headers, "sec-fetch-site") == Some("cross-site")
        {
            return Err(StatusCode::FORBIDDEN);
        }

        let token = self.token(headers).ok_or(StatusCode::UNAUTHORIZED)?;
        let mut store = self.lock();
        let time = now();

        let Some(device) = store.verify(token, time) else {
            store.failed_authentication(time);
            return Err(StatusCode::UNAUTHORIZED);
        };

        Ok(device)
    }

    fn token(&self, headers: &HeaderMap) -> Option<Hash> {
        let mut tokens = headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|line| line.split(';'))
            .filter_map(|item| item.trim().split_once('='))
            .filter(|(name, _)| *name == self.cookie);

        let (_, value) = tokens.next()?;
        (tokens.next().is_none() && value.len() == 43).then(|| digest(value))
    }

    fn respond(&self, headers: &HeaderMap, token: String) -> Response {
        // mutation() permits plain HTTP only on loopback. WebKit won't return
        // a Secure cookie there.
        let secure = if headers[header::ORIGIN].as_bytes().starts_with(b"http://") {
            ""
        } else {
            " Secure;"
        };

        let cookie = format!(
            "{}={token}; HttpOnly;{secure} SameSite=Strict; Path=/; Max-Age={}",
            self.cookie, TOKEN_LIFETIME
        );

        (StatusCode::NO_CONTENT, [(header::SET_COOKIE, cookie)]).into_response()
    }
}

pub(in crate::app) async fn response_policy(request: Request, next: Next) -> Response {
    let protected_data = request.uri().path().starts_with("/api/");
    let mut response = next.run(request).await;

    if protected_data {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }

    let headers = response.headers_mut();
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_FRAME_OPTIONS,
        HeaderValue::from_static("SAMEORIGIN"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );

    response
}

async fn authenticate(
    State(auth): State<BrowserAuth>,
    mut request: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    let device = auth.check(request.method(), request.headers())?;
    request.extensions_mut().insert(device.clone());

    let response = next.run(request).await;

    // SSE and downloads stop at revocation. Upgraded sockets own their own
    // copy of the same receiver beyond the lifetime of the response body.
    if response.body().size_hint().exact().is_some() {
        return Ok(response);
    }

    Ok(response.map(|body| {
        let stream = body.into_data_stream().take_until(device.closed());
        Body::from_stream(stream)
    }))
}

async fn list(
    State(auth): State<BrowserAuth>,
    Extension(actor): Extension<VerifiedDevice>,
) -> Result<Json<Vec<serde_json::Value>>, StatusCode> {
    let mut store = auth.lock();
    store.expire(now()).map_err(storage)?;

    Ok(Json(
        store
            .devices
            .iter()
            .map(|device| {
                json!({
                    "id": device.id,
                    "alias": device.alias,
                    "browser": device.browser,
                    "ipad": device.ipad,
                    "registeredAt": device.registered_at,
                    "lastUsedAt": device.last_used_at,
                    "issuer": device.issuer.label(),
                    "isCurrent": device.id == actor.id,
                })
            })
            .collect(),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    alias: String,
}

async fn rename(
    State(auth): State<BrowserAuth>,
    Extension(actor): Extension<VerifiedDevice>,
    Path(id): Path<String>,
    Json(input): Json<Rename>,
) -> Result<StatusCode, StatusCode> {
    let alias = input.alias.trim();
    if alias.chars().count() > 80 || alias.chars().any(char::is_control) {
        return Err(StatusCode::BAD_REQUEST);
    }

    let mut store = auth.lock();
    store.expire(now()).map_err(storage)?;
    if actor.connection.has_changed().is_err() {
        return Err(StatusCode::UNAUTHORIZED);
    }

    let mut devices = store.devices.clone();
    let device = devices
        .iter_mut()
        .find(|d| d.id == id)
        .ok_or(StatusCode::NOT_FOUND)?;
    device.alias = alias.to_owned();

    store.save(devices).map_err(storage)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn revoke(
    State(auth): State<BrowserAuth>,
    Extension(actor): Extension<VerifiedDevice>,
    Path(id): Path<String>,
) -> Result<StatusCode, StatusCode> {
    let mut store = auth.lock();
    let time = now();
    store.expire(time).map_err(storage)?;
    store.revoke(&actor, &id, time)?;

    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Page {
    before: Option<u64>,
}

async fn events(
    State(auth): State<BrowserAuth>,
    Query(page): Query<Page>,
) -> Result<Json<History>, StatusCode> {
    auth.lock()
        .audit
        .history(page.before)
        .map(Json)
        .map_err(storage)
}

async fn issue(
    State(auth): State<BrowserAuth>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let mut store = auth.lock();
    let time = now();
    store.expire(time).map_err(storage)?;

    let issuer = if let Some(host) = single(&headers, "x-caffold-host") {
        if headers.contains_key(header::ORIGIN) || !bool::from(store.host.ct_eq(&digest(host))) {
            store.failed_authentication(time);
            return Err(StatusCode::UNAUTHORIZED);
        }
        Issuer::Host
    } else {
        mutation(&headers)?;
        let token = auth.token(&headers).ok_or(StatusCode::UNAUTHORIZED)?;
        let device = store.verify(token, time).ok_or(StatusCode::UNAUTHORIZED)?;
        Issuer::Device(device.id)
    };

    let key = store.issue(issuer, time).map_err(storage)?;
    Ok(Json(json!({
        "key": key,
        "expiresAt": time + PAIR_LIFETIME,
        "now": time,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    key: String,
}

async fn redeem(
    State(auth): State<BrowserAuth>,
    headers: HeaderMap,
    Json(input): Json<Pair>,
) -> Result<Response, StatusCode> {
    mutation(&headers)?;

    let token = auth.lock().redeem(
        &input.key,
        browser_name(&headers),
        single(&headers, "x-caffold-ipad") == Some("1"),
        now(),
    )?;

    if auth.registrations.try_send(()).is_err() {
        tracing::warn!("Device registration notification unavailable");
    }

    Ok(auth.respond(&headers, token))
}

async fn activity(
    State(auth): State<BrowserAuth>,
    headers: HeaderMap,
) -> Result<Response, StatusCode> {
    mutation(&headers)?;
    let token = auth.token(&headers).ok_or(StatusCode::UNAUTHORIZED)?;

    let rotated = auth.lock().record_use(
        token,
        browser_name(&headers),
        single(&headers, "x-caffold-ipad") == Some("1"),
        now(),
    )?;

    Ok(match rotated {
        Some(next) => auth.respond(&headers, next),
        None => StatusCode::NO_CONTENT.into_response(),
    })
}

fn mutation(headers: &HeaderMap) -> Result<(), StatusCode> {
    if same_origin(headers) && single(headers, "x-caffold") == Some("1") {
        Ok(())
    } else {
        Err(StatusCode::FORBIDDEN)
    }
}

fn same_origin(headers: &HeaderMap) -> bool {
    let Some(origin) = single(headers, "origin") else {
        return false;
    };
    let Some(host) = single(headers, "host") else {
        return false;
    };

    let local = host
        .parse::<axum::http::uri::Authority>()
        .is_ok_and(|a| matches!(a.host(), "127.0.0.1" | "localhost" | "[::1]"));

    (origin.starts_with("https://") || (local && origin.starts_with("http://")))
        && same_origin_host(origin, host)
}

fn single<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
    let mut all = headers.get_all(key).iter();
    let value = all.next()?.to_str().ok()?;
    all.next().is_none().then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::auth::DAY;
    use axum::body::to_bytes;
    use futures_util::FutureExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn pairing_sets_one_host_cookie_and_revocation_ends_the_open_stream() {
        let directory = tempfile::tempdir().unwrap();
        let (auth, mut registrations) = BrowserAuth::open(directory.path(), 5178).unwrap();
        let app = auth.wrap(Router::new().route(
            "/stream",
            get(|| async {
                Body::from_stream(futures_util::stream::pending::<
                    Result<String, std::io::Error>,
                >())
            }),
        ));

        let host = std::fs::read_to_string(directory.path().join("auth/host.key")).unwrap();
        let issue = |secret: &str| {
            Request::post("/api/auth/pairing-keys")
                .header("x-caffold-host", secret)
                .body(Body::empty())
                .unwrap()
        };

        assert_eq!(
            app.clone()
                .oneshot(issue("invalid"))
                .await
                .unwrap()
                .status(),
            401
        );

        for (protocol, authority) in [("https", "example.test"), ("http", "127.0.0.1:5178")] {
            let issued = app
                .clone()
                .oneshot(issue(host.lines().nth(1).unwrap()))
                .await
                .unwrap();
            assert_eq!(issued.status(), 200);
            let key = json_body(issued).await["key"].clone();

            let pair = |scheme: &str| {
                Request::post("/api/auth/pair")
                    .header("origin", format!("{scheme}://{authority}"))
                    .header("host", authority)
                    .header("x-caffold", "1")
                    .header("content-type", "application/json")
                    .body(Body::from(json!({"key": key}).to_string()))
                    .unwrap()
            };

            if protocol == "https" {
                assert_eq!(
                    app.clone().oneshot(pair("http")).await.unwrap().status(),
                    403
                );
            }

            let response = app.clone().oneshot(pair(protocol)).await.unwrap();
            assert_eq!(response.status(), 204);
            registrations.try_recv().unwrap();

            let field = response.headers()[header::SET_COOKIE].to_str().unwrap();
            assert_eq!(field.contains("; Secure;"), protocol == "https");
            assert!(field.contains("; HttpOnly;") && field.contains("; SameSite=Strict; Path=/;"));
            assert!(field.ends_with("Max-Age=2592000"));
            assert!(!field.contains("Domain="));
            let cookie = field.split(';').next().unwrap();

            assert_eq!(
                app.clone().oneshot(pair(protocol)).await.unwrap().status(),
                401
            );
            assert!(registrations.try_recv().is_err());

            let call = |method, path: &str, body| {
                Request::builder()
                    .method(method)
                    .uri(path)
                    .header("origin", format!("{protocol}://{authority}"))
                    .header("host", authority)
                    .header("cookie", cookie)
                    .header("x-caffold", "1")
                    .header("content-type", "application/json")
                    .body(body)
                    .unwrap()
            };

            let list = || call(Method::GET, "/api/auth/devices", Body::empty());
            let devices = json_body(app.clone().oneshot(list()).await.unwrap()).await;
            let device = &devices[0];
            assert_eq!(device["isCurrent"], true);
            assert_eq!(device["issuer"], "host");
            assert!(device.get("tokenHash").is_none());

            let path = format!("/api/auth/devices/{}", device["id"].as_str().unwrap());
            for (alias, status) in [("A".repeat(81), 400), (" Work ".into(), 204)] {
                let request = call(
                    Method::PATCH,
                    &path,
                    Body::from(json!({"alias": alias}).to_string()),
                );
                assert_eq!(app.clone().oneshot(request).await.unwrap().status(), status);
            }

            let devices = json_body(app.clone().oneshot(list()).await.unwrap()).await;
            assert_eq!(devices[0]["alias"], "Work");

            let activity = call(Method::POST, "/api/auth/activity", Body::empty());
            assert_eq!(app.clone().oneshot(activity).await.unwrap().status(), 204);

            let events = call(Method::GET, "/api/auth/events", Body::empty());
            let history = json_body(app.clone().oneshot(events).await.unwrap()).await;
            assert!(history["lines"].as_array().unwrap().len() >= 3);

            let stream = call(Method::GET, "/stream", Body::empty());
            let response = app.clone().oneshot(stream).await.unwrap();
            assert_eq!(response.status(), 200);
            let mut body = response.into_body().into_data_stream();
            assert!(body.next().now_or_never().is_none());

            let revoke = call(Method::DELETE, &path, Body::empty());
            assert_eq!(app.clone().oneshot(revoke).await.unwrap().status(), 204);
            assert!(matches!(body.next().now_or_never(), Some(None)));
            assert_eq!(app.clone().oneshot(list()).await.unwrap().status(), 401);
        }
    }

    #[tokio::test]
    async fn two_tabs_presenting_the_same_due_cookie_receive_only_one_replacement() {
        let directory = tempfile::tempdir().unwrap();
        let (auth, _) = BrowserAuth::open(directory.path(), 5178).unwrap();
        let app = auth.wrap(Router::new());
        let cookie = auth.test_cookie();
        auth.lock().devices[0].issued_at -= DAY;

        let activity = || {
            Request::post("/api/auth/activity")
                .header("host", "example.test")
                .header("origin", "https://example.test")
                .header("x-caffold", "1")
                .header("x-caffold-ipad", "1")
                .header(header::USER_AGENT, "Mac OS Safari")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap()
        };

        let (a, b) = tokio::join!(
            app.clone().oneshot(activity()),
            app.clone().oneshot(activity())
        );
        let mut responses = [a.unwrap(), b.unwrap()];
        responses.sort_by_key(Response::status);
        let [issued, rejected] = responses;
        assert_eq!(issued.status(), 204);
        assert_eq!(rejected.status(), 401);
        assert!(!rejected.headers().contains_key(header::SET_COOKIE));

        let field = issued.headers()[header::SET_COOKIE].to_str().unwrap();
        let replacement = field.split(';').next().unwrap();
        let list = Request::get("/api/auth/devices")
            .header(header::COOKIE, replacement)
            .body(Body::empty())
            .unwrap();
        let devices = json_body(app.oneshot(list).await.unwrap()).await;
        assert_eq!(devices[0]["ipad"], true);
        assert_eq!(devices[0]["browser"], "Mac OS Safari");
    }

    async fn json_body(response: Response) -> serde_json::Value {
        let bytes = to_bytes(response.into_body(), 16384).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }
}
