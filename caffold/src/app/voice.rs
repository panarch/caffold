use std::{io::Cursor, path::Path, str::FromStr, sync::Arc, time::Duration};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path as PathParam, State},
    http::{HeaderMap, StatusCode, header, uri::Authority},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
};
use hound::{SampleFormat, WavReader};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use tracing::{error, warn};

use keys::{ApiKeyStore, KeyStoreError};
use keywords::{KeywordError, KeywordStore};
use settings::VoiceSettingsStore;
use whisper::Whisper;

mod gemini;
mod grok;
pub(super) mod keys;
mod keywords;
mod openai;
mod settings;
mod whisper;

pub(super) fn router(data_dir: &Path) -> Router {
    router_with_service(VoiceService::new(data_dir))
}

fn router_with_service(service: VoiceService) -> Router {
    Router::new()
        .route("/api/voice/status", get(voice_status))
        .route("/api/voice/settings", get(voice_settings))
        .route("/api/voice/provider", put(select_voice_provider))
        .route("/api/voice/model", delete(remove_voice_model))
        .route("/api/voice/model/install", post(install_voice_model))
        .route(
            "/api/voice/keys/{provider}",
            put(store_voice_key).delete(remove_voice_key),
        )
        .route("/api/voice/keywords", put(save_voice_keywords))
        .route(
            "/api/voice/transcribe",
            post(transcribe_voice).layer(DefaultBodyLimit::max(MAX_AUDIO_BYTES)),
        )
        .with_state(service)
}

async fn voice_status(
    State(service): State<VoiceService>,
) -> Result<Json<VoiceStatusResponse>, VoiceApiError> {
    service.status().await.map(Json)
}

async fn voice_settings(
    State(service): State<VoiceService>,
) -> Result<Json<VoiceSettingsResponse>, VoiceApiError> {
    service.settings().await.map(Json)
}

async fn select_voice_provider(
    State(service): State<VoiceService>,
    headers: HeaderMap,
    Json(request): Json<SelectProviderRequest>,
) -> Result<Json<VoiceSettingsResponse>, VoiceApiError> {
    require_same_origin(&headers)?;
    service.select_provider(request.provider).await.map(Json)
}

async fn remove_voice_model(
    State(service): State<VoiceService>,
    headers: HeaderMap,
) -> Result<Json<VoiceSettingsResponse>, VoiceApiError> {
    require_same_origin(&headers)?;
    service.remove_model().await.map(Json)
}

async fn install_voice_model(
    State(service): State<VoiceService>,
    headers: HeaderMap,
) -> Result<Json<VoiceSettingsResponse>, VoiceApiError> {
    require_same_origin(&headers)?;
    service.start_model_download().await.map(Json)
}

async fn store_voice_key(
    State(service): State<VoiceService>,
    PathParam(provider): PathParam<CloudProvider>,
    headers: HeaderMap,
    Json(request): Json<StoreKeyRequest>,
) -> Result<Json<VoiceSettingsResponse>, VoiceApiError> {
    require_same_origin(&headers)?;
    service.store_key(provider, &request.key).await.map(Json)
}

async fn remove_voice_key(
    State(service): State<VoiceService>,
    PathParam(provider): PathParam<CloudProvider>,
    headers: HeaderMap,
) -> Result<Json<VoiceSettingsResponse>, VoiceApiError> {
    require_same_origin(&headers)?;
    service.remove_key(provider).await.map(Json)
}

async fn save_voice_keywords(
    State(service): State<VoiceService>,
    headers: HeaderMap,
    Json(request): Json<SaveKeywordsRequest>,
) -> Result<Json<VoiceSettingsResponse>, VoiceApiError> {
    require_same_origin(&headers)?;
    service.save_keywords(&request.keywords).await.map(Json)
}

async fn transcribe_voice(
    State(service): State<VoiceService>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<VoiceTranscriptResponse>, VoiceApiError> {
    if headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        != Some("audio/wav")
    {
        return Err(VoiceApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_voice_audio",
            "Send the recording as audio/wav.",
        ));
    }
    service.transcribe(body).await.map(Json)
}

const MAX_AUDIO_BYTES: usize = 10 * 1024 * 1024;
const AUDIO_SAMPLE_RATE: u32 = 16_000;
const MAX_AUDIO_SECONDS: usize = 5 * 60;
const MAX_AUDIO_SAMPLES: usize = AUDIO_SAMPLE_RATE as usize * MAX_AUDIO_SECONDS;
const PROVIDER_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

/// The speech-to-text provider that transcribes a recording.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum VoiceProvider {
    Whisper,
    Openai,
    Gemini,
    Grok,
}

/// A provider reached over HTTPS with an API key the user entered.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum CloudProvider {
    Openai,
    Gemini,
    Grok,
}

impl CloudProvider {
    fn name(self) -> &'static str {
        match self {
            Self::Openai => "OpenAI",
            Self::Gemini => "Gemini",
            Self::Grok => "Grok",
        }
    }
}

/// Why a cloud provider returned no transcript.
#[derive(Debug, PartialEq, Eq)]
enum ProviderFailure {
    KeyRejected,
    RateLimited,
    Rejected,
    Unavailable,
    UnexpectedResponse,
}

#[derive(Clone)]
struct ProviderEndpoints {
    openai: String,
    gemini: String,
    grok: String,
}

impl ProviderEndpoints {
    fn public() -> Self {
        Self {
            openai: openai::API_BASE.to_string(),
            gemini: gemini::API_BASE.to_string(),
            grok: grok::API_BASE.to_string(),
        }
    }
}

#[derive(Clone)]
struct VoiceService {
    inner: Arc<VoiceServiceInner>,
}

struct VoiceServiceInner {
    client: reqwest::Client,
    endpoints: ProviderEndpoints,
    keys: ApiKeyStore,
    keywords: KeywordStore,
    settings: VoiceSettingsStore,
    whisper: Arc<Whisper>,
}

impl VoiceService {
    fn new(data_dir: &Path) -> Self {
        let client = reqwest::Client::new();
        let whisper = Whisper::new(data_dir, client.clone());
        Self::with_providers(data_dir, client, whisper, ProviderEndpoints::public())
    }

    fn with_providers(
        data_dir: &Path,
        client: reqwest::Client,
        whisper: Whisper,
        endpoints: ProviderEndpoints,
    ) -> Self {
        let voice_dir = data_dir.join("voice");
        Self {
            inner: Arc::new(VoiceServiceInner {
                client,
                endpoints,
                keys: ApiKeyStore::open(voice_dir.clone()),
                keywords: KeywordStore::open(voice_dir.clone()),
                settings: VoiceSettingsStore::open(voice_dir),
                whisper: Arc::new(whisper),
            }),
        }
    }

    async fn status(&self) -> Result<VoiceStatusResponse, VoiceApiError> {
        let provider = self.provider()?;
        let ready = match provider {
            VoiceProvider::Whisper => self.inner.whisper.is_installed().await,
            VoiceProvider::Openai => self.key_configured(CloudProvider::Openai)?,
            VoiceProvider::Gemini => self.key_configured(CloudProvider::Gemini)?,
            VoiceProvider::Grok => self.key_configured(CloudProvider::Grok)?,
        };
        Ok(VoiceStatusResponse {
            provider,
            ready,
            max_recording_seconds: MAX_AUDIO_SECONDS,
        })
    }

    async fn settings(&self) -> Result<VoiceSettingsResponse, VoiceApiError> {
        let selected = self.provider()?;
        let openai = CloudProviderSettings {
            model: openai::MODEL,
            key_configured: self.key_configured(CloudProvider::Openai)?,
        };
        let gemini = CloudProviderSettings {
            model: gemini::MODEL,
            key_configured: self.key_configured(CloudProvider::Gemini)?,
        };
        let grok = CloudProviderSettings {
            model: grok::MODEL,
            key_configured: self.key_configured(CloudProvider::Grok)?,
        };
        Ok(VoiceSettingsResponse {
            selected,
            whisper: self.inner.whisper.settings().await,
            openai,
            gemini,
            grok,
            keywords: self.keywords()?,
        })
    }

    async fn select_provider(
        &self,
        provider: VoiceProvider,
    ) -> Result<VoiceSettingsResponse, VoiceApiError> {
        self.inner
            .settings
            .select(provider)
            .map_err(|error| VoiceApiError::internal("voice_settings_write_failed", error))?;
        if provider != VoiceProvider::Whisper {
            self.inner.whisper.release_model().await;
        }
        self.settings().await
    }

    async fn remove_model(&self) -> Result<VoiceSettingsResponse, VoiceApiError> {
        self.inner.whisper.remove_model().await?;
        self.settings().await
    }

    async fn start_model_download(&self) -> Result<VoiceSettingsResponse, VoiceApiError> {
        self.inner.whisper.start_download().await?;
        self.settings().await
    }

    async fn store_key(
        &self,
        provider: CloudProvider,
        key: &str,
    ) -> Result<VoiceSettingsResponse, VoiceApiError> {
        self.inner
            .keys
            .store(provider, key)
            .map_err(VoiceApiError::keys)?;
        self.settings().await
    }

    async fn remove_key(
        &self,
        provider: CloudProvider,
    ) -> Result<VoiceSettingsResponse, VoiceApiError> {
        self.inner
            .keys
            .remove(provider)
            .map_err(VoiceApiError::keys)?;
        self.settings().await
    }

    async fn save_keywords(
        &self,
        lines: &[String],
    ) -> Result<VoiceSettingsResponse, VoiceApiError> {
        self.inner
            .keywords
            .save(lines)
            .map_err(VoiceApiError::keywords)?;
        self.settings().await
    }

    async fn transcribe(&self, wav: Bytes) -> Result<VoiceTranscriptResponse, VoiceApiError> {
        let samples = decode_wav(&wav)?;
        let provider = self.provider()?;
        let text = match provider {
            VoiceProvider::Whisper => {
                self.inner
                    .whisper
                    .transcribe(samples, || {
                        self.inner.settings.provider() == Ok(VoiceProvider::Whisper)
                    })
                    .await?
            }
            VoiceProvider::Openai => self.transcribe_remotely(CloudProvider::Openai, wav).await?,
            VoiceProvider::Gemini => self.transcribe_remotely(CloudProvider::Gemini, wav).await?,
            VoiceProvider::Grok => self.transcribe_remotely(CloudProvider::Grok, wav).await?,
        };
        Ok(VoiceTranscriptResponse { text, provider })
    }

    async fn transcribe_remotely(
        &self,
        provider: CloudProvider,
        wav: Bytes,
    ) -> Result<String, VoiceApiError> {
        let key = self
            .inner
            .keys
            .key(provider)
            .map_err(VoiceApiError::keys)?
            .ok_or_else(|| {
                VoiceApiError::not_ready(format!(
                    "Add your {} API key in Settings → Voice Input.",
                    provider.name()
                ))
            })?;
        let keywords = self.keywords()?;
        let (client, endpoints) = (&self.inner.client, &self.inner.endpoints);
        let transcript = match provider {
            CloudProvider::Openai => {
                openai::transcribe(client, &endpoints.openai, &key, &keywords, wav).await
            }
            CloudProvider::Gemini => {
                gemini::transcribe(client, &endpoints.gemini, &key, &keywords, wav).await
            }
            CloudProvider::Grok => {
                grok::transcribe(client, &endpoints.grok, &key, &keywords, wav).await
            }
        };
        transcript.map_err(|failure| VoiceApiError::provider(provider, failure))
    }

    fn provider(&self) -> Result<VoiceProvider, VoiceApiError> {
        self.inner
            .settings
            .provider()
            .map_err(VoiceApiError::settings_unavailable)
    }

    fn key_configured(&self, provider: CloudProvider) -> Result<bool, VoiceApiError> {
        self.inner
            .keys
            .is_configured(provider)
            .map_err(VoiceApiError::keys)
    }

    fn keywords(&self) -> Result<Vec<String>, VoiceApiError> {
        self.inner
            .keywords
            .keywords()
            .map_err(VoiceApiError::keywords)
    }
}

fn decode_wav(bytes: &[u8]) -> Result<Vec<i16>, VoiceApiError> {
    let reader = WavReader::new(Cursor::new(bytes)).map_err(|error| {
        VoiceApiError::bad_audio(format!("The recording is not a valid WAV file: {error}"))
    })?;
    let spec = reader.spec();
    if spec.channels != 1
        || spec.sample_rate != AUDIO_SAMPLE_RATE
        || spec.bits_per_sample != 16
        || spec.sample_format != SampleFormat::Int
    {
        return Err(VoiceApiError::bad_audio(
            "Use 16 kHz mono 16-bit PCM WAV audio.".to_string(),
        ));
    }
    if reader.duration() as usize > MAX_AUDIO_SAMPLES {
        return Err(VoiceApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "voice_recording_too_long",
            format!("Recordings must be {MAX_AUDIO_SECONDS} seconds or shorter."),
        ));
    }

    let samples = reader
        .into_samples::<i16>()
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| VoiceApiError::bad_audio(format!("Invalid PCM samples: {error}")))?;
    if samples.is_empty() {
        return Err(VoiceApiError::bad_audio(
            "The recording did not contain any audio samples.".to_string(),
        ));
    }
    Ok(samples)
}

/// What the Composer and the macOS menu need to offer voice input.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoiceStatusResponse {
    provider: VoiceProvider,
    ready: bool,
    max_recording_seconds: usize,
}

/// What Settings → Voice Input manages. Key values never appear here.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoiceSettingsResponse {
    selected: VoiceProvider,
    whisper: WhisperSettings,
    openai: CloudProviderSettings,
    gemini: CloudProviderSettings,
    grok: CloudProviderSettings,
    keywords: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WhisperSettings {
    model: String,
    revision: String,
    bytes: u64,
    installed: bool,
    loaded: bool,
    downloading: bool,
    download_error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CloudProviderSettings {
    model: &'static str,
    key_configured: bool,
}

#[derive(Debug, Serialize)]
struct VoiceTranscriptResponse {
    text: String,
    provider: VoiceProvider,
}

#[derive(Deserialize)]
struct SelectProviderRequest {
    provider: VoiceProvider,
}

#[derive(Deserialize)]
struct StoreKeyRequest {
    key: String,
}

#[derive(Deserialize)]
struct SaveKeywordsRequest {
    keywords: Vec<String>,
}

#[derive(Debug)]
struct VoiceApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl VoiceApiError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
        }
    }

    fn bad_audio(message: String) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_voice_audio", message)
    }

    /// The selected provider cannot transcribe until Settings → Voice Input fixes it.
    fn not_ready(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, "voice_provider_not_ready", message)
    }

    fn provider(provider: CloudProvider, failure: ProviderFailure) -> Self {
        let name = provider.name();
        warn!(provider = name, ?failure, "cloud transcription failed");
        let failed = |message: String| {
            Self::new(
                StatusCode::BAD_GATEWAY,
                "voice_transcription_failed",
                message,
            )
        };
        match failure {
            ProviderFailure::KeyRejected => Self::not_ready(format!(
                "{name} rejected the API key. Update it in Settings → Voice Input."
            )),
            ProviderFailure::RateLimited => {
                failed(format!("{name} rate limit or quota was reached."))
            }
            ProviderFailure::Rejected => {
                failed(format!("{name} could not transcribe this recording."))
            }
            ProviderFailure::Unavailable => failed(format!("Caffold could not reach {name}.")),
            ProviderFailure::UnexpectedResponse => failed(format!(
                "{name} returned a response Caffold could not read."
            )),
        }
    }

    fn settings_unavailable(detail: String) -> Self {
        error!(%detail, "voice settings are unreadable");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "voice_settings_unavailable",
            "Caffold could not read its voice settings.",
        )
    }

    fn keys(error: KeyStoreError) -> Self {
        match error {
            KeyStoreError::Unreadable(detail) => Self::settings_unavailable(detail),
            KeyStoreError::InvalidKey(message) => {
                Self::new(StatusCode::BAD_REQUEST, "invalid_voice_key", message)
            }
            KeyStoreError::Write(error) => Self::internal("voice_settings_write_failed", error),
        }
    }

    fn keywords(error: KeywordError) -> Self {
        match error {
            KeywordError::Unreadable(detail) => Self::settings_unavailable(detail),
            refused @ (KeywordError::TooMany
            | KeywordError::TooLong(_)
            | KeywordError::ForbiddenCharacter(_)) => Self::new(
                StatusCode::BAD_REQUEST,
                "invalid_voice_keywords",
                refused.to_string(),
            ),
            KeywordError::Write(error) => Self::internal("voice_settings_write_failed", error),
        }
    }

    fn same_origin_required() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            "voice_same_origin_required",
            "Voice settings changes require a same-origin request.",
        )
    }

    fn internal(code: &'static str, error: impl std::fmt::Display) -> Self {
        error!(%error, "voice service failure");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            code,
            "Caffold's voice service encountered an internal error.",
        )
    }
}

#[derive(Serialize)]
struct VoiceErrorResponse {
    error: VoiceErrorBody,
}

#[derive(Serialize)]
struct VoiceErrorBody {
    code: &'static str,
    message: String,
}

impl IntoResponse for VoiceApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(VoiceErrorResponse {
                error: VoiceErrorBody {
                    code: self.code,
                    message: self.message,
                },
            }),
        )
            .into_response()
    }
}

fn require_same_origin(headers: &HeaderMap) -> Result<(), VoiceApiError> {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok());
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok());
    match (origin, host) {
        (Some(origin), Some(host)) if same_origin_host(origin, host) => Ok(()),
        _ => Err(VoiceApiError::same_origin_required()),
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
    use axum::{body::Body, http::Request};
    use tempfile::TempDir;
    use tower::ServiceExt;

    use super::*;

    const SAME_ORIGIN: &str = "http://127.0.0.1:5177";
    const SAME_HOST: &str = "127.0.0.1:5177";

    fn wav_bytes(samples: &[i16], sample_rate: u32, channels: u16) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = hound::WavWriter::new(
                &mut cursor,
                hound::WavSpec {
                    channels,
                    sample_rate,
                    bits_per_sample: 16,
                    sample_format: SampleFormat::Int,
                },
            )
            .unwrap();
            for sample in samples {
                writer.write_sample(*sample).unwrap();
            }
            writer.finalize().unwrap();
        }
        cursor.into_inner()
    }

    pub(super) fn short_recording() -> Bytes {
        Bytes::from(wav_bytes(&[0; 1_600], 16_000, 1))
    }

    pub(super) fn unreachable_endpoints() -> ProviderEndpoints {
        ProviderEndpoints {
            openai: "http://127.0.0.1:9".to_string(),
            gemini: "http://127.0.0.1:9".to_string(),
            grok: "http://127.0.0.1:9".to_string(),
        }
    }

    pub(super) fn service_with(
        temp: &TempDir,
        whisper: Whisper,
        endpoints: ProviderEndpoints,
    ) -> VoiceService {
        VoiceService::with_providers(temp.path(), reqwest::Client::new(), whisper, endpoints)
    }

    fn uninstalled_service(temp: &TempDir) -> VoiceService {
        service_with(
            temp,
            Whisper::test_model(temp.path()),
            unreachable_endpoints(),
        )
    }

    pub(super) async fn serve(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        format!("http://{address}")
    }

    #[tokio::test]
    async fn readiness_follows_the_selected_provider() {
        let temp = TempDir::new().unwrap();
        let service = uninstalled_service(&temp);

        let status = service.status().await.unwrap();
        assert_eq!(
            (status.provider, status.ready),
            (VoiceProvider::Whisper, false)
        );

        service
            .select_provider(VoiceProvider::Gemini)
            .await
            .unwrap();
        assert!(!service.status().await.unwrap().ready);

        service
            .store_key(CloudProvider::Gemini, "gemini-key")
            .await
            .unwrap();
        assert!(service.status().await.unwrap().ready);

        service.remove_key(CloudProvider::Gemini).await.unwrap();
        assert!(!service.status().await.unwrap().ready);

        service
            .select_provider(VoiceProvider::Openai)
            .await
            .unwrap();
        assert!(!service.status().await.unwrap().ready);
        service
            .store_key(CloudProvider::Openai, "sk-test")
            .await
            .unwrap();
        assert!(service.status().await.unwrap().ready);

        service.select_provider(VoiceProvider::Grok).await.unwrap();
        assert!(!service.status().await.unwrap().ready);
        service
            .store_key(CloudProvider::Grok, "xai-test")
            .await
            .unwrap();
        assert!(service.status().await.unwrap().ready);
    }

    #[tokio::test]
    async fn settings_report_the_model_each_provider_uses() {
        let temp = TempDir::new().unwrap();
        let app = router_with_service(uninstalled_service(&temp));

        let (status, settings) = send(
            &app,
            Request::get("/api/voice/settings")
                .body(Body::empty())
                .unwrap(),
        )
        .await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(settings["whisper"]["model"], "test-small");
        assert_eq!(settings["whisper"]["revision"], "test-revision");
        assert_eq!(settings["openai"]["model"], "gpt-transcribe");
        assert_eq!(settings["gemini"]["model"], "gemini-transcribe-1");
        assert_eq!(settings["grok"]["model"], "grok-voice-transcribe-2.0");
    }

    #[tokio::test]
    async fn an_unreadable_key_file_is_reported_without_its_contents() {
        let temp = TempDir::new().unwrap();
        let voice_dir = temp.path().join("voice");
        std::fs::create_dir_all(&voice_dir).unwrap();
        std::fs::write(voice_dir.join("keys.json"), r#""sk-unreadable-secret""#).unwrap();
        let app = router_with_service(uninstalled_service(&temp));

        let (status, body) = send(
            &app,
            Request::get("/api/voice/settings")
                .body(Body::empty())
                .unwrap(),
        )
        .await;

        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(body["error"]["code"], "voice_settings_unavailable");
        assert!(!body.to_string().contains("sk-unreadable-secret"));
    }

    #[tokio::test]
    async fn an_unreadable_keyword_file_stops_cloud_transcription_but_not_whisper() {
        let temp = TempDir::new().unwrap();
        let voice_dir = temp.path().join("voice");
        std::fs::create_dir_all(&voice_dir).unwrap();
        std::fs::write(voice_dir.join("keywords.json"), "{ not json").unwrap();
        let service = service_with(
            &temp,
            Whisper::installed_test_model(temp.path()),
            unreachable_endpoints(),
        );

        assert_eq!(
            service.settings().await.unwrap_err().code,
            "voice_settings_unavailable"
        );
        assert_eq!(
            service.transcribe(short_recording()).await.unwrap().text,
            "테스트 transcript"
        );

        service
            .inner
            .settings
            .select(VoiceProvider::Openai)
            .unwrap();
        service
            .inner
            .keys
            .store(CloudProvider::Openai, "sk-test")
            .unwrap();
        let error = service.transcribe(short_recording()).await.unwrap_err();

        assert_eq!(error.code, "voice_settings_unavailable");
    }

    async fn send(app: &Router, request: Request<Body>) -> (StatusCode, serde_json::Value) {
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), MAX_AUDIO_BYTES)
            .await
            .unwrap();
        (
            status,
            serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null),
        )
    }

    fn settings_change(method: &str, uri: &str, body: &str, same_origin: bool) -> Request<Body> {
        let mut request = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::HOST, SAME_HOST)
            .header(header::CONTENT_TYPE, "application/json");
        if same_origin {
            request = request.header(header::ORIGIN, SAME_ORIGIN);
        }
        request.body(Body::from(body.to_string())).unwrap()
    }

    #[tokio::test]
    async fn setting_changes_require_a_same_origin_request() {
        let temp = TempDir::new().unwrap();
        let app = router_with_service(uninstalled_service(&temp));
        let changes = [
            ("PUT", "/api/voice/provider", r#"{"provider":"openai"}"#),
            ("PUT", "/api/voice/keys/openai", r#"{"key":"sk-test"}"#),
            ("DELETE", "/api/voice/keys/openai", ""),
            ("PUT", "/api/voice/keywords", r#"{"keywords":["Caffold"]}"#),
            ("POST", "/api/voice/model/install", ""),
            ("DELETE", "/api/voice/model", ""),
        ];

        for (method, uri, body) in changes {
            let (status, rejected) = send(&app, settings_change(method, uri, body, false)).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{method} {uri}");
            assert_eq!(rejected["error"]["code"], "voice_same_origin_required");
        }
        assert!(!temp.path().join("voice").exists());
        assert!(!temp.path().join("models").exists());

        for (method, uri, body) in changes {
            let (status, _) = send(&app, settings_change(method, uri, body, true)).await;
            assert_eq!(status, StatusCode::OK, "{method} {uri}");
        }
        let (_, settings) = send(
            &app,
            Request::get("/api/voice/settings")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(settings["selected"], "openai");
        assert_eq!(settings["keywords"], serde_json::json!(["Caffold"]));
        assert_eq!(settings["whisper"]["downloading"], false);
    }

    #[test]
    fn origin_validation_matches_host_and_rejects_cross_origin_inputs() {
        assert!(same_origin_host("http://localhost:5178", "localhost:5178"));
        assert!(same_origin_host("https://Example.test", "example.test"));
        assert!(same_origin_host("http://[::1]:5178", "[::1]:5178"));
        assert!(same_origin_host("https://example.test", "example.test:443"));

        assert!(!same_origin_host("https://evil.test", "example.test"));
        assert!(!same_origin_host("null", "example.test"));
        assert!(!same_origin_host(
            "https://example.test:8443",
            "example.test:9443"
        ));
        assert!(!same_origin_host(
            "https://example.test:8443",
            "example.test"
        ));
        assert!(!same_origin_host(
            "https://user@example.test",
            "example.test"
        ));
        assert!(!same_origin_host(
            "https://example.test/app",
            "example.test"
        ));
        assert!(!same_origin_host("file://example.test", "example.test"));
        assert!(!same_origin_host("https://example.test", "example test"));
    }

    #[tokio::test]
    async fn a_stored_key_is_reported_as_configured_but_never_returned() {
        let temp = TempDir::new().unwrap();
        let app = router_with_service(uninstalled_service(&temp));
        let secret = "sk-never-returned-0123456789";

        let (status, stored) = send(
            &app,
            settings_change(
                "PUT",
                "/api/voice/keys/openai",
                &format!(r#"{{"key":"{secret}"}}"#),
                true,
            ),
        )
        .await;
        let (_, settings) = send(
            &app,
            Request::get("/api/voice/settings")
                .body(Body::empty())
                .unwrap(),
        )
        .await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(stored["openai"]["keyConfigured"], true);
        assert_eq!(stored["gemini"]["keyConfigured"], false);
        assert_eq!(stored["grok"]["keyConfigured"], false);
        assert_eq!(settings["openai"]["keyConfigured"], true);
        for body in [&stored, &settings] {
            assert!(!body.to_string().contains(secret));
        }

        let (status, rejected) = send(
            &app,
            settings_change("PUT", "/api/voice/keys/gemini", r#"{"key":"  "}"#, true),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(rejected["error"]["code"], "invalid_voice_key");
    }

    #[tokio::test]
    async fn saved_keywords_come_back_tidied_and_a_refusal_names_its_reason() {
        let temp = TempDir::new().unwrap();
        let app = router_with_service(uninstalled_service(&temp));
        let settings = || {
            Request::get("/api/voice/settings")
                .body(Body::empty())
                .unwrap()
        };

        let (_, fresh) = send(&app, settings()).await;
        assert_eq!(fresh["keywords"], serde_json::json!([]));

        let (status, saved) = send(
            &app,
            settings_change(
                "PUT",
                "/api/voice/keywords",
                r#"{"keywords":["  Caffold ","","GlueSQL","Caffold"]}"#,
                true,
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(saved["keywords"], serde_json::json!(["Caffold", "GlueSQL"]));

        let (status, refused) = send(
            &app,
            settings_change(
                "PUT",
                "/api/voice/keywords",
                r#"{"keywords":["<Caffold>"]}"#,
                true,
            ),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(refused["error"]["code"], "invalid_voice_keywords");
        assert_eq!(
            refused["error"]["message"],
            r#"Keywords cannot contain <, >, or a line break: "<Caffold>"."#
        );
        let (_, kept) = send(&app, settings()).await;
        assert_eq!(kept["keywords"], serde_json::json!(["Caffold", "GlueSQL"]));
    }

    #[tokio::test]
    async fn keywords_that_cannot_be_written_are_an_internal_error() {
        let temp = TempDir::new().unwrap();
        std::fs::write(temp.path().join("voice"), "not a directory").unwrap();
        let app = router_with_service(uninstalled_service(&temp));

        let (status, body) = send(
            &app,
            settings_change(
                "PUT",
                "/api/voice/keywords",
                r#"{"keywords":["Caffold"]}"#,
                true,
            ),
        )
        .await;

        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(body["error"]["code"], "voice_settings_write_failed");
    }

    #[tokio::test]
    async fn voice_routes_enforce_content_type_and_body_limit() {
        let temp = TempDir::new().unwrap();
        let app = router_with_service(service_with(
            &temp,
            Whisper::installed_test_model(temp.path()),
            unreachable_endpoints(),
        ));

        let (status, voice) = send(
            &app,
            Request::get("/api/voice/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            voice,
            serde_json::json!({
                "provider": "whisper",
                "ready": true,
                "maxRecordingSeconds": MAX_AUDIO_SECONDS,
            })
        );

        let (status, transcript) = send(
            &app,
            Request::post("/api/voice/transcribe")
                .header(header::CONTENT_TYPE, "audio/wav")
                .body(Body::from(wav_bytes(&[0; 1_600], 16_000, 1)))
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(transcript["text"], "테스트 transcript");
        assert_eq!(transcript["provider"], "whisper");

        let (status, _) = send(
            &app,
            Request::post("/api/voice/transcribe")
                .body(Body::from("not audio"))
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);

        let (status, _) = send(
            &app,
            Request::post("/api/voice/transcribe")
                .header(header::CONTENT_TYPE, "audio/wav")
                .body(Body::from(vec![0; MAX_AUDIO_BYTES + 1]))
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[test]
    fn rejects_audio_outside_the_browser_wav_contract() {
        let error = decode_wav(&wav_bytes(&[0, 0], 48_000, 1)).unwrap_err();
        assert_eq!(error.code, "invalid_voice_audio");

        let error = decode_wav(&wav_bytes(&[0, 0], 16_000, 2)).unwrap_err();
        assert_eq!(error.code, "invalid_voice_audio");

        let error = decode_wav(b"not wave audio").unwrap_err();
        assert_eq!(error.code, "invalid_voice_audio");

        let error = decode_wav(&wav_bytes(&vec![0; MAX_AUDIO_SAMPLES + 1], 16_000, 1)).unwrap_err();
        assert_eq!(error.code, "voice_recording_too_long");

        let error = decode_wav(&wav_bytes(&[], 16_000, 1)).unwrap_err();
        assert_eq!(error.code, "invalid_voice_audio");
        assert_eq!(
            error.message,
            "The recording did not contain any audio samples."
        );
    }

    #[test]
    fn decodes_exact_browser_wav_contract() {
        let samples = decode_wav(&wav_bytes(&[i16::MIN, 0, i16::MAX], 16_000, 1)).unwrap();
        assert_eq!(samples, [i16::MIN, 0, i16::MAX]);
    }

    #[tokio::test]
    async fn a_missing_key_is_a_readiness_problem() {
        let temp = TempDir::new().unwrap();
        let service = uninstalled_service(&temp);
        service
            .select_provider(VoiceProvider::Openai)
            .await
            .unwrap();

        let error = service.transcribe(short_recording()).await.unwrap_err();

        assert_eq!(error.status, StatusCode::CONFLICT);
        assert_eq!(error.code, "voice_provider_not_ready");
        assert_eq!(
            error.message,
            "Add your OpenAI API key in Settings → Voice Input."
        );
    }

    async fn cloud_service(
        temp: &TempDir,
        openai_status: StatusCode,
        openai_body: &'static str,
    ) -> VoiceService {
        let openai = serve(Router::new().route(
            "/v1/audio/transcriptions",
            post(move || async move { (openai_status, openai_body) }),
        ))
        .await;
        let service = service_with(
            temp,
            Whisper::test_model(temp.path()),
            ProviderEndpoints {
                openai,
                gemini: "http://127.0.0.1:9".to_string(),
                grok: "http://127.0.0.1:9".to_string(),
            },
        );
        service
            .select_provider(VoiceProvider::Openai)
            .await
            .unwrap();
        service
            .store_key(CloudProvider::Openai, "sk-rejected-secret")
            .await
            .unwrap();
        service
    }

    #[tokio::test]
    async fn transcribes_with_the_selected_cloud_provider() {
        let temp = TempDir::new().unwrap();
        let service =
            cloud_service(&temp, StatusCode::OK, r#"{"text":"클라우드 transcript"}"#).await;

        let transcript = service.transcribe(short_recording()).await.unwrap();

        assert_eq!(transcript.text, "클라우드 transcript");
        assert_eq!(transcript.provider, VoiceProvider::Openai);
    }

    #[tokio::test]
    async fn a_rejected_cloud_key_leads_back_to_settings_without_the_provider_response() {
        let temp = TempDir::new().unwrap();
        let service = cloud_service(
            &temp,
            StatusCode::UNAUTHORIZED,
            r#"{"error":{"message":"Incorrect API key provided: sk-rejected-secret.","type":"invalid_request_error","param":null,"code":"invalid_api_key"}}"#,
        )
        .await;

        let error = service.transcribe(short_recording()).await.unwrap_err();

        assert_eq!(error.code, "voice_provider_not_ready");
        assert!(!error.message.contains("sk-rejected-secret"));
        assert_eq!(
            error.message,
            "OpenAI rejected the API key. Update it in Settings → Voice Input."
        );
    }

    #[tokio::test]
    async fn reports_each_non_key_cloud_failure_with_its_own_message() {
        for (status, body, message) in [
            (
                StatusCode::TOO_MANY_REQUESTS,
                r#"{"error":{"message":"Quota exceeded for sk-rejected-secret."}}"#,
                "OpenAI rate limit or quota was reached.",
            ),
            (
                StatusCode::BAD_REQUEST,
                "",
                "OpenAI could not transcribe this recording.",
            ),
            (
                StatusCode::SERVICE_UNAVAILABLE,
                "",
                "Caffold could not reach OpenAI.",
            ),
            (
                StatusCode::OK,
                "not json",
                "OpenAI returned a response Caffold could not read.",
            ),
        ] {
            let temp = TempDir::new().unwrap();
            let service = cloud_service(&temp, status, body).await;

            let error = service.transcribe(short_recording()).await.unwrap_err();

            assert_eq!(error.status, StatusCode::BAD_GATEWAY, "{status}");
            assert_eq!(error.code, "voice_transcription_failed");
            assert_eq!(error.message, message);
        }
    }

    #[tokio::test]
    async fn transcribes_with_gemini_when_it_is_selected() {
        let temp = TempDir::new().unwrap();
        let gemini = serve(Router::new().route(
            "/v1beta/interactions",
            post(|| async {
                r#"{"status":"completed","steps":[{"type":"model_output","content":[{"type":"text","text":"제미나이 transcript"}]}]}"#
            }),
        ))
        .await;
        let service = service_with(
            &temp,
            Whisper::test_model(temp.path()),
            ProviderEndpoints {
                openai: "http://127.0.0.1:9".to_string(),
                gemini,
                grok: "http://127.0.0.1:9".to_string(),
            },
        );
        service
            .select_provider(VoiceProvider::Gemini)
            .await
            .unwrap();
        service
            .store_key(CloudProvider::Gemini, "gemini-key")
            .await
            .unwrap();

        let transcript = service.transcribe(short_recording()).await.unwrap();

        assert_eq!(transcript.text, "제미나이 transcript");
        assert_eq!(transcript.provider, VoiceProvider::Gemini);
    }

    async fn grok_service(
        temp: &TempDir,
        grok_status: StatusCode,
        grok_body: &'static str,
    ) -> VoiceService {
        let grok = serve(Router::new().route(
            "/v1/stt",
            post(move || async move { (grok_status, grok_body) }),
        ))
        .await;
        service_with(
            temp,
            Whisper::test_model(temp.path()),
            ProviderEndpoints {
                grok,
                ..unreachable_endpoints()
            },
        )
    }

    #[tokio::test]
    async fn transcribes_with_grok_once_it_is_chosen_over_http() {
        let temp = TempDir::new().unwrap();
        let app = router_with_service(
            grok_service(&temp, StatusCode::OK, r#"{"text":"그록 transcript"}"#).await,
        );
        for (uri, body) in [
            ("/api/voice/provider", r#"{"provider":"grok"}"#),
            ("/api/voice/keys/grok", r#"{"key":"xai-test"}"#),
        ] {
            let (status, _) = send(&app, settings_change("PUT", uri, body, true)).await;
            assert_eq!(status, StatusCode::OK, "{uri}");
        }

        let (status, transcript) = send(
            &app,
            Request::post("/api/voice/transcribe")
                .header(header::CONTENT_TYPE, "audio/wav")
                .body(Body::from(wav_bytes(&[0; 1_600], 16_000, 1)))
                .unwrap(),
        )
        .await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            transcript,
            serde_json::json!({ "text": "그록 transcript", "provider": "grok" })
        );
    }

    #[tokio::test]
    async fn sends_the_saved_keywords_with_a_cloud_recording() {
        let temp = TempDir::new().unwrap();
        let received = Arc::new(std::sync::Mutex::new(Vec::new()));
        let grok = serve(Router::new().route(
            "/v1/stt",
            post({
                let received = received.clone();
                move |body: Bytes| async move {
                    *received.lock().unwrap() = body.to_vec();
                    r#"{"text":"Caffold"}"#
                }
            }),
        ))
        .await;
        let service = service_with(
            &temp,
            Whisper::test_model(temp.path()),
            ProviderEndpoints {
                grok,
                ..unreachable_endpoints()
            },
        );
        service.select_provider(VoiceProvider::Grok).await.unwrap();
        service
            .store_key(CloudProvider::Grok, "xai-test")
            .await
            .unwrap();
        service
            .save_keywords(&["Caffold".to_string()])
            .await
            .unwrap();

        service.transcribe(short_recording()).await.unwrap();

        let body = String::from_utf8_lossy(&received.lock().unwrap()).into_owned();
        assert!(body.contains("name=\"keyterm\"\r\n\r\nCaffold\r\n"));
    }

    #[tokio::test]
    async fn an_incorrect_grok_key_leads_back_to_settings() {
        let temp = TempDir::new().unwrap();
        // xAI's answer to a key that does not exist, observed on 2026-09-19.
        let service = grok_service(
            &temp,
            StatusCode::BAD_REQUEST,
            r#"{"code":"Client specified an invalid argument","error":"Incorrect API key provided. You can obtain an API key from https://console.x.ai."}"#,
        )
        .await;
        service.select_provider(VoiceProvider::Grok).await.unwrap();
        service
            .store_key(CloudProvider::Grok, "xai-incorrect")
            .await
            .unwrap();

        let error = service.transcribe(short_recording()).await.unwrap_err();

        assert_eq!(error.status, StatusCode::CONFLICT);
        assert_eq!(error.code, "voice_provider_not_ready");
        assert_eq!(
            error.message,
            "Grok rejected the API key. Update it in Settings → Voice Input."
        );
    }
}
