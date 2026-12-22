use std::{
    io, mem,
    path::{Path, PathBuf},
    sync::{
        Arc, PoisonError, RwLock,
        atomic::{AtomicBool, Ordering},
    },
};

use axum::http::StatusCode;
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use tokio::{
    io::AsyncWriteExt,
    sync::{Mutex, Semaphore},
    task::JoinHandle,
};
use tracing::{error, warn};
use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, install_logging_hooks,
};

use super::{VoiceApiError, WhisperSettings};

const MODEL_ID: &str = "large-v3-turbo";
const MODEL_FILENAME: &str = "ggml-large-v3-turbo.bin";
const MODEL_REVISION: &str = "5359861c739e955e79d9a303bcbc70fb988958b1";
const MODEL_SHA256: &str = "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69";
const MODEL_BYTES: u64 = 1_624_555_275;

/// The host's Whisper model, from a verified download to local transcription.
pub(super) struct Whisper {
    client: reqwest::Client,
    engine: Arc<dyn VoiceEngine>,
    inference: Semaphore,
    model_dir: PathBuf,
    spec: ModelSpec,
    /// Loading holds the lifecycle lock, so removals and other loads wait for it.
    lifecycle: Mutex<ModelLifecycle>,
    /// Status reads can see the last transition even while a load holds the lock.
    snapshot: RwLock<ModelSnapshot>,
}

struct ModelLifecycle {
    node: ModelNode,
    generation: u64,
    download_error: Option<String>,
}

enum ModelNode {
    Idle,
    Downloading {
        generation: u64,
        task: JoinHandle<()>,
    },
    Loaded(Arc<dyn LoadedVoiceModel>),
}

#[derive(Clone, Default)]
struct ModelSnapshot {
    downloading: bool,
    loaded: bool,
    download_error: Option<String>,
}

impl Whisper {
    pub(super) fn new(data_dir: &Path, client: reqwest::Client) -> Self {
        Self::with_engine(
            data_dir,
            client,
            ModelSpec::large_v3_turbo(),
            Arc::new(WhisperVoiceEngine),
        )
    }

    fn with_engine(
        data_dir: &Path,
        client: reqwest::Client,
        spec: ModelSpec,
        engine: Arc<dyn VoiceEngine>,
    ) -> Self {
        Self {
            client,
            engine,
            inference: Semaphore::new(1),
            model_dir: data_dir.join("models/whisper"),
            spec,
            lifecycle: Mutex::new(ModelLifecycle {
                node: ModelNode::Idle,
                generation: 0,
                download_error: None,
            }),
            snapshot: RwLock::new(ModelSnapshot::default()),
        }
    }

    pub(super) async fn settings(&self) -> WhisperSettings {
        let snapshot = self
            .snapshot
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        WhisperSettings {
            model: self.spec.id.clone(),
            revision: self.spec.revision.clone(),
            bytes: self.spec.bytes,
            installed: self.is_installed().await,
            loaded: snapshot.loaded,
            downloading: snapshot.downloading,
            download_error: snapshot.download_error,
        }
    }

    pub(super) async fn is_installed(&self) -> bool {
        let Ok(metadata) = tokio::fs::metadata(self.model_path()).await else {
            return false;
        };
        if metadata.len() != self.spec.bytes {
            return false;
        }
        tokio::fs::read_to_string(self.checksum_path())
            .await
            .is_ok_and(|checksum| checksum.trim() == self.spec.sha256)
    }

    pub(super) async fn transcribe(
        &self,
        samples: Vec<i16>,
        still_selected: impl FnOnce() -> bool,
    ) -> Result<String, VoiceApiError> {
        let model = self.loaded_model(still_selected).await?;
        let _inference = self
            .inference
            .acquire()
            .await
            .map_err(|error| VoiceApiError::internal("voice_unavailable", error))?;
        let cancelled = Arc::new(AtomicBool::new(false));
        let _transcription = TranscriptionGuard(cancelled.clone());
        tokio::task::spawn_blocking(move || model.transcribe(&samples, cancelled))
            .await
            .map_err(|error| VoiceApiError::internal("voice_transcription_failed", error))?
            .map_err(|message| {
                warn!(%message, "voice transcription failed");
                VoiceApiError::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "voice_transcription_failed",
                    "Caffold could not transcribe this recording.",
                )
            })
    }

    async fn loaded_model(
        &self,
        still_selected: impl FnOnce() -> bool,
    ) -> Result<Arc<dyn LoadedVoiceModel>, VoiceApiError> {
        let mut lifecycle = self.lifecycle.lock().await;
        match &lifecycle.node {
            ModelNode::Loaded(model) => return Ok(model.clone()),
            ModelNode::Idle if self.is_installed().await => {}
            ModelNode::Idle | ModelNode::Downloading { .. } => {
                return Err(VoiceApiError::not_ready(
                    "Download the Whisper model in Settings → Voice Input.",
                ));
            }
        }

        let engine = self.engine.clone();
        let model_path = self.model_path();
        let model = tokio::task::spawn_blocking(move || engine.load(&model_path))
            .await
            .map_err(|error| VoiceApiError::internal("voice_model_load_failed", error))?
            .map_err(|message| {
                error!(%message, "failed to load voice model");
                VoiceApiError::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "voice_model_load_failed",
                    "Caffold could not load the Whisper model.",
                )
            })?;

        // The user can select another provider while the engine is loading.
        if still_selected() {
            self.transition(&mut lifecycle, ModelNode::Loaded(model.clone()));
        }
        Ok(model)
    }

    pub(super) async fn release_model(&self) {
        let mut lifecycle = self.lifecycle.lock().await;
        if matches!(lifecycle.node, ModelNode::Loaded(_)) {
            self.transition(&mut lifecycle, ModelNode::Idle);
        }
    }

    pub(super) async fn start_download(self: &Arc<Self>) -> Result<(), VoiceApiError> {
        let mut lifecycle = self.lifecycle.lock().await;
        if matches!(lifecycle.node, ModelNode::Idle) && !self.is_installed().await {
            self.remove_partial_downloads()
                .await
                .map_err(|error| VoiceApiError::internal("voice_model_install_failed", error))?;
            lifecycle.generation += 1;
            let generation = lifecycle.generation;
            let whisper = Arc::clone(self);
            let task = tokio::spawn(async move { whisper.download_model(generation).await });
            lifecycle.download_error = None;
            self.transition(&mut lifecycle, ModelNode::Downloading { generation, task });
        }
        Ok(())
    }

    pub(super) async fn remove_model(&self) -> Result<(), VoiceApiError> {
        let mut lifecycle = self.lifecycle.lock().await;
        if !matches!(lifecycle.node, ModelNode::Idle) {
            let previous = self.transition(&mut lifecycle, ModelNode::Idle);
            if let ModelNode::Downloading { task, .. } = previous {
                task.abort();
                let _ = task.await;
            }
        }

        for path in [self.model_path(), self.checksum_path()] {
            remove_file_if_present(&path)
                .await
                .map_err(|error| VoiceApiError::internal("voice_model_remove_failed", error))?;
        }
        self.remove_partial_downloads()
            .await
            .map_err(|error| VoiceApiError::internal("voice_model_remove_failed", error))?;
        Ok(())
    }

    /// Runs as the `Downloading(generation)` task. Removing the model aborts
    /// this task and waits for it while holding the lifecycle lock, so the
    /// task reaches the lock only while its own node is still current.
    async fn download_model(&self, generation: u64) {
        let partial = self.partial_paths(generation);
        let fetched = self.fetch_verified_model(&partial.model).await;

        let mut lifecycle = self.lifecycle.lock().await;
        debug_assert!(matches!(
            lifecycle.node,
            ModelNode::Downloading { generation: running, .. } if running == generation
        ));
        let outcome = match fetched {
            Ok(checksum) => self.publish_model(&partial, &checksum).await,
            Err(message) => Err(message),
        };

        discard_partial(&partial.model).await;
        discard_partial(&partial.checksum).await;
        if let Err(message) = outcome {
            warn!(%message, "voice model download failed");
            lifecycle.download_error = Some(message);
        }
        self.transition(&mut lifecycle, ModelNode::Idle);
    }

    async fn fetch_verified_model(&self, part_path: &Path) -> Result<String, String> {
        tokio::fs::create_dir_all(&self.model_dir)
            .await
            .map_err(model_write_error)?;
        let response = self
            .client
            .get(&self.spec.url)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|error| format!("The model download failed: {error}"))?;
        if response
            .content_length()
            .is_some_and(|length| length != self.spec.bytes)
        {
            return Err("The model download size did not match the pinned model.".to_string());
        }

        let mut file = tokio::fs::File::create(part_path)
            .await
            .map_err(model_write_error)?;
        let mut stream = response.bytes_stream();
        let mut hasher = Sha256::new();
        let mut bytes = 0_u64;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|error| format!("The model download failed: {error}"))?;
            bytes = bytes.saturating_add(chunk.len() as u64);
            if bytes > self.spec.bytes {
                return Err("The model download exceeded the pinned size.".to_string());
            }
            hasher.update(&chunk);
            file.write_all(&chunk).await.map_err(model_write_error)?;
        }
        file.flush().await.map_err(model_write_error)?;
        file.sync_all().await.map_err(model_write_error)?;

        if bytes != self.spec.bytes {
            return Err(format!(
                "The model download was incomplete ({bytes} of {} bytes).",
                self.spec.bytes
            ));
        }
        let checksum = format!("{:x}", hasher.finalize());
        if checksum != self.spec.sha256 {
            return Err("The model download failed checksum verification.".to_string());
        }
        Ok(checksum)
    }

    async fn publish_model(
        &self,
        partial: &PartialModelPaths,
        checksum: &str,
    ) -> Result<(), String> {
        tokio::fs::write(&partial.checksum, format!("{checksum}\n"))
            .await
            .map_err(model_write_error)?;
        tokio::fs::rename(&partial.model, self.model_path())
            .await
            .map_err(model_write_error)?;
        tokio::fs::rename(&partial.checksum, self.checksum_path())
            .await
            .map_err(model_write_error)
    }

    /// The single transition authority for the Whisper model. Callers hold the
    /// lifecycle lock; the allowed edges are `Idle` to `Downloading` or
    /// `Loaded`, and either of those back to `Idle`. Every change is published
    /// for status reads.
    fn transition(&self, lifecycle: &mut ModelLifecycle, next: ModelNode) -> ModelNode {
        debug_assert!(
            matches!(
                (&lifecycle.node, &next),
                (
                    ModelNode::Idle,
                    ModelNode::Downloading { .. } | ModelNode::Loaded(_)
                ) | (
                    ModelNode::Downloading { .. } | ModelNode::Loaded(_),
                    ModelNode::Idle
                )
            ),
            "invalid Whisper model transition"
        );

        let previous = mem::replace(&mut lifecycle.node, next);
        *self
            .snapshot
            .write()
            .unwrap_or_else(PoisonError::into_inner) = ModelSnapshot {
            downloading: matches!(lifecycle.node, ModelNode::Downloading { .. }),
            loaded: matches!(lifecycle.node, ModelNode::Loaded(_)),
            download_error: lifecycle.download_error.clone(),
        };
        previous
    }

    fn model_path(&self) -> PathBuf {
        self.model_dir.join(&self.spec.filename)
    }

    fn checksum_path(&self) -> PathBuf {
        self.model_dir
            .join(format!("{}.sha256", self.spec.filename))
    }

    fn partial_paths(&self, generation: u64) -> PartialModelPaths {
        let filename = &self.spec.filename;
        PartialModelPaths {
            model: self.model_dir.join(format!("{filename}.{generation}.part")),
            checksum: self
                .model_dir
                .join(format!("{filename}.sha256.{generation}.part")),
        }
    }

    async fn remove_partial_downloads(&self) -> io::Result<()> {
        let mut entries = match tokio::fs::read_dir(&self.model_dir).await {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
        };
        while let Some(entry) = entries.next_entry().await? {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.starts_with(&self.spec.filename) && name.ends_with(".part") {
                remove_file_if_present(&entry.path()).await?;
            }
        }
        Ok(())
    }
}

struct PartialModelPaths {
    model: PathBuf,
    checksum: PathBuf,
}

async fn remove_file_if_present(path: &Path) -> io::Result<()> {
    match tokio::fs::remove_file(path).await {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

async fn discard_partial(path: &Path) {
    if let Err(error) = remove_file_if_present(path).await {
        warn!(%error, path = %path.display(), "could not remove a partial voice model download");
    }
}

fn model_write_error(error: io::Error) -> String {
    format!("Caffold could not save the model: {error}")
}

struct ModelSpec {
    id: String,
    revision: String,
    filename: String,
    url: String,
    sha256: String,
    bytes: u64,
}

impl ModelSpec {
    fn large_v3_turbo() -> Self {
        Self {
            id: MODEL_ID.to_string(),
            revision: MODEL_REVISION.to_string(),
            filename: MODEL_FILENAME.to_string(),
            url: format!(
                "https://huggingface.co/ggerganov/whisper.cpp/resolve/{MODEL_REVISION}/{MODEL_FILENAME}"
            ),
            sha256: MODEL_SHA256.to_string(),
            bytes: MODEL_BYTES,
        }
    }
}

trait VoiceEngine: Send + Sync {
    fn load(&self, path: &Path) -> Result<Arc<dyn LoadedVoiceModel>, String>;
}

trait LoadedVoiceModel: Send + Sync {
    fn transcribe(&self, samples: &[i16], cancelled: Arc<AtomicBool>) -> Result<String, String>;
}

struct WhisperVoiceEngine;

impl VoiceEngine for WhisperVoiceEngine {
    fn load(&self, path: &Path) -> Result<Arc<dyn LoadedVoiceModel>, String> {
        install_logging_hooks();
        let mut params = WhisperContextParameters::default();
        params.use_gpu(true);
        let context = WhisperContext::new_with_params(path, params)
            .map_err(|error| format!("could not load Whisper model: {error}"))?;
        Ok(Arc::new(WhisperVoiceModel { context }))
    }
}

struct WhisperVoiceModel {
    context: WhisperContext,
}

impl LoadedVoiceModel for WhisperVoiceModel {
    fn transcribe(&self, samples: &[i16], cancelled: Arc<AtomicBool>) -> Result<String, String> {
        let audio = float_audio(samples)?;
        let mut state = self
            .context
            .create_state()
            .map_err(|error| format!("could not create Whisper state: {error}"))?;

        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(None);
        params.set_translate(false);
        params.set_no_context(true);
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        params.set_n_threads(
            std::thread::available_parallelism()
                .map(|threads| threads.get().min(8) as i32)
                .unwrap_or(4),
        );
        let abort: Box<dyn FnMut() -> bool> = Box::new(move || cancelled.load(Ordering::Relaxed));
        params.set_abort_callback_safe::<_, Box<dyn FnMut() -> bool>>(Some(abort));
        state
            .full(params, &audio)
            .map_err(|error| format!("Whisper transcription failed: {error}"))?;

        Ok(state
            .as_iter()
            .map(|segment| segment.to_string())
            .collect::<String>()
            .trim()
            .to_string())
    }
}

fn float_audio(samples: &[i16]) -> Result<Vec<f32>, String> {
    let mut audio = vec![0.0; samples.len()];
    whisper_rs::convert_integer_to_float_audio(samples, &mut audio)
        .map_err(|error| error.to_string())?;
    Ok(audio)
}

struct TranscriptionGuard(Arc<AtomicBool>);

impl Drop for TranscriptionGuard {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::voice::{
        VoiceProvider, VoiceService, VoiceSettingsResponse, decode_wav,
        tests::{serve, service_with, short_recording, unreachable_endpoints},
    };
    use axum::{
        Router,
        body::{Body, Bytes},
        routing::get,
    };
    use std::{
        sync::{atomic::AtomicUsize, mpsc},
        time::Duration,
    };
    use tempfile::TempDir;

    const TEST_MODEL: &[u8] = b"verified model";

    #[derive(Default)]
    struct FakeEngine {
        loads: AtomicUsize,
        failing_loads: AtomicUsize,
        gate: Option<LoadGate>,
    }

    struct LoadGate {
        started: std::sync::Mutex<mpsc::Sender<()>>,
        release: std::sync::Mutex<mpsc::Receiver<()>>,
    }

    impl FakeEngine {
        /// An engine whose load reports that it started and then waits to be released.
        fn gated() -> (Arc<Self>, mpsc::Receiver<()>, mpsc::Sender<()>) {
            let (started, load_started) = mpsc::channel();
            let (release_load, release) = mpsc::channel();
            let engine = Self {
                loads: AtomicUsize::new(0),
                failing_loads: AtomicUsize::new(0),
                gate: Some(LoadGate {
                    started: std::sync::Mutex::new(started),
                    release: std::sync::Mutex::new(release),
                }),
            };
            (Arc::new(engine), load_started, release_load)
        }
    }

    impl VoiceEngine for FakeEngine {
        fn load(&self, _path: &Path) -> Result<Arc<dyn LoadedVoiceModel>, String> {
            self.loads.fetch_add(1, Ordering::SeqCst);
            if let Some(gate) = &self.gate {
                gate.started.lock().unwrap().send(()).unwrap();
                gate.release.lock().unwrap().recv().unwrap();
            }
            if self
                .failing_loads
                .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |remaining| {
                    remaining.checked_sub(1)
                })
                .is_ok()
            {
                return Err("the model file is damaged".to_string());
            }
            Ok(Arc::new(FakeModel))
        }
    }

    struct FakeModel;

    impl LoadedVoiceModel for FakeModel {
        fn transcribe(
            &self,
            _samples: &[i16],
            _cancelled: Arc<AtomicBool>,
        ) -> Result<String, String> {
            Ok("테스트 transcript".to_string())
        }
    }

    fn spec_for(url: String, body: &[u8]) -> ModelSpec {
        ModelSpec {
            id: "test-small".to_string(),
            revision: "test-revision".to_string(),
            filename: "model.bin".to_string(),
            url,
            sha256: format!("{:x}", Sha256::digest(body)),
            bytes: body.len() as u64,
        }
    }

    #[test]
    fn normalizes_pcm_samples_for_whisper() {
        let audio = float_audio(&[i16::MIN, 0, i16::MAX]).unwrap();
        assert_eq!(audio, [-1.0, 0.0, 32767.0 / 32768.0]);
    }

    impl Whisper {
        pub(in crate::app::voice) fn test_model(data_dir: &Path) -> Self {
            Self::with_engine(
                data_dir,
                reqwest::Client::new(),
                spec_for("http://127.0.0.1:9/unused".to_string(), TEST_MODEL),
                Arc::new(FakeEngine::default()),
            )
        }

        pub(in crate::app::voice) fn installed_test_model(data_dir: &Path) -> Self {
            installed_model(data_dir, Arc::new(FakeEngine::default()))
        }
    }

    fn service_with_engine(
        temp: &TempDir,
        spec: ModelSpec,
        engine: Arc<FakeEngine>,
    ) -> VoiceService {
        let whisper = Whisper::with_engine(temp.path(), reqwest::Client::new(), spec, engine);
        service_with(temp, whisper, unreachable_endpoints())
    }

    fn installed_model(data_dir: &Path, engine: Arc<FakeEngine>) -> Whisper {
        let spec = spec_for("http://127.0.0.1:9/unused".to_string(), TEST_MODEL);
        let model_dir = data_dir.join("models/whisper");
        std::fs::create_dir_all(&model_dir).unwrap();
        std::fs::write(model_dir.join("model.bin"), TEST_MODEL).unwrap();
        std::fs::write(model_dir.join("model.bin.sha256"), &spec.sha256).unwrap();
        Whisper::with_engine(data_dir, reqwest::Client::new(), spec, engine)
    }

    fn installed_service(temp: &TempDir, engine: Arc<FakeEngine>) -> VoiceService {
        service_with(
            temp,
            installed_model(temp.path(), engine),
            unreachable_endpoints(),
        )
    }

    fn model_dir_entries(temp: &TempDir) -> Vec<String> {
        let mut names = std::fs::read_dir(temp.path().join("models/whisper"))
            .map(|entries| {
                entries
                    .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        names.sort();
        names
    }

    async fn model_server(body: Vec<u8>, requests: Arc<AtomicUsize>) -> String {
        let base = serve(Router::new().route(
            "/model.bin",
            get(move || {
                let body = body.clone();
                let requests = requests.clone();
                async move {
                    requests.fetch_add(1, Ordering::SeqCst);
                    body
                }
            }),
        ))
        .await;
        format!("{base}/model.bin")
    }

    /// Sends one chunk of the model and then never finishes the response.
    async fn stalled_model_server(first_chunk: &'static [u8]) -> String {
        let base = serve(Router::new().route(
            "/model.bin",
            get(move || async move {
                let chunks = futures_util::stream::iter([Ok::<_, io::Error>(Bytes::from_static(
                    first_chunk,
                ))])
                .chain(futures_util::stream::pending());
                Body::from_stream(chunks)
            }),
        ))
        .await;
        format!("{base}/model.bin")
    }

    async fn wait_until(mut condition: impl FnMut() -> bool) {
        tokio::time::timeout(Duration::from_secs(10), async {
            while !condition() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the condition must hold before the deadline");
    }

    async fn settled_settings(service: &VoiceService) -> VoiceSettingsResponse {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let settings = service.settings().await.unwrap();
                if !settings.whisper.downloading {
                    return settings;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the model download must settle before the deadline")
    }

    async fn wait_for_load(load_started: mpsc::Receiver<()>) {
        tokio::task::spawn_blocking(move || load_started.recv_timeout(Duration::from_secs(10)))
            .await
            .unwrap()
            .expect("the model load must start before the deadline");
    }

    #[tokio::test]
    async fn lazy_loads_the_model_once_and_keeps_it_available() {
        let temp = TempDir::new().unwrap();
        let engine = Arc::new(FakeEngine::default());
        let service = installed_service(&temp, engine.clone());

        assert!(!service.settings().await.unwrap().whisper.loaded);
        let (first, second) = tokio::join!(
            service.transcribe(short_recording()),
            service.transcribe(short_recording())
        );
        assert_eq!(first.unwrap().text, "테스트 transcript");
        assert_eq!(second.unwrap().text, "테스트 transcript");
        assert_eq!(engine.loads.load(Ordering::SeqCst), 1);
        assert!(service.settings().await.unwrap().whisper.loaded);
        assert_eq!(model_dir_entries(&temp), ["model.bin", "model.bin.sha256"]);
    }

    #[tokio::test]
    async fn requires_the_pinned_install_marker_before_loading() {
        let temp = TempDir::new().unwrap();
        let engine = Arc::new(FakeEngine::default());
        let service = installed_service(&temp, engine.clone());
        std::fs::remove_file(temp.path().join("models/whisper/model.bin.sha256")).unwrap();

        let error = service.transcribe(short_recording()).await.unwrap_err();

        assert_eq!(error.code, "voice_provider_not_ready");
        assert_eq!(
            error.message,
            "Download the Whisper model in Settings → Voice Input."
        );
        assert_eq!(engine.loads.load(Ordering::SeqCst), 0);
        assert!(!service.status().await.unwrap().ready);
    }

    #[tokio::test]
    async fn a_truncated_model_is_not_ready_even_with_its_install_marker() {
        let temp = TempDir::new().unwrap();
        let engine = Arc::new(FakeEngine::default());
        let service = installed_service(&temp, engine.clone());
        std::fs::write(temp.path().join("models/whisper/model.bin"), b"partial").unwrap();

        assert!(!service.status().await.unwrap().ready);
        let error = service.transcribe(short_recording()).await.unwrap_err();
        assert_eq!(error.code, "voice_provider_not_ready");
        assert_eq!(engine.loads.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_failed_load_stays_unloaded_and_the_next_transcription_loads_again() {
        let temp = TempDir::new().unwrap();
        let engine = Arc::new(FakeEngine::default());
        engine.failing_loads.store(1, Ordering::SeqCst);
        let service = installed_service(&temp, engine.clone());

        let error = service.transcribe(short_recording()).await.unwrap_err();

        assert_eq!(error.code, "voice_model_load_failed");
        assert!(!error.message.contains("damaged"));
        assert!(!service.settings().await.unwrap().whisper.loaded);

        assert_eq!(
            service.transcribe(short_recording()).await.unwrap().text,
            "테스트 transcript"
        );
        assert_eq!(engine.loads.load(Ordering::SeqCst), 2);
        assert!(service.settings().await.unwrap().whisper.loaded);
    }

    #[tokio::test]
    async fn downloads_once_in_the_background_and_publishes_only_a_verified_model() {
        let temp = TempDir::new().unwrap();
        let model_dir = temp.path().join("models/whisper");
        std::fs::create_dir_all(&model_dir).unwrap();
        std::fs::write(model_dir.join("model.bin.8.part"), b"interrupted").unwrap();
        let requests = Arc::new(AtomicUsize::new(0));
        let url = model_server(TEST_MODEL.to_vec(), requests.clone()).await;
        let service = service_with_engine(
            &temp,
            spec_for(url, TEST_MODEL),
            Arc::new(FakeEngine::default()),
        );

        let (first, second) = tokio::join!(
            service.start_model_download(),
            service.start_model_download()
        );
        assert!(first.unwrap().whisper.downloading);
        second.unwrap();
        let settled = settled_settings(&service).await;

        assert!(settled.whisper.installed);
        assert_eq!(settled.whisper.download_error, None);
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        assert_eq!(
            std::fs::read(temp.path().join("models/whisper/model.bin")).unwrap(),
            TEST_MODEL
        );
        assert_eq!(model_dir_entries(&temp), ["model.bin", "model.bin.sha256"]);
        assert!(service.status().await.unwrap().ready);
    }

    #[tokio::test]
    async fn rejects_a_download_that_advertises_the_wrong_model_size() {
        let temp = TempDir::new().unwrap();
        let url = model_server(b"short".to_vec(), Arc::new(AtomicUsize::new(0))).await;
        let service = service_with_engine(
            &temp,
            spec_for(url, TEST_MODEL),
            Arc::new(FakeEngine::default()),
        );

        service.start_model_download().await.unwrap();
        let failed = settled_settings(&service).await;

        assert!(!failed.whisper.installed);
        assert_eq!(
            failed.whisper.download_error.as_deref(),
            Some("The model download size did not match the pinned model.")
        );
        assert!(model_dir_entries(&temp).is_empty());
    }

    #[tokio::test]
    async fn a_failed_download_keeps_its_reason_until_the_next_download_starts() {
        let temp = TempDir::new().unwrap();
        let url = model_server(b"wrong model".to_vec(), Arc::new(AtomicUsize::new(0))).await;
        let service = service_with_engine(
            &temp,
            spec_for(url, b"right model"),
            Arc::new(FakeEngine::default()),
        );

        service.start_model_download().await.unwrap();
        let failed = settled_settings(&service).await;

        assert!(!failed.whisper.installed);
        assert!(
            failed
                .whisper
                .download_error
                .as_deref()
                .is_some_and(|reason| reason.contains("checksum"))
        );
        assert!(model_dir_entries(&temp).is_empty());

        let restarted = service.start_model_download().await.unwrap();

        assert!(restarted.whisper.downloading);
        assert_eq!(restarted.whisper.download_error, None);
        settled_settings(&service).await;
    }

    #[tokio::test]
    async fn removing_the_model_cancels_a_running_download_without_recording_a_failure() {
        let temp = TempDir::new().unwrap();
        let url = stalled_model_server(b"partial").await;
        let service = service_with_engine(
            &temp,
            spec_for(url, TEST_MODEL),
            Arc::new(FakeEngine::default()),
        );

        service.start_model_download().await.unwrap();
        let partial = temp.path().join("models/whisper/model.bin.1.part");
        wait_until(|| std::fs::metadata(&partial).is_ok_and(|metadata| metadata.len() == 7)).await;

        let removed = service.remove_model().await.unwrap();

        assert!(!removed.whisper.downloading);
        assert!(!removed.whisper.installed);
        assert_eq!(removed.whisper.download_error, None);
        assert!(model_dir_entries(&temp).is_empty());
    }

    #[tokio::test]
    async fn removing_the_model_during_a_load_unloads_it_after_the_load() {
        let temp = TempDir::new().unwrap();
        let (engine, load_started, release_load) = FakeEngine::gated();
        let service = installed_service(&temp, engine);
        let transcription = tokio::spawn({
            let service = service.clone();
            async move { service.transcribe(short_recording()).await }
        });
        wait_for_load(load_started).await;

        let removal = tokio::spawn({
            let service = service.clone();
            async move { service.remove_model().await }
        });
        release_load.send(()).unwrap();

        assert_eq!(
            transcription.await.unwrap().unwrap().text,
            "테스트 transcript"
        );
        let removed = removal.await.unwrap().unwrap();
        assert!(!removed.whisper.loaded);
        assert!(!removed.whisper.installed);
        assert!(model_dir_entries(&temp).is_empty());
    }

    #[tokio::test]
    async fn choosing_another_provider_releases_the_loaded_model() {
        let temp = TempDir::new().unwrap();
        let engine = Arc::new(FakeEngine::default());
        let service = installed_service(&temp, engine.clone());
        service.transcribe(short_recording()).await.unwrap();

        let switched = service
            .select_provider(VoiceProvider::Openai)
            .await
            .unwrap();

        assert!(!switched.whisper.loaded);
        assert!(switched.whisper.installed);

        service
            .select_provider(VoiceProvider::Whisper)
            .await
            .unwrap();
        service.transcribe(short_recording()).await.unwrap();
        assert_eq!(engine.loads.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_load_that_ends_after_switching_providers_is_not_kept() {
        let temp = TempDir::new().unwrap();
        let (engine, load_started, release_load) = FakeEngine::gated();
        let service = installed_service(&temp, engine);
        let transcription = tokio::spawn({
            let service = service.clone();
            async move { service.transcribe(short_recording()).await }
        });
        wait_for_load(load_started).await;

        let switch = tokio::spawn({
            let service = service.clone();
            async move { service.select_provider(VoiceProvider::Openai).await }
        });
        wait_until(|| service.inner.settings.provider() == Ok(VoiceProvider::Openai)).await;
        release_load.send(()).unwrap();

        assert_eq!(
            transcription.await.unwrap().unwrap().provider,
            VoiceProvider::Whisper
        );
        assert!(!switch.await.unwrap().unwrap().whisper.loaded);
        assert!(!service.settings().await.unwrap().whisper.loaded);
    }

    #[tokio::test]
    async fn a_finished_load_checks_the_selection_before_caching_the_model() {
        let temp = TempDir::new().unwrap();
        let (engine, load_started, release_load) = FakeEngine::gated();
        let whisper = Arc::new(installed_model(temp.path(), engine));
        let selected = Arc::new(AtomicBool::new(true));
        let transcription = tokio::spawn({
            let whisper = whisper.clone();
            let selected = selected.clone();
            async move {
                whisper
                    .transcribe(vec![0], || selected.load(Ordering::SeqCst))
                    .await
            }
        });
        wait_for_load(load_started).await;
        selected.store(false, Ordering::SeqCst);
        release_load.send(()).unwrap();

        assert_eq!(transcription.await.unwrap().unwrap(), "테스트 transcript");
        assert!(!whisper.settings().await.loaded);
    }

    #[tokio::test]
    async fn a_running_download_is_not_ready_and_survives_other_requests() {
        let temp = TempDir::new().unwrap();
        let url = stalled_model_server(b"partial").await;
        let service = service_with_engine(
            &temp,
            spec_for(url, TEST_MODEL),
            Arc::new(FakeEngine::default()),
        );
        service.start_model_download().await.unwrap();
        let partial = temp.path().join("models/whisper/model.bin.1.part");
        wait_until(|| std::fs::metadata(&partial).is_ok_and(|metadata| metadata.len() == 7)).await;

        let restarted = service.start_model_download().await.unwrap();
        let error = service.transcribe(short_recording()).await.unwrap_err();
        let switched = service
            .select_provider(VoiceProvider::Openai)
            .await
            .unwrap();

        assert!(restarted.whisper.downloading);
        assert_eq!(error.code, "voice_provider_not_ready");
        assert!(switched.whisper.downloading);
        assert_eq!(model_dir_entries(&temp), ["model.bin.1.part"]);
        service.remove_model().await.unwrap();
    }

    #[tokio::test]
    async fn starting_a_download_does_nothing_once_the_model_is_installed_or_loaded() {
        let temp = TempDir::new().unwrap();
        let requests = Arc::new(AtomicUsize::new(0));
        let spec = spec_for(
            model_server(TEST_MODEL.to_vec(), requests.clone()).await,
            TEST_MODEL,
        );
        let model_dir = temp.path().join("models/whisper");
        std::fs::create_dir_all(&model_dir).unwrap();
        std::fs::write(model_dir.join("model.bin"), TEST_MODEL).unwrap();
        std::fs::write(model_dir.join("model.bin.sha256"), &spec.sha256).unwrap();
        let service = service_with_engine(&temp, spec, Arc::new(FakeEngine::default()));

        let installed = service.start_model_download().await.unwrap();
        service.transcribe(short_recording()).await.unwrap();
        let loaded = service.start_model_download().await.unwrap();

        assert!(!installed.whisper.downloading);
        assert!(!loaded.whisper.downloading);
        assert!(loaded.whisper.loaded);
        assert_eq!(requests.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn removing_an_installed_model_deletes_its_files() {
        let temp = TempDir::new().unwrap();
        let service = installed_service(&temp, Arc::new(FakeEngine::default()));

        let removed = service.remove_model().await.unwrap();

        assert!(!removed.whisper.installed);
        assert!(model_dir_entries(&temp).is_empty());
        assert!(!service.status().await.unwrap().ready);
    }

    #[cfg(debug_assertions)]
    #[tokio::test]
    #[should_panic(expected = "invalid Whisper model transition")]
    async fn rejects_a_model_transition_outside_the_declared_graph() {
        let temp = TempDir::new().unwrap();
        let whisper = Whisper::test_model(temp.path());
        let mut lifecycle = whisper.lifecycle.lock().await;

        whisper.transition(&mut lifecycle, ModelNode::Idle);
    }

    #[test]
    #[ignore = "requires CAFFOLD_WHISPER_MODEL and CAFFOLD_WHISPER_WAV"]
    fn live_pinned_model_transcribes_a_real_wav() {
        let model_path = std::env::var("CAFFOLD_WHISPER_MODEL")
            .expect("set CAFFOLD_WHISPER_MODEL to a pinned Whisper GGML model");
        let wav_path =
            std::env::var("CAFFOLD_WHISPER_WAV").expect("set CAFFOLD_WHISPER_WAV to a WAV file");
        let wav = std::fs::read(wav_path).unwrap();
        let audio = decode_wav(&wav).unwrap();

        let model = WhisperVoiceEngine.load(Path::new(&model_path)).unwrap();
        let transcript = model
            .transcribe(&audio, Arc::new(AtomicBool::new(false)))
            .unwrap();
        assert!(!transcript.trim().is_empty());
        println!("{transcript}");
    }
}
