use std::sync::Arc;

use axum::{
    Json, Router,
    body::Body,
    extract::{Path as AxumPath, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header},
    middleware::{Next, from_fn_with_state},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value as JsonValue;
use sha2::{Digest, Sha256};

use super::{auth::BrowserAuth, error::ApiError, etag};
use crate::{
    fs::{MAX_FILE_BYTES, RootedFs},
    server_settings::{
        DisplayLocale, DisplayLocaleChange, ServerIcon, ServerSettings, ServerSettingsError,
        ServerSettingsStore,
    },
    static_assets,
};

mod foreground_recovery_diagnostics;
mod server_icon;

pub(super) fn router(
    fs: Arc<RootedFs>,
    server_settings: Arc<ServerSettingsStore>,
    initial_path: String,
    home_path: Option<String>,
) -> Router {
    let state = ShellState {
        fs,
        server_settings,
        initial_path,
        home_path,
    };
    Router::new()
        .route(
            "/api/auth/session",
            get(|| async { StatusCode::NO_CONTENT }),
        )
        .route("/api/server/bootstrap", get(health))
        .route(
            "/api/diagnostics/foreground-recovery",
            post(foreground_recovery_diagnostics::record_diagnostics),
        )
        .route(
            "/api/server/settings",
            get(get_server_settings).patch(update_server_settings),
        )
        .route("/assets/manifest.webmanifest", get(manifest))
        .route("/assets/{*path}", get(asset))
        .route("/icons/{icon}/{file}", get(server_icon_file))
        .with_state(state)
}

pub(super) fn entry_router(
    auth: &BrowserAuth,
    settings: Arc<ServerSettingsStore>,
    preview_available: bool,
) -> Router {
    // The browser parses one document. Only the known navigation paths
    // can fall back to the generic registration screen on a missing session.
    navigation(settings)
        .route_layer(from_fn_with_state(auth.clone(), entry))
        .route("/service-worker.js", get(service_worker))
        .route(
            "/assets/icons/caffold.png",
            get(|headers: HeaderMap| async move {
                asset(AxumPath("icons/caffold.png".into()), headers).await
            }),
        )
        .route(
            "/api/health",
            get(move || async move {
                Json(serde_json::json!({
                    "status": "ok",
                    "version": env!("CARGO_PKG_VERSION"),
                    "buildId": env!("CAFFOLD_BUILD_ID"),
                    "previewAvailable": preview_available,
                }))
            }),
        )
}

fn navigation(settings: Arc<ServerSettingsStore>) -> Router {
    Router::new()
        .route("/", get(index))
        .route("/notes", get(index))
        .route("/notes/{*path}", get(index))
        .route("/settings", get(index))
        .route("/settings/{*path}", get(index))
        .route("/bots", get(index))
        .route("/bots/{*path}", get(index))
        .route("/workspaces/{*path}", get(index))
        .route("/tasks", get(index))
        .route("/tasks/{*path}", get(index))
        .with_state(settings)
}

async fn entry(State(auth): State<BrowserAuth>, request: Request, next: Next) -> Response {
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }

    if auth.check(request.method(), request.headers()).is_ok() {
        return next.run(request).await;
    }

    Html(
        include_str!("../../../frontend/entry.html").replace(
            "{{ENTRY_COPY}}",
            include_str!(concat!(env!("OUT_DIR"), "/frontend/entry.locale.js"))
                .split("//# sourceMappingURL")
                .next()
                .unwrap(),
        ),
    )
    .into_response()
}

const SERVICE_WORKER_CACHE_NAME_PLACEHOLDER: &str = "\"caffold-shell-__CAFFOLD_BUILD_ID__\"";

#[derive(Clone)]
struct ShellState {
    fs: Arc<RootedFs>,
    server_settings: Arc<ServerSettingsStore>,
    initial_path: String,
    home_path: Option<String>,
}

/// The settings to change. A field left out keeps its value.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateServerSettingsRequest {
    display_locale: Option<String>,
    initial_display_locale: Option<String>,
    name: Option<String>,
    icon: Option<String>,
    /// An explicit null clears it.
    #[serde(default, deserialize_with = "nullable")]
    preview_proxy_port: Option<Option<i64>>,
}

fn nullable<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Option<i64>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

/// The server's settings and the icons Settings offers, in their order.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ServerSettingsResponse {
    display_locale: Option<DisplayLocale>,
    name: String,
    icon: ServerIcon,
    icons: Vec<ServerIconChoice>,
    preview_proxy_port: Option<u16>,
}

#[derive(Debug, Serialize)]
struct ServerIconChoice {
    id: &'static str,
    label: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthResponse {
    status: &'static str,
    /// The release version, which the build id does not carry.
    version: &'static str,
    build_id: &'static str,
    build_label: &'static str,
    build_number: &'static str,
    server_name: String,
    server_icon: ServerIcon,
    root: String,
    initial_path: String,
    home_path: Option<String>,
    max_file_bytes: u64,
}

async fn index(State(settings): State<Arc<ServerSettingsStore>>) -> Response {
    let body = render_index(&settings.get());
    let mut response = Html(body).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn render_index(settings: &ServerSettings) -> String {
    static_assets::INDEX
        .replace("{{CAFFOLD_DISPLAY_LOCALE}}", shell_language(settings))
        .replace("{{CAFFOLD_DISPLAY_DIRECTION}}", shell_direction(settings))
        .replace("{{CAFFOLD_SERVER_NAME}}", &escape_html(&settings.name))
        .replace("{{CAFFOLD_SERVER_ICON}}", settings.icon.id())
}

fn shell_language(settings: &ServerSettings) -> &'static str {
    match settings.display_locale.unwrap_or(DisplayLocale::En) {
        DisplayLocale::En => "en",
        DisplayLocale::Ko => "ko",
        DisplayLocale::Ja => "ja",
        DisplayLocale::Es => "es",
        DisplayLocale::ZhHans => "zh-Hans",
        DisplayLocale::ZhHant => "zh-Hant",
        DisplayLocale::Pt => "pt",
        DisplayLocale::Fr => "fr",
        DisplayLocale::De => "de",
        DisplayLocale::It => "it",
        DisplayLocale::Ru => "ru",
        DisplayLocale::Ar => "ar",
    }
}

fn shell_direction(settings: &ServerSettings) -> &'static str {
    match settings.display_locale {
        Some(DisplayLocale::Ar) => "rtl",
        _ => "ltr",
    }
}

async fn health(State(state): State<ShellState>) -> Json<HealthResponse> {
    let settings = state.server_settings.get();
    Json(HealthResponse {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
        build_id: env!("CAFFOLD_BUILD_ID"),
        build_label: env!("CAFFOLD_BUILD_LABEL"),
        build_number: env!("CAFFOLD_BUILD_NUMBER"),
        server_name: settings.name,
        server_icon: settings.icon,
        root: state.fs.root().display().to_string(),
        initial_path: state.initial_path,
        home_path: state.home_path,
        max_file_bytes: MAX_FILE_BYTES,
    })
}

async fn get_server_settings(State(state): State<ShellState>) -> Json<ServerSettingsResponse> {
    settings_response(state.server_settings.get())
}

async fn update_server_settings(
    State(state): State<ShellState>,
    Json(request): Json<UpdateServerSettingsRequest>,
) -> Result<Json<ServerSettingsResponse>, ApiError> {
    let locale = match (
        request.display_locale.as_deref(),
        request.initial_display_locale.as_deref(),
    ) {
        (Some(value), None) => Some(DisplayLocaleChange::Set(value)),
        (None, Some(value)) => Some(DisplayLocaleChange::Initialize(value)),
        (None, None) => None,
        (Some(_), Some(_)) => {
            return Err(ApiError::BadRequest {
                code: "invalid_display_locale",
                message: "choose either initialization or a display language change".to_owned(),
            });
        }
    };
    state
        .server_settings
        .update(
            request.name.as_deref(),
            request.icon.as_deref(),
            locale,
            request.preview_proxy_port,
        )
        .map(settings_response)
        .map_err(server_settings_error)
}

fn settings_response(settings: ServerSettings) -> Json<ServerSettingsResponse> {
    Json(ServerSettingsResponse {
        display_locale: settings.display_locale,
        name: settings.name,
        icon: settings.icon,
        icons: ServerIcon::ALL
            .into_iter()
            .map(|icon| ServerIconChoice {
                id: icon.id(),
                label: icon.label(),
            })
            .collect(),
        preview_proxy_port: settings.preview_proxy_port,
    })
}

fn server_settings_error(error: ServerSettingsError) -> ApiError {
    match error {
        ServerSettingsError::EmptyName | ServerSettingsError::NameTooLong => ApiError::BadRequest {
            code: "invalid_server_name",
            message: error.to_string(),
        },
        ServerSettingsError::UnknownDisplayLocale => ApiError::BadRequest {
            code: "invalid_display_locale",
            message: error.to_string(),
        },
        ServerSettingsError::UnknownIcon => ApiError::BadRequest {
            code: "invalid_server_icon",
            message: error.to_string(),
        },
        ServerSettingsError::InvalidPreviewProxyPort => ApiError::BadRequest {
            code: "invalid_preview_proxy_port",
            message: error.to_string(),
        },
        ServerSettingsError::Read(_)
        | ServerSettingsError::Parse(_)
        | ServerSettingsError::Write(_)
        | ServerSettingsError::Encode(_) => ApiError::Internal(error.to_string()),
    }
}

async fn service_worker() -> Result<Response, ApiError> {
    let asset = static_assets::get("service-worker.js")
        .ok_or_else(|| ApiError::Internal("service worker asset is unavailable".to_string()))?;
    let body = render_service_worker(asset.body, env!("CAFFOLD_BUILD_ID"))?;
    let mut response = Response::new(Body::from(body));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(asset.content_type),
    );
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response.headers_mut().insert(
        HeaderName::from_static("service-worker-allowed"),
        HeaderValue::from_static("/"),
    );
    Ok(response)
}

fn render_service_worker(source: &[u8], build_id: &str) -> Result<String, ApiError> {
    let source = std::str::from_utf8(source)
        .map_err(|error| ApiError::Internal(format!("service worker asset is invalid: {error}")))?;
    if source
        .matches(SERVICE_WORKER_CACHE_NAME_PLACEHOLDER)
        .count()
        != 1
    {
        return Err(ApiError::Internal(
            "service worker cache name placeholder is missing or duplicated".to_string(),
        ));
    }
    let cache_name =
        serde_json::to_string(&format!("caffold-shell-{build_id}")).map_err(|error| {
            ApiError::Internal(format!(
                "service worker cache name failed to encode: {error}"
            ))
        })?;
    Ok(source.replacen(SERVICE_WORKER_CACHE_NAME_PLACEHOLDER, &cache_name, 1))
}

async fn manifest(State(state): State<ShellState>) -> Result<Response, ApiError> {
    let body = render_manifest(&state.server_settings.get())?;
    let mut response = Response::new(Body::from(body));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/manifest+json; charset=utf-8"),
    );
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    Ok(response)
}

fn render_manifest(settings: &ServerSettings) -> Result<Vec<u8>, ApiError> {
    let asset = static_assets::get("manifest.webmanifest")
        .ok_or_else(|| ApiError::Internal("PWA manifest asset is unavailable".to_string()))?;
    let mut manifest: JsonValue = serde_json::from_slice(asset.body)
        .map_err(|error| ApiError::Internal(format!("PWA manifest is invalid: {error}")))?;

    manifest["name"] = JsonValue::String(settings.name.clone());
    manifest["short_name"] = JsonValue::String(settings.name.clone());
    manifest["lang"] = shell_language(settings).into();
    manifest["dir"] = shell_direction(settings).into();
    manifest["description"] = match settings.display_locale.unwrap_or(DisplayLocale::En) {
        DisplayLocale::En => {
            "A browser-based review and control surface for agent-assisted development."
        }
        DisplayLocale::Ko => "브라우저에서 에이전트 작업을 검토하고 관리하는 앱입니다.",
        DisplayLocale::Ja => "エージェントのタスクをブラウザーでレビュー・管理するアプリです。",
        DisplayLocale::Es => {
            "Una aplicación para revisar y gestionar tareas de agentes desde el navegador."
        }
        DisplayLocale::ZhHans => "在浏览器中审查和管理智能体任务。",
        DisplayLocale::ZhHant => "在瀏覽器中審查及管理代理程式的任務。",
        DisplayLocale::Pt => "Analise e gerencie tarefas de agentes no navegador.",
        DisplayLocale::Fr => "Examinez et gérez les tâches des agents dans votre navigateur.",
        DisplayLocale::De => "Aufgaben von Agenten im Browser prüfen und verwalten.",
        DisplayLocale::It => "Esamina e gestisci le attività degli agenti nel browser.",
        DisplayLocale::Ru => "Проверяйте задачи агентов и управляйте ими в браузере.",
        DisplayLocale::Ar => "راجع مهام الوكلاء وأدرها في المتصفح.",
    }
    .into();

    for icon in manifest["icons"].as_array_mut().into_iter().flatten() {
        let file = icon["src"]
            .as_str()
            .and_then(|src| src.rsplit('/').next())
            .unwrap_or_default();
        icon["src"] = JsonValue::String(format!("/icons/{}/{file}", settings.icon.id()));
    }

    serde_json::to_vec_pretty(&manifest)
        .map_err(|error| ApiError::Internal(format!("PWA manifest failed to encode: {error}")))
}

async fn asset(AxumPath(path): AxumPath<String>, request: HeaderMap) -> Response {
    let Some(asset) = static_assets::get(&path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let tag = content_tag(asset.body);
    if etag::matches(&request, &tag) {
        return etag::not_modified(&tag);
    }
    (
        etag::headers(&tag),
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static(asset.content_type),
        )],
        Body::from(asset.body),
    )
        .into_response()
}

/// An icon file in one of the server's icons. `current` is whichever icon the
/// server shows now, for a notification drawn outside every page.
async fn server_icon_file(
    State(state): State<ShellState>,
    AxumPath((icon, file)): AxumPath<(String, String)>,
    request: HeaderMap,
) -> Result<Response, ApiError> {
    let icon = match icon.as_str() {
        "current" => Some(state.server_settings.get().icon),
        id => ServerIcon::from_id(id),
    };
    let Some(image) = icon.and_then(|icon| server_icon::image(icon, &file)) else {
        return Ok(StatusCode::NOT_FOUND.into_response());
    };
    let image = image.map_err(ApiError::Internal)?;
    let tag = content_tag(&image);
    if etag::matches(&request, &tag) {
        return Ok(etag::not_modified(&tag));
    }
    Ok((
        etag::headers(&tag),
        [(header::CONTENT_TYPE, HeaderValue::from_static("image/png"))],
        Body::from(image),
    )
        .into_response())
}

/// Name an asset by its contents, so a file a new build did not change keeps
/// its tag and the browser revalidates it instead of downloading it again.
fn content_tag(body: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(body))
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

#[cfg(test)]
mod tests {
    use axum::http::Request;
    use tower::ServiceExt;

    use super::*;

    #[tokio::test]
    async fn the_page_and_manifest_carry_the_saved_name_and_icon() {
        let (_root, router) = shell_router();
        settings_request(
            &router,
            "PATCH",
            Some(r#"{"name":"Caffold Linux","icon":"purple"}"#),
        )
        .await;

        let page = get_path(&router, "/", None).await;
        assert_eq!(page.headers()[header::CACHE_CONTROL], "no-store");
        let page = String::from_utf8(body(page).await).unwrap();
        assert!(page.contains("<title>Caffold Linux</title>"));
        assert!(page.contains("href=\"/icons/purple/favicon-32.png\""));

        let manifest = get_path(&router, "/assets/manifest.webmanifest", None).await;
        assert_eq!(manifest.headers()[header::CACHE_CONTROL], "no-cache");
        let manifest: JsonValue = serde_json::from_slice(&body(manifest).await).unwrap();
        assert_eq!(manifest["name"], "Caffold Linux");
        assert_eq!(manifest["icons"][0]["src"], "/icons/purple/icon-192.png");
    }

    #[test]
    fn server_name_and_icon_are_applied_to_install_metadata() {
        let index = render_index(&ServerSettings {
            name: "Caffold & Mac Studio".to_string(),
            icon: ServerIcon::Sky,
            display_locale: None,
            preview_proxy_port: None,
        });
        assert!(index.contains("<title>Caffold &amp; Mac Studio</title>"));
        assert!(index.contains("content=\"Caffold &amp; Mac Studio\""));
        assert!(index.contains("<meta name=\"caffold-server-icon\" content=\"sky\" />"));
        assert!(index.contains("href=\"/icons/sky/favicon-32.png\""));
        assert!(index.contains("href=\"/icons/sky/apple-touch-icon.png\""));
        assert!(!index.contains("{{CAFFOLD_SERVER_"));

        let manifest: JsonValue = serde_json::from_slice(
            &render_manifest(&ServerSettings {
                name: "Caffold Studio".to_string(),
                icon: ServerIcon::Gold,
                display_locale: None,
                preview_proxy_port: None,
            })
            .unwrap(),
        )
        .unwrap();
        assert_eq!(manifest["name"], "Caffold Studio");
        assert_eq!(manifest["short_name"], "Caffold Studio");
        assert_eq!(manifest["id"], "/");
        assert_eq!(manifest["display"], "standalone");
        assert_eq!(manifest["theme_color"], "#ffffff");
        assert_eq!(manifest["background_color"], "#f5f5f5");
        let icons: Vec<_> = manifest["icons"]
            .as_array()
            .unwrap()
            .iter()
            .map(|icon| {
                (
                    icon["src"].as_str().unwrap(),
                    icon["purpose"].as_str().unwrap(),
                )
            })
            .collect();
        assert_eq!(
            icons,
            [
                ("/icons/gold/icon-192.png", "any"),
                ("/icons/gold/icon-512.png", "any"),
                ("/icons/gold/maskable-192.png", "maskable"),
                ("/icons/gold/maskable-512.png", "maskable"),
            ]
        );
    }

    #[tokio::test]
    async fn health_names_the_release_version_beside_the_build() {
        let root = tempfile::tempdir().unwrap();
        let state = ShellState {
            fs: Arc::new(RootedFs::new(root.path().to_path_buf()).unwrap()),
            server_settings: Arc::new(ServerSettingsStore::memory()),
            initial_path: String::new(),
            home_path: None,
        };

        state
            .server_settings
            .update(Some("Caffold Linux"), Some("lime"), None, None)
            .unwrap();

        let Json(health) = health(State(state)).await;

        let health = serde_json::to_value(health).unwrap();
        assert_eq!(health["status"], "ok");
        assert_eq!(health["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(health["buildId"], env!("CAFFOLD_BUILD_ID"));
        assert_eq!(health["serverName"], "Caffold Linux");
        assert_eq!(health["serverIcon"], "lime");
    }

    #[tokio::test]
    async fn display_language_is_initialized_once_and_shared_with_the_app_shell() {
        let (_root, router) = shell_router();
        let original = settings_request(&router, "GET", None).await.1;
        assert_eq!(original["displayLocale"], JsonValue::Null);
        let manifest = get_path(&router, "/assets/manifest.webmanifest", None).await;
        let manifest: JsonValue = serde_json::from_slice(&body(manifest).await).unwrap();
        assert_eq!(manifest["lang"], "en");
        assert_eq!(manifest["dir"], "ltr");
        assert_eq!(
            manifest["description"],
            "A browser-based review and control surface for agent-assisted development."
        );

        let (status, chosen) =
            settings_request(&router, "PATCH", Some(r#"{"initialDisplayLocale":"ko"}"#)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(chosen["displayLocale"], "ko");
        let late = settings_request(&router, "PATCH", Some(r#"{"initialDisplayLocale":"en"}"#))
            .await
            .1;
        assert_eq!(late["displayLocale"], "ko");
        let page = get_path(&router, "/", None).await;
        let page = String::from_utf8(body(page).await).unwrap();
        assert!(page.contains(r#"<html lang="ko" dir="ltr">"#));
        assert!(page.contains(r#"href="/assets/manifest.webmanifest?lang=ko""#));
        let manifest = get_path(&router, "/assets/manifest.webmanifest?lang=en", None).await;
        let manifest: JsonValue = serde_json::from_slice(&body(manifest).await).unwrap();
        assert_eq!(manifest["lang"], "ko");
        assert_eq!(
            manifest["description"],
            "브라우저에서 에이전트 작업을 검토하고 관리하는 앱입니다."
        );

        let (status, changed) =
            settings_request(&router, "PATCH", Some(r#"{"displayLocale":"ja"}"#)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(changed["displayLocale"], "ja");
        let page = get_path(&router, "/", None).await;
        let page = String::from_utf8(body(page).await).unwrap();
        assert!(page.contains(r#"<html lang="ja" dir="ltr">"#));
        assert!(page.contains(r#"href="/assets/manifest.webmanifest?lang=ja""#));
        let manifest = get_path(&router, "/assets/manifest.webmanifest?lang=ko", None).await;
        let manifest: JsonValue = serde_json::from_slice(&body(manifest).await).unwrap();
        assert_eq!(manifest["lang"], "ja");
        assert_eq!(
            manifest["description"],
            "エージェントのタスクをブラウザーでレビュー・管理するアプリです。"
        );

        let (status, changed) =
            settings_request(&router, "PATCH", Some(r#"{"displayLocale":"es"}"#)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(changed["displayLocale"], "es");
        let page = get_path(&router, "/", None).await;
        let page = String::from_utf8(body(page).await).unwrap();
        assert!(page.contains(r#"<html lang="es" dir="ltr">"#));
        assert!(page.contains(r#"href="/assets/manifest.webmanifest?lang=es""#));
        let manifest = get_path(&router, "/assets/manifest.webmanifest?lang=ja", None).await;
        let manifest: JsonValue = serde_json::from_slice(&body(manifest).await).unwrap();
        assert_eq!(manifest["lang"], "es");
        assert_eq!(
            manifest["description"],
            "Una aplicación para revisar y gestionar tareas de agentes desde el navegador."
        );

        let (status, changed) =
            settings_request(&router, "PATCH", Some(r#"{"displayLocale":"zh-Hans"}"#)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(changed["displayLocale"], "zh-Hans");
        let page = get_path(&router, "/", None).await;
        let page = String::from_utf8(body(page).await).unwrap();
        assert!(page.contains(r#"<html lang="zh-Hans" dir="ltr">"#));
        assert!(page.contains(r#"href="/assets/manifest.webmanifest?lang=zh-Hans""#));
        let manifest = get_path(&router, "/assets/manifest.webmanifest?lang=es", None).await;
        let manifest: JsonValue = serde_json::from_slice(&body(manifest).await).unwrap();
        assert_eq!(manifest["lang"], "zh-Hans");
        assert_eq!(manifest["description"], "在浏览器中审查和管理智能体任务。");

        let (status, changed) =
            settings_request(&router, "PATCH", Some(r#"{"displayLocale":"zh-Hant"}"#)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(changed["displayLocale"], "zh-Hant");
        let page = get_path(&router, "/", None).await;
        let page = String::from_utf8(body(page).await).unwrap();
        assert!(page.contains(r#"<html lang="zh-Hant" dir="ltr">"#));
        assert!(page.contains(r#"href="/assets/manifest.webmanifest?lang=zh-Hant""#));
        let manifest = get_path(&router, "/assets/manifest.webmanifest?lang=zh-Hans", None).await;
        let manifest: JsonValue = serde_json::from_slice(&body(manifest).await).unwrap();
        assert_eq!(manifest["lang"], "zh-Hant");
        assert_eq!(
            manifest["description"],
            "在瀏覽器中審查及管理代理程式的任務。"
        );
    }

    #[tokio::test]
    async fn five_new_display_languages_keep_their_values_in_settings_shell_and_manifest() {
        let (_root, router) = shell_router();
        let locales = [
            ("pt", "Analise e gerencie tarefas de agentes no navegador."),
            (
                "fr",
                "Examinez et gérez les tâches des agents dans votre navigateur.",
            ),
            (
                "de",
                "Aufgaben von Agenten im Browser prüfen und verwalten.",
            ),
            (
                "it",
                "Esamina e gestisci le attività degli agenti nel browser.",
            ),
            (
                "ru",
                "Проверяйте задачи агентов и управляйте ими в браузере.",
            ),
        ];
        for (locale, description) in locales {
            let update = serde_json::json!({ "displayLocale": locale }).to_string();
            let (status, saved) = settings_request(&router, "PATCH", Some(&update)).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(saved["displayLocale"], locale);
            let page = get_path(&router, "/", None).await;
            let page = String::from_utf8(body(page).await).unwrap();
            assert!(page.contains(&format!(r#"<html lang="{locale}" dir="ltr">"#)));
            assert!(page.contains(&format!(
                r#"href="/assets/manifest.webmanifest?lang={locale}""#
            )));
            let manifest = get_path(&router, "/assets/manifest.webmanifest?lang=en", None).await;
            let manifest: JsonValue = serde_json::from_slice(&body(manifest).await).unwrap();
            assert_eq!(manifest["lang"], locale);
            assert_eq!(manifest["description"], description);
        }
    }

    #[tokio::test]
    async fn arabic_shell_and_manifest_follow_the_saved_direction() {
        let (_root, router) = shell_router();
        let (status, initialized) =
            settings_request(&router, "PATCH", Some(r#"{"initialDisplayLocale":"ar"}"#)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(initialized["displayLocale"], "ar");
        let page = get_path(&router, "/", None).await;
        let page = String::from_utf8(body(page).await).unwrap();
        assert!(page.contains(r#"<html lang="ar" dir="rtl">"#));
        assert!(page.contains(r#"href="/assets/manifest.webmanifest?lang=ar""#));
        let manifest = get_path(&router, "/assets/manifest.webmanifest?lang=en", None).await;
        let manifest: JsonValue = serde_json::from_slice(&body(manifest).await).unwrap();
        assert_eq!(manifest["lang"], "ar");
        assert_eq!(manifest["dir"], "rtl");
        assert_eq!(
            manifest["description"],
            "راجع مهام الوكلاء وأدرها في المتصفح."
        );

        let (status, changed) =
            settings_request(&router, "PATCH", Some(r#"{"displayLocale":"en"}"#)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(changed["displayLocale"], "en");
        let page = get_path(&router, "/", None).await;
        let page = String::from_utf8(body(page).await).unwrap();
        assert!(page.contains(r#"<html lang="en" dir="ltr">"#));
        let manifest = get_path(&router, "/assets/manifest.webmanifest?lang=ar", None).await;
        let manifest: JsonValue = serde_json::from_slice(&body(manifest).await).unwrap();
        assert_eq!(manifest["lang"], "en");
        assert_eq!(manifest["dir"], "ltr");
    }

    #[tokio::test]
    async fn unsupported_or_conflicting_display_language_updates_do_not_set_a_language() {
        let (_root, router) = shell_router();
        let (status, error) =
            settings_request(&router, "PATCH", Some(r#"{"displayLocale":"pl"}"#)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(error["error"]["code"], "invalid_display_locale");

        let (status, error) = settings_request(
            &router,
            "PATCH",
            Some(r#"{"displayLocale":"en","initialDisplayLocale":"ko"}"#),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(error["error"]["code"], "invalid_display_locale");

        assert_eq!(
            settings_request(&router, "GET", None).await.1["displayLocale"],
            JsonValue::Null
        );
    }

    #[tokio::test]
    async fn settings_offer_every_icon_and_change_only_the_fields_sent() {
        let (_root, router) = shell_router();

        let settings = settings_request(&router, "GET", None).await;
        assert_eq!(settings.0, StatusCode::OK);
        assert_eq!(settings.1["name"], "Caffold");
        assert_eq!(settings.1["icon"], "default");
        let icons = settings.1["icons"].as_array().unwrap();
        assert_eq!(icons.len(), 12);
        assert_eq!(
            icons[0],
            serde_json::json!({"id": "default", "label": "Default"})
        );
        assert_eq!(
            icons[11],
            serde_json::json!({"id": "pink", "label": "Pink"})
        );

        let icon = settings_request(&router, "PATCH", Some(r#"{"icon":"violet"}"#)).await;
        assert_eq!(icon.0, StatusCode::OK);
        assert_eq!(icon.1["name"], "Caffold");
        assert_eq!(icon.1["icon"], "violet");
        assert_eq!(icon.1["icons"].as_array().unwrap().len(), 12);

        // The menu-bar app sends only the name.
        let name = settings_request(&router, "PATCH", Some(r#"{"name":" Caffold Studio "}"#)).await;
        assert_eq!(name.0, StatusCode::OK);
        assert_eq!(name.1["name"], "Caffold Studio");
        assert_eq!(name.1["icon"], "violet");
    }

    #[tokio::test]
    async fn an_icon_caffold_does_not_offer_is_refused() {
        let (_root, router) = shell_router();

        let refused = settings_request(
            &router,
            "PATCH",
            Some(r#"{"name":"Elsewhere","icon":"Red"}"#),
        )
        .await;

        assert_eq!(refused.0, StatusCode::BAD_REQUEST);
        assert_eq!(refused.1["error"]["code"], "invalid_server_icon");
        let settings = settings_request(&router, "GET", None).await.1;
        assert_eq!(settings["name"], "Caffold");
        assert_eq!(settings["icon"], "default");
    }

    #[tokio::test]
    async fn the_preview_proxy_port_changes_only_when_sent_and_null_clears_it() {
        let (_root, router) = shell_router();
        let port = |settings: (StatusCode, JsonValue)| {
            assert_eq!(settings.0, StatusCode::OK);
            settings.1["previewProxyPort"].clone()
        };
        let patch = |json| settings_request(&router, "PATCH", Some(json));

        assert_eq!(
            port(settings_request(&router, "GET", None).await),
            JsonValue::Null
        );
        assert_eq!(port(patch(r#"{"previewProxyPort":9443}"#).await), 9443);
        assert_eq!(port(patch(r#"{"icon":"violet"}"#).await), 9443);

        let (status, error) = patch(r#"{"icon":"red","previewProxyPort":65536}"#).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(error["error"]["code"], "invalid_preview_proxy_port");
        let kept = settings_request(&router, "GET", None).await;
        assert_eq!(kept.1["icon"], "violet");
        assert_eq!(port(kept), 9443);

        assert_eq!(
            port(patch(r#"{"previewProxyPort":null}"#).await),
            JsonValue::Null
        );
    }

    #[test]
    fn service_worker_cache_name_uses_safely_serialized_build_id() {
        let source = static_assets::get("service-worker.js")
            .expect("service worker asset")
            .body;
        let first = render_service_worker(source, "first-build").unwrap();
        let second = render_service_worker(source, "second\"\\\nbuild").unwrap();

        assert!(
            first.starts_with("\"use strict\";\nconst CACHE_NAME = \"caffold-shell-first-build\";")
        );
        assert!(second.starts_with(
            "\"use strict\";\nconst CACHE_NAME = \"caffold-shell-second\\\"\\\\\\nbuild\";"
        ));
        assert_ne!(first, second);
        assert!(!first.contains("__CAFFOLD_BUILD_ID__"));
        assert!(!second.contains("__CAFFOLD_BUILD_ID__"));
    }

    #[tokio::test]
    async fn assets_are_tagged_by_their_contents_and_revalidated_before_use() {
        let (_root, router) = shell_router();
        let script = static_assets::get("app.js").unwrap();

        let response = get_asset(&router, "app.js", None).await;

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            script.content_type
        );
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-cache");
        let tag = response.headers()[header::ETAG]
            .to_str()
            .unwrap()
            .to_string();
        assert_eq!(
            tag,
            format!(
                "\"{}\"",
                URL_SAFE_NO_PAD.encode(Sha256::digest(script.body))
            )
        );
        assert_eq!(body(response).await, script.body);

        let again = get_asset(&router, "app.js", None).await;
        assert_eq!(again.headers()[header::ETAG], tag.as_str());
        let font = get_asset(&router, "fonts/GeistSans-Variable.woff2", None).await;
        assert_ne!(font.headers()[header::ETAG], tag.as_str());
    }

    #[tokio::test]
    async fn an_asset_the_browser_already_holds_is_answered_without_its_body() {
        let (_root, router) = shell_router();
        let tag = get_asset(&router, "app.js", None).await.headers()[header::ETAG]
            .to_str()
            .unwrap()
            .to_string();

        for held in [
            tag.clone(),
            format!("W/{tag}"),
            format!("\"elsewhere,1\", {tag}"),
            "*".to_string(),
        ] {
            let response = get_asset(&router, "app.js", Some(&held)).await;
            assert_eq!(response.status(), StatusCode::NOT_MODIFIED, "{held}");
            assert_eq!(response.headers()[header::ETAG], tag.as_str());
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-cache");
            assert!(body(response).await.is_empty());
        }

        let changed = get_asset(&router, "app.js", Some("\"an-older-build\"")).await;
        assert_eq!(changed.status(), StatusCode::OK);
        assert_eq!(
            body(changed).await,
            static_assets::get("app.js").unwrap().body
        );
    }

    #[tokio::test]
    async fn a_missing_asset_is_not_tagged() {
        let (_root, router) = shell_router();

        let response = get_asset(&router, "missing.js", Some("*")).await;

        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert!(response.headers().get(header::ETAG).is_none());
    }

    #[tokio::test]
    async fn icon_files_are_drawn_in_the_icon_named_and_revalidated_before_use() {
        let (_root, router) = shell_router();
        let original = static_assets::get("icons/favicon-32.png").unwrap().body;

        let default = get_path(&router, "/icons/default/favicon-32.png", None).await;
        assert_eq!(default.status(), StatusCode::OK);
        assert_eq!(default.headers()[header::CONTENT_TYPE], "image/png");
        assert_eq!(default.headers()[header::CACHE_CONTROL], "no-cache");
        assert_eq!(body(default).await, original);

        let red = get_path(&router, "/icons/red/favicon-32.png", None).await;
        assert_eq!(red.status(), StatusCode::OK);
        let tag = red.headers()[header::ETAG].to_str().unwrap().to_string();
        let red = body(red).await;
        assert!(red.starts_with(b"\x89PNG"));
        assert_ne!(red, original);

        let held = get_path(&router, "/icons/red/favicon-32.png", Some(&tag)).await;
        assert_eq!(held.status(), StatusCode::NOT_MODIFIED);
        assert!(body(held).await.is_empty());
        let blue = get_path(&router, "/icons/blue/favicon-32.png", Some(&tag)).await;
        assert_eq!(blue.status(), StatusCode::OK);

        for missing in [
            "/icons/chartreuse/favicon-32.png",
            "/icons/Red/favicon-32.png",
            "/icons/red/unknown.png",
            "/icons/red/manifest.webmanifest",
        ] {
            let response = get_path(&router, missing, Some("*")).await;
            assert_eq!(response.status(), StatusCode::NOT_FOUND, "{missing}");
            assert!(response.headers().get(header::ETAG).is_none(), "{missing}");
        }
    }

    #[tokio::test]
    async fn the_current_icon_follows_the_saved_icon() {
        let (_root, router) = shell_router();
        let default = body(get_path(&router, "/icons/current/icon-192.png", None).await).await;
        assert_eq!(
            default,
            static_assets::get("icons/icon-192.png").unwrap().body
        );

        settings_request(&router, "PATCH", Some(r#"{"icon":"green"}"#)).await;

        let current = body(get_path(&router, "/icons/current/icon-192.png", None).await).await;
        let green = body(get_path(&router, "/icons/green/icon-192.png", None).await).await;
        assert_eq!(current, green);
        assert_ne!(current, default);
    }

    fn shell_router() -> (tempfile::TempDir, Router) {
        let root = tempfile::tempdir().unwrap();
        let settings = Arc::new(ServerSettingsStore::memory());
        let router = router(
            Arc::new(RootedFs::new(root.path().to_path_buf()).unwrap()),
            settings.clone(),
            String::new(),
            None,
        )
        .merge(navigation(settings));
        (root, router)
    }

    async fn get_asset(router: &Router, path: &str, if_none_match: Option<&str>) -> Response {
        get_path(router, &format!("/assets/{path}"), if_none_match).await
    }

    async fn get_path(router: &Router, path: &str, if_none_match: Option<&str>) -> Response {
        let mut request = Request::builder().uri(path);
        if let Some(held) = if_none_match {
            request = request.header(header::IF_NONE_MATCH, held);
        }
        router
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    async fn settings_request(
        router: &Router,
        method: &str,
        json: Option<&str>,
    ) -> (StatusCode, JsonValue) {
        let request = Request::builder()
            .method(method)
            .uri("/api/server/settings")
            .header(header::CONTENT_TYPE, "application/json")
            .body(json.map_or_else(Body::empty, |json| Body::from(json.to_string())))
            .unwrap();
        let response = router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        (
            status,
            serde_json::from_slice(&body(response).await).unwrap(),
        )
    }

    async fn body(response: Response) -> Vec<u8> {
        axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap()
            .to_vec()
    }
}
