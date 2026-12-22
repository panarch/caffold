//! The host installs fonts from pinned upstream sources or user uploads.
//! Each browser selects which installed families to draw with.

use std::{
    io::{self, Write},
    path::{Path, PathBuf},
    str::FromStr,
};

use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Path as PathParam, State},
    http::{HeaderMap, HeaderValue, StatusCode, header, uri::Authority},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use flate2::{Compression, write::GzEncoder};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tracing::error;
use url::Url;

use preset_catalog::{PRESETS, PresetFont, preset, preset_face};
use preset_downloads::{PresetDownloads, PresetState};
use uploaded_fonts::{AddFontError, MissingFace, UnusableFont, UploadedFont, UploadedFonts};

use self::font_file::UnreadableFont;

mod font_file;
mod preset_catalog;
mod preset_downloads;
mod uploaded_fonts;

pub(super) fn router(data_dir: &Path) -> Router {
    router_with_service(FontService::new(data_dir))
}

fn router_with_service(service: FontService) -> Router {
    Router::new()
        .route("/api/fonts", get(list_fonts))
        .route("/api/fonts/presets/{id}", delete(remove_preset))
        .route("/api/fonts/presets/{id}/download", post(download_preset))
        .route(
            "/api/fonts/uploads",
            post(upload_font).layer(DefaultBodyLimit::disable()),
        )
        .route("/api/fonts/uploads/{id}", delete(remove_upload))
        .route("/api/fonts/files/{sha256}", get(font_file))
        .route("/api/fonts/{id}/faces", get(font_faces))
        .with_state(service)
}

async fn list_fonts(
    State(service): State<FontService>,
) -> Result<Json<FontsResponse>, FontApiError> {
    service.fonts().await.map(Json)
}

async fn remove_preset(
    State(service): State<FontService>,
    PathParam(id): PathParam<String>,
    headers: HeaderMap,
) -> Result<Json<FontsResponse>, FontApiError> {
    require_same_origin(&headers)?;
    let preset = preset(service.catalog, &id).ok_or_else(FontApiError::not_found)?;
    service
        .presets
        .remove(preset)
        .await
        .map_err(FontApiError::storage)?;
    service.fonts().await.map(Json)
}

async fn download_preset(
    State(service): State<FontService>,
    PathParam(id): PathParam<String>,
    headers: HeaderMap,
) -> Result<Json<FontsResponse>, FontApiError> {
    require_same_origin(&headers)?;
    let preset = preset(service.catalog, &id).ok_or_else(FontApiError::not_found)?;
    service.presets.start(preset).await;
    service.fonts().await.map(Json)
}

async fn upload_font(
    State(service): State<FontService>,
    headers: HeaderMap,
    body: Body,
) -> Result<Json<UploadResponse>, FontApiError> {
    require_same_origin(&headers)?;
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<usize>().ok());
    if declared.is_some_and(|length| length > MAX_FONT_UPLOAD_BYTES) {
        return Err(FontApiError::too_large());
    }

    let bytes = read_upload(body).await?;
    let font = service
        .uploads
        .add(bytes)
        .await
        .map_err(FontApiError::add)?;
    Ok(Json(UploadResponse {
        font: UploadView::from(&font),
        fonts: service.fonts().await?,
    }))
}

async fn remove_upload(
    State(service): State<FontService>,
    PathParam(id): PathParam<String>,
    headers: HeaderMap,
) -> Result<Json<FontsResponse>, FontApiError> {
    require_same_origin(&headers)?;
    service
        .uploads
        .remove(&id)
        .await
        .map_err(FontApiError::storage)?;
    service.fonts().await.map(Json)
}

async fn font_file(
    State(service): State<FontService>,
    PathParam(sha256): PathParam<String>,
    headers: HeaderMap,
) -> Result<Response, FontApiError> {
    let accepts_gzip = headers
        .get(header::ACCEPT_ENCODING)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value.split(',').any(|coding| {
                let (name, parameter) = coding.split_once(';').unwrap_or((coding, ""));
                name.trim().eq_ignore_ascii_case("gzip")
                    && (parameter.is_empty()
                        || parameter
                            .trim()
                            .split_once('=')
                            .is_some_and(|(key, value)| {
                                key.trim().eq_ignore_ascii_case("q")
                                    && value
                                        .trim()
                                        .parse::<f32>()
                                        .is_ok_and(|q| q > 0.0 && q <= 1.0)
                            }))
            })
        });
    service.file(&sha256, accepts_gzip).await
}

async fn font_faces(
    State(service): State<FontService>,
    PathParam(id): PathParam<String>,
) -> Result<Response, FontApiError> {
    let mut response = Json(service.faces(&id).await?).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    Ok(response)
}

const MAX_FONT_UPLOAD_BYTES: usize = 100 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum FontRole {
    Interface,
    Code,
}

/// A face's weight: one weight, or the range a variable font covers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum FaceWeight {
    Fixed { weight: u16 },
    Range { min: u16, max: u16 },
}

impl FaceWeight {
    /// The CSS `font-weight` descriptor.
    fn descriptor(self) -> String {
        match self {
            Self::Fixed { weight } => weight.to_string(),
            Self::Range { min, max } => format!("{min} {max}"),
        }
    }

    fn covers_interface_weights(self) -> bool {
        matches!(self, Self::Range { min, max } if min <= 400 && max >= 700)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum FileFormat {
    Woff2,
    Truetype,
    Opentype,
}

impl FileFormat {
    fn extension(self) -> &'static str {
        match self {
            Self::Woff2 => "woff2",
            Self::Truetype => "ttf",
            Self::Opentype => "otf",
        }
    }

    fn content_type(self) -> &'static str {
        match self {
            Self::Woff2 => "font/woff2",
            Self::Truetype => "font/ttf",
            Self::Opentype => "font/otf",
        }
    }

    /// The CSS `format()` hint.
    fn css_format(self) -> &'static str {
        match self {
            Self::Woff2 => "woff2",
            Self::Truetype => "truetype",
            Self::Opentype => "opentype",
        }
    }
}

#[derive(Clone)]
struct FontService {
    catalog: &'static [PresetFont],
    presets: PresetDownloads,
    uploads: UploadedFonts,
}

impl FontService {
    fn new(data_dir: &Path) -> Self {
        Self::with_catalog(data_dir, PRESETS)
    }

    fn with_catalog(data_dir: &Path, catalog: &'static [PresetFont]) -> Self {
        let directory = data_dir.join("fonts");
        Self {
            catalog,
            presets: PresetDownloads::new(directory.join("presets"), reqwest::Client::new()),
            uploads: UploadedFonts::new(directory.join("uploads")),
        }
    }

    async fn fonts(&self) -> Result<FontsResponse, FontApiError> {
        let mut presets = Vec::with_capacity(self.catalog.len());
        for preset in self.catalog {
            presets.push(PresetView {
                id: preset.id,
                name: preset.name,
                role: preset.role,
                nerd_font: preset.nerd_font,
                bytes: preset.bytes(),
                download_bytes: preset.download_bytes(),
                source: preset.publisher,
                state: self.presets.state(preset).await,
            });
        }

        let uploads = self
            .uploads
            .list()
            .await
            .map_err(FontApiError::storage)?
            .iter()
            .map(UploadView::from)
            .collect();
        Ok(FontsResponse { presets, uploads })
    }

    /// A face file, served under its hash so browsers keep it as long as they
    /// like. Uploaded TrueType and OpenType files go out as their gzip copy.
    async fn file(&self, sha256: &str, accepts_gzip: bool) -> Result<Response, FontApiError> {
        if let Some((preset, face)) = preset_face(self.catalog, sha256)
            && let Some(path) = self.presets.published_file(preset, &face.file).await
        {
            if accepts_gzip && preset.format != FileFormat::Woff2 {
                return served_file(&gzip_path(&path), preset.format, true).await;
            }
            return served_file(&path, preset.format, false).await;
        }

        let file = self
            .uploads
            .face_file(sha256)
            .await
            .map_err(FontApiError::storage)?
            .ok_or_else(FontApiError::not_found)?;
        if accepts_gzip {
            served_file(&file.gzip, file.format, true).await
        } else {
            served_file(&file.path, file.format, false).await
        }
    }

    async fn faces(&self, id: &str) -> Result<FacesResponse, FontApiError> {
        if let Some(preset) = preset(self.catalog, id) {
            if self.presets.state(preset).await != PresetState::Present {
                return Err(FontApiError::not_found());
            }
            return Ok(FacesResponse {
                faces: preset
                    .faces
                    .iter()
                    .map(|face| FaceDescriptor::new(face.file.sha256, face.weight, preset.format))
                    .collect(),
            });
        }

        let font = self
            .uploads
            .find(id)
            .await
            .map_err(FontApiError::storage)?
            .ok_or_else(FontApiError::not_found)?;
        let faces = font.faces().ok_or_else(FontApiError::not_found)?;
        Ok(FacesResponse {
            faces: faces
                .iter()
                .map(|face| FaceDescriptor::new(&face.sha256, face.weight, face.format))
                .collect(),
        })
    }
}

async fn read_upload(body: Body) -> Result<Vec<u8>, FontApiError> {
    let mut stream = body.into_data_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| {
            FontApiError::new(
                StatusCode::BAD_REQUEST,
                "font_upload_interrupted",
                "The upload did not finish.",
            )
        })?;
        if bytes.len() + chunk.len() > MAX_FONT_UPLOAD_BYTES {
            return Err(FontApiError::too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn gzip_bytes(bytes: Vec<u8>) -> io::Result<Vec<u8>> {
    tokio::task::spawn_blocking(move || {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
        encoder.write_all(&bytes)?;
        encoder.finish()
    })
    .await
    .map_err(io::Error::other)?
}

fn gzip_path(path: &Path) -> PathBuf {
    let mut gzip = path.as_os_str().to_owned();
    gzip.push(".gz");
    PathBuf::from(gzip)
}

async fn served_file(
    path: &Path,
    format: FileFormat,
    gzip: bool,
) -> Result<Response, FontApiError> {
    let bytes = match tokio::fs::read(path).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(FontApiError::not_found());
        }
        Err(error) => return Err(FontApiError::storage(error)),
    };

    let mut response = Body::from(bytes).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(format.content_type()),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=31536000, immutable"),
    );
    if format != FileFormat::Woff2 {
        headers.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    }
    if gzip {
        headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    }
    Ok(response)
}

/// What Settings → Fonts shows: every preset and every uploaded font.
#[derive(Debug, Serialize)]
struct FontsResponse {
    presets: Vec<PresetView>,
    uploads: Vec<UploadView>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PresetView {
    id: &'static str,
    name: &'static str,
    role: FontRole,
    nerd_font: bool,
    bytes: u64,
    download_bytes: u64,
    source: &'static str,
    #[serde(flatten)]
    state: PresetState,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UploadView {
    id: String,
    name: String,
    roles: Vec<FontRole>,
    variable: bool,
    missing: Option<MissingFace>,
    bytes: u64,
}

impl From<&UploadedFont> for UploadView {
    fn from(font: &UploadedFont) -> Self {
        Self {
            id: font.id.clone(),
            name: font.name().to_string(),
            roles: font.roles(),
            variable: font.variable(),
            missing: font.missing(),
            bytes: font.bytes(),
        }
    }
}

#[derive(Debug, Serialize)]
struct UploadResponse {
    font: UploadView,
    fonts: FontsResponse,
}

/// The faces a browser registers to draw with one font.
#[derive(Debug, Serialize)]
struct FacesResponse {
    faces: Vec<FaceDescriptor>,
}

#[derive(Debug, Serialize)]
struct FaceDescriptor {
    url: String,
    weight: String,
    format: &'static str,
}

impl FaceDescriptor {
    fn new(sha256: &str, weight: FaceWeight, format: FileFormat) -> Self {
        Self {
            url: format!("/api/fonts/files/{sha256}"),
            weight: weight.descriptor(),
            format: format.css_format(),
        }
    }
}

#[derive(Debug)]
struct FontApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl FontApiError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
        }
    }

    fn not_found() -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "font_not_found",
            "That font is not on this host.",
        )
    }

    fn too_large() -> Self {
        Self::rejected(
            "font_too_large",
            "Font files larger than 100 MB are not accepted.",
        )
    }

    /// A file Caffold will not keep, with the reason Settings shows beside its name.
    fn rejected(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, code, message)
    }

    fn add(error: AddFontError) -> Self {
        match error {
            AddFontError::Unreadable(UnreadableFont::NotAFont) => {
                Self::rejected("font_unreadable", "This is not a font file.")
            }
            AddFontError::Unreadable(UnreadableFont::WebFont) => Self::rejected(
                "font_web_format",
                "WOFF and WOFF2 files are not accepted. Upload the TTF or OTF file.",
            ),
            AddFontError::Unreadable(UnreadableFont::Collection) => Self::rejected(
                "font_collection",
                "Font collections (.ttc) are not accepted. Upload a file that holds one font.",
            ),
            AddFontError::Unusable(UnusableFont::Italic) => {
                Self::rejected("font_italic", "Italic fonts are not used.")
            }
            AddFontError::Unusable(UnusableFont::UnusedWeight(weight)) => Self::rejected(
                "font_unused_weight",
                format!(
                    "Only Regular (400) and Bold (700) are used, and this font is weight {weight}."
                ),
            ),
            AddFontError::Unusable(UnusableFont::NarrowVariableRange { min, max }) => {
                Self::rejected(
                    "font_variable_range",
                    format!(
                        "A variable font must cover weights 400 to 700, and this one covers {min} to {max}."
                    ),
                )
            }
            AddFontError::Unusable(UnusableFont::NotMonospaced) => Self::rejected(
                "font_not_monospaced",
                "A font with fixed weights is used only for code, and this one is not monospaced.",
            ),
            AddFontError::Storage(error) => Self::storage(error),
        }
    }

    fn same_origin_required() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            "fonts_same_origin_required",
            "Font changes require a same-origin request.",
        )
    }

    fn storage(error: io::Error) -> Self {
        error!(%error, "font storage failure");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "fonts_storage_failed",
            "Caffold could not read or write its fonts.",
        )
    }
}

#[derive(Serialize)]
struct FontErrorResponse {
    error: FontErrorBody,
}

#[derive(Serialize)]
struct FontErrorBody {
    code: &'static str,
    message: String,
}

impl IntoResponse for FontApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(FontErrorResponse {
                error: FontErrorBody {
                    code: self.code,
                    message: self.message,
                },
            }),
        )
            .into_response()
    }
}

fn require_same_origin(headers: &HeaderMap) -> Result<(), FontApiError> {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok());
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok());
    match (origin, host) {
        (Some(origin), Some(host)) if same_origin_host(origin, host) => Ok(()),
        _ => Err(FontApiError::same_origin_required()),
    }
}

fn same_origin_host(origin: &str, request_host: &str) -> bool {
    let Ok(origin) = Url::parse(origin) else {
        return false;
    };
    if !matches!(origin.scheme(), "http" | "https")
        || origin.path() != "/"
        || origin.query().is_some()
        || origin.fragment().is_some()
        || !origin.username().is_empty()
        || origin.password().is_some()
    {
        return false;
    }
    let Ok(authority) = Authority::from_str(request_host) else {
        return false;
    };
    let Some(origin_host) = origin.host_str() else {
        return false;
    };
    if !origin_host.eq_ignore_ascii_case(authority.host()) {
        return false;
    }
    let request_port = authority.port_u16().or_else(|| match origin.scheme() {
        "http" => Some(80),
        "https" => Some(443),
        _ => None,
    });
    request_port == origin.port_or_known_default()
}

#[cfg(test)]
mod tests {
    use std::{io::Read, time::Duration};

    use axum::{
        body::Bytes,
        extract::Path as UrlPath,
        http::{Method, Request},
    };
    use flate2::read::GzDecoder;
    use serde_json::Value;
    use tempfile::TempDir;
    use tower::ServiceExt;

    use super::{
        preset_catalog::{PresetFace, PresetFile, PresetSource},
        *,
    };

    const SAME_ORIGIN: &str = "http://127.0.0.1:5177";
    const SAME_HOST: &str = "127.0.0.1:5177";
    const REGULAR: &[u8] = include_bytes!("fonts/fixtures/GeistMono-Regular.ttf");
    const BOLD: &[u8] = include_bytes!("fonts/fixtures/GeistMono-Bold.otf");

    pub(super) fn fixture_catalog(base: String) -> &'static [PresetFont] {
        fixture_source(PresetSource::Files { base: base.leak() })
    }

    pub(super) fn fixture_source(source: PresetSource) -> &'static [PresetFont] {
        Box::leak(Box::new([PresetFont {
            id: "fixture-mono",
            name: "Fixture Mono",
            role: FontRole::Code,
            nerd_font: false,
            format: FileFormat::Truetype,
            publisher: "local fixture",
            source,
            faces: &[PresetFace {
                weight: FaceWeight::Fixed { weight: 400 },
                file: PresetFile {
                    name: "GeistMono-Regular.ttf",
                    path: "GeistMono-Regular.ttf",
                    bytes: 23792,
                    sha256: "47f6a5bd708c99705dffa0d9d10ea3bc64ad6d3ecbae38eb24721ada20fc95e8",
                },
            }],
            license: PresetFile {
                name: "OFL.txt",
                path: "OFL.txt",
                bytes: 4383,
                sha256: "c683bfbcc7e087f5d37a54ef628f10387c451a83ddc459b151403a164ac46c90",
            },
        }]))
    }

    pub(super) fn fixture_bytes(name: &str) -> Vec<u8> {
        match name {
            "GeistMono-Regular.ttf" => REGULAR.to_vec(),
            "OFL.txt" => include_bytes!("fonts/fixtures/OFL.txt").to_vec(),
            _ => panic!("Unknown font fixture: {name}"),
        }
    }

    fn request(method: Method, uri: &str, body: impl Into<Body>) -> Request<Body> {
        Request::builder()
            .method(method)
            .uri(uri)
            .header(header::ORIGIN, SAME_ORIGIN)
            .header(header::HOST, SAME_HOST)
            .body(body.into())
            .unwrap()
    }

    async fn send(app: &Router, request: Request<Body>) -> (StatusCode, HeaderMap, Bytes) {
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, headers, body)
    }

    async fn json(app: &Router, request: Request<Body>) -> (StatusCode, Value) {
        let (status, _, body) = send(app, request).await;
        (status, serde_json::from_slice(&body).unwrap())
    }

    async fn serve_fixture() -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new().route(
            "/{name}",
            get(|UrlPath(name): UrlPath<String>| async move { fixture_bytes(&name) }),
        );
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        format!("http://{address}/")
    }

    #[tokio::test]
    async fn lists_every_preset_and_the_uploads() {
        let temp = TempDir::new().unwrap();
        let app = super::router(temp.path());

        let (status, fonts) = json(&app, request(Method::GET, "/api/fonts", Body::empty())).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(fonts["presets"].as_array().unwrap().len(), PRESETS.len());
        assert_eq!(
            fonts["presets"][0],
            serde_json::json!({
                "id": "inter",
                "name": "Inter",
                "role": "interface",
                "nerdFont": false,
                "bytes": 352_240,
                "downloadBytes": 356_620,
                "source": "rsms/inter v4.1",
                "state": "absent",
            })
        );
        assert_eq!(fonts["uploads"], serde_json::json!([]));
    }

    #[tokio::test]
    async fn changes_require_a_same_origin_request() {
        let temp = TempDir::new().unwrap();
        let app = super::router(temp.path());
        for (method, uri) in [
            (Method::POST, "/api/fonts/uploads"),
            (Method::POST, "/api/fonts/presets/inter/download"),
            (Method::DELETE, "/api/fonts/presets/inter"),
            (
                Method::DELETE,
                "/api/fonts/uploads/upload-00000000-0000-0000-0000-000000000000",
            ),
        ] {
            let cross = Request::builder()
                .method(method)
                .uri(uri)
                .header(header::ORIGIN, "https://example.com")
                .header(header::HOST, SAME_HOST)
                .body(Body::from(REGULAR))
                .unwrap();
            let (status, error) = json(&app, cross).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{uri}");
            assert_eq!(error["error"]["code"], "fonts_same_origin_required");
        }
        assert!(!temp.path().join("fonts").exists());
    }

    #[tokio::test]
    async fn downloads_a_preset_and_serves_it_until_it_is_removed() {
        let temp = TempDir::new().unwrap();
        let app = router_with_service(FontService::with_catalog(
            temp.path(),
            fixture_catalog(serve_fixture().await),
        ));

        let (status, _) = json(
            &app,
            request(
                Method::POST,
                "/api/fonts/presets/fixture-mono/download",
                Body::empty(),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let (_, fonts) =
                    json(&app, request(Method::GET, "/api/fonts", Body::empty())).await;
                let fixture = fonts["presets"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|preset| preset["id"] == "fixture-mono")
                    .unwrap()
                    .clone();
                if fixture["state"] == "present" {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the preset must download before the deadline");

        let (_, faces) = json(
            &app,
            request(Method::GET, "/api/fonts/fixture-mono/faces", Body::empty()),
        )
        .await;
        assert_eq!(faces["faces"][0]["format"], "truetype");
        let url = faces["faces"][0]["url"].as_str().unwrap();
        let (status, headers, body) = send(&app, request(Method::GET, url, Body::empty())).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CONTENT_TYPE], "font/ttf");
        assert!(!headers.contains_key(header::CONTENT_ENCODING));
        assert_eq!(&body[..], REGULAR);

        let identity = Request::builder()
            .uri(url)
            .header(header::ACCEPT_ENCODING, "br, gzip;q=0")
            .body(Body::empty())
            .unwrap();
        let (_, headers, raw) = send(&app, identity).await;
        assert!(!headers.contains_key(header::CONTENT_ENCODING));
        assert_eq!(&raw[..], REGULAR);

        let encoded = Request::builder()
            .uri(url)
            .header(header::ACCEPT_ENCODING, "gzip")
            .body(Body::empty())
            .unwrap();
        let (_, headers, compressed) = send(&app, encoded).await;
        assert_eq!(headers[header::CONTENT_ENCODING], "gzip");
        let mut decoded = Vec::new();
        GzDecoder::new(&compressed[..])
            .read_to_end(&mut decoded)
            .unwrap();
        assert_eq!(decoded, REGULAR);

        json(
            &app,
            request(
                Method::DELETE,
                "/api/fonts/presets/fixture-mono",
                Body::empty(),
            ),
        )
        .await;
        let (status, _) = json(
            &app,
            request(Method::GET, "/api/fonts/fixture-mono/faces", Body::empty()),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let (status, _, _) = send(&app, request(Method::GET, url, Body::empty())).await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        let (status, _) = json(&app, request(Method::POST, "/api/fonts/uploads", REGULAR)).await;
        assert_eq!(status, StatusCode::OK);
        let (status, _, body) = send(&app, request(Method::GET, url, Body::empty())).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(&body[..], REGULAR);
    }

    #[tokio::test]
    async fn rejects_an_upload_with_the_reason() {
        let temp = TempDir::new().unwrap();
        let app = super::router(temp.path());

        let (status, error) = json(
            &app,
            request(
                Method::POST,
                "/api/fonts/uploads",
                &include_bytes!("fonts/fixtures/GeistMono-Italic.ttf")[..],
            ),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(error["error"]["code"], "font_italic");
        assert_eq!(error["error"]["message"], "Italic fonts are not used.");

        let mut too_large = request(Method::POST, "/api/fonts/uploads", Body::empty());
        too_large.headers_mut().insert(
            header::CONTENT_LENGTH,
            HeaderValue::from(MAX_FONT_UPLOAD_BYTES + 1),
        );
        let (status, error) = json(&app, too_large).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(error["error"]["code"], "font_too_large");
    }

    #[tokio::test]
    async fn uploads_a_code_font_and_serves_its_faces_compressed() {
        let temp = TempDir::new().unwrap();
        let app = super::router(temp.path());

        let (status, uploaded) =
            json(&app, request(Method::POST, "/api/fonts/uploads", REGULAR)).await;
        assert_eq!(status, StatusCode::OK);
        let id = uploaded["font"]["id"].as_str().unwrap().to_string();
        assert_eq!(uploaded["font"]["name"], "Geist Mono");
        assert_eq!(uploaded["font"]["roles"], serde_json::json!(["code"]));
        assert_eq!(uploaded["font"]["missing"], "bold");
        assert_eq!(uploaded["fonts"]["uploads"][0]["id"], id);
        let faces = format!("/api/fonts/{id}/faces");
        let (status, _) = json(&app, request(Method::GET, &faces, Body::empty())).await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        let (_, uploaded) = json(&app, request(Method::POST, "/api/fonts/uploads", BOLD)).await;
        assert_eq!(uploaded["font"]["missing"], Value::Null);
        let (status, headers, body) = send(&app, request(Method::GET, &faces, Body::empty())).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CACHE_CONTROL], "no-cache");
        let faces: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(faces["faces"][0]["weight"], "400");
        assert_eq!(faces["faces"][0]["format"], "truetype");
        assert_eq!(faces["faces"][1]["weight"], "700");
        assert_eq!(faces["faces"][1]["format"], "opentype");

        let url = faces["faces"][0]["url"].as_str().unwrap();
        let compressed = Request::builder()
            .uri(url)
            .header(header::ACCEPT_ENCODING, "br, gzip;q=0.9")
            .body(Body::empty())
            .unwrap();
        let (status, headers, body) = send(&app, compressed).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CONTENT_TYPE], "font/ttf");
        assert_eq!(headers[header::CONTENT_ENCODING], "gzip");
        assert_eq!(headers[header::VARY], "Accept-Encoding");
        assert_eq!(
            headers[header::CACHE_CONTROL],
            "public, max-age=31536000, immutable"
        );
        let mut unpacked = Vec::new();
        GzDecoder::new(&body[..])
            .read_to_end(&mut unpacked)
            .unwrap();
        assert_eq!(unpacked, REGULAR);

        let (_, headers, body) = send(&app, request(Method::GET, url, Body::empty())).await;
        assert!(!headers.contains_key(header::CONTENT_ENCODING));
        assert_eq!(&body[..], REGULAR);

        let (status, fonts) = json(
            &app,
            request(
                Method::DELETE,
                &format!("/api/fonts/uploads/{id}"),
                Body::empty(),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(fonts["uploads"], serde_json::json!([]));
        let (status, _, _) = send(&app, request(Method::GET, url, Body::empty())).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn an_unknown_font_is_not_found() {
        let temp = TempDir::new().unwrap();
        let app = super::router(temp.path());
        for (method, uri) in [
            (Method::POST, "/api/fonts/presets/intel-one-mono/download"),
            (Method::GET, "/api/fonts/intel-one-mono/faces"),
            (Method::GET, "/api/fonts/upload-not-a-uuid/faces"),
            (Method::GET, "/api/fonts/files/0000"),
        ] {
            let (status, error) = json(&app, request(method, uri, Body::empty())).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
            assert_eq!(error["error"]["code"], "font_not_found");
        }
    }
}
