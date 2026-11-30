use std::{
    collections::HashMap,
    io,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::{io::AsyncWriteExt, sync::Mutex, task::JoinHandle};
use tracing::warn;

use super::preset_catalog::{PresetFile, PresetFont};

/// The verified marker lists every pinned hash, so a catalog change makes an
/// older download absent again.
const VERIFIED_MARKER: &str = "verified";

/// A preset's state as Settings shows it. `Absent` and `Present` are what the
/// data directory holds while no download runs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub(super) enum PresetState {
    Absent,
    Downloading { received: u64 },
    Present,
    Failed { error: String },
}

/// Downloads presets from caffold.dev into `<data>/fonts/presets/<id>/`.
#[derive(Clone)]
pub(super) struct PresetDownloads {
    inner: Arc<Inner>,
}

struct Inner {
    client: reqwest::Client,
    directory: PathBuf,
    base_url: String,
    /// One control node per preset; a preset missing here is idle.
    nodes: Mutex<HashMap<&'static str, DownloadNode>>,
    generation: AtomicU64,
}

enum DownloadNode {
    Downloading {
        generation: u64,
        task: JoinHandle<()>,
        received: Arc<AtomicU64>,
    },
    Failed(String),
}

impl PresetDownloads {
    pub(super) fn new(directory: PathBuf, base_url: String, client: reqwest::Client) -> Self {
        Self {
            inner: Arc::new(Inner {
                client,
                directory,
                base_url,
                nodes: Mutex::new(HashMap::new()),
                generation: AtomicU64::new(0),
            }),
        }
    }

    pub(super) async fn state(&self, preset: &PresetFont) -> PresetState {
        let nodes = self.inner.nodes.lock().await;
        match nodes.get(preset.id) {
            Some(DownloadNode::Downloading { received, .. }) => PresetState::Downloading {
                received: received.load(Ordering::Relaxed),
            },
            Some(DownloadNode::Failed(error)) => PresetState::Failed {
                error: error.clone(),
            },
            None if self.is_present(preset).await => PresetState::Present,
            None => PresetState::Absent,
        }
    }

    /// Starts a download unless one runs or the preset is already present.
    pub(super) async fn start(&self, preset: &'static PresetFont) {
        let mut nodes = self.inner.nodes.lock().await;
        if matches!(nodes.get(preset.id), Some(DownloadNode::Downloading { .. }))
            || (nodes.get(preset.id).is_none() && self.is_present(preset).await)
        {
            return;
        }
        let generation = self.inner.generation.fetch_add(1, Ordering::Relaxed) + 1;
        let received = Arc::new(AtomicU64::new(0));
        let downloads = self.clone();
        let progress = received.clone();
        let task = tokio::spawn(async move {
            downloads.download(preset, generation, progress).await;
        });
        transition(
            &mut nodes,
            preset.id,
            Some(DownloadNode::Downloading {
                generation,
                task,
                received,
            }),
        );
    }

    /// Cancels a running download, or removes a downloaded or failed preset.
    pub(super) async fn remove(&self, preset: &PresetFont) -> io::Result<()> {
        let mut nodes = self.inner.nodes.lock().await;
        if let Some(DownloadNode::Downloading { task, .. }) =
            transition(&mut nodes, preset.id, None)
        {
            task.abort();
            let _ = task.await;
        }
        match tokio::fs::remove_dir_all(self.preset_directory(preset)).await {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    /// The path a face's file is served from, once the preset is present.
    pub(super) async fn published_file(
        &self,
        preset: &PresetFont,
        file: &PresetFile,
    ) -> Option<PathBuf> {
        let downloading = self.inner.nodes.lock().await.contains_key(preset.id);
        (!downloading && self.is_present(preset).await)
            .then(|| self.preset_directory(preset).join(file.name))
    }

    /// Runs as the `Downloading(generation)` task. Removing the preset aborts
    /// this task and waits for it while holding the lock, so the task reaches
    /// the lock only while its own node is still current.
    async fn download(&self, preset: &PresetFont, generation: u64, received: Arc<AtomicU64>) {
        let directory = self.preset_directory(preset);
        let fetched = self.fetch_all(preset, generation, &received).await;
        let mut nodes = self.inner.nodes.lock().await;
        let current = matches!(
            nodes.get(preset.id),
            Some(DownloadNode::Downloading { generation: running, .. }) if *running == generation
        );
        if !current {
            return;
        }
        let outcome = match fetched {
            Ok(()) => self.publish(preset, generation).await,
            Err(message) => Err(message),
        };
        discard_partials(&directory, generation).await;
        let next = outcome.err().map(|message| {
            warn!(preset = preset.id, %message, "font preset download failed");
            DownloadNode::Failed(message)
        });
        transition(&mut nodes, preset.id, next);
    }

    async fn fetch_all(
        &self,
        preset: &PresetFont,
        generation: u64,
        received: &AtomicU64,
    ) -> Result<(), String> {
        let directory = self.preset_directory(preset);
        tokio::fs::create_dir_all(&directory)
            .await
            .map_err(write_error)?;
        for file in preset.files() {
            self.fetch_verified(file, &partial_path(&directory, file, generation), received)
                .await?;
        }
        Ok(())
    }

    async fn fetch_verified(
        &self,
        file: &PresetFile,
        part: &Path,
        received: &AtomicU64,
    ) -> Result<(), String> {
        let response = self
            .inner
            .client
            .get(format!("{}{}", self.inner.base_url, file.name))
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|error| format!("The font download failed: {error}"))?;
        if response
            .content_length()
            .is_some_and(|length| length != file.bytes)
        {
            return Err("The font download size did not match the pinned file.".to_string());
        }
        let mut output = tokio::fs::File::create(part).await.map_err(write_error)?;
        let mut stream = response.bytes_stream();
        let mut hasher = Sha256::new();
        let mut bytes = 0_u64;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|error| format!("The font download failed: {error}"))?;
            bytes = bytes.saturating_add(chunk.len() as u64);
            if bytes > file.bytes {
                return Err("The font download exceeded the pinned size.".to_string());
            }
            hasher.update(&chunk);
            output.write_all(&chunk).await.map_err(write_error)?;
            received.fetch_add(chunk.len() as u64, Ordering::Relaxed);
        }
        output.flush().await.map_err(write_error)?;
        output.sync_all().await.map_err(write_error)?;
        if bytes != file.bytes {
            return Err(format!(
                "The font download was incomplete ({bytes} of {} bytes).",
                file.bytes
            ));
        }
        if format!("{:x}", hasher.finalize()) != file.sha256 {
            return Err("The font download failed checksum verification.".to_string());
        }
        Ok(())
    }

    async fn publish(&self, preset: &PresetFont, generation: u64) -> Result<(), String> {
        let directory = self.preset_directory(preset);
        for file in preset.files() {
            tokio::fs::rename(
                partial_path(&directory, file, generation),
                directory.join(file.name),
            )
            .await
            .map_err(write_error)?;
        }
        let marker = directory.join(format!("{VERIFIED_MARKER}.{generation}.part"));
        tokio::fs::write(&marker, fingerprint(preset))
            .await
            .map_err(write_error)?;
        tokio::fs::rename(marker, directory.join(VERIFIED_MARKER))
            .await
            .map_err(write_error)
    }

    async fn is_present(&self, preset: &PresetFont) -> bool {
        let directory = self.preset_directory(preset);
        let verified = tokio::fs::read_to_string(directory.join(VERIFIED_MARKER))
            .await
            .is_ok_and(|marker| marker == fingerprint(preset));
        if !verified {
            return false;
        }
        for file in preset.files() {
            let size = tokio::fs::metadata(directory.join(file.name))
                .await
                .map(|metadata| metadata.len());
            if size.ok() != Some(file.bytes) {
                return false;
            }
        }
        true
    }

    fn preset_directory(&self, preset: &PresetFont) -> PathBuf {
        self.inner.directory.join(preset.id)
    }
}

/// The single transition authority for a preset's download node. The allowed
/// edges are idle to `Downloading` or idle (removing an idle preset),
/// `Downloading` to idle or `Failed`, and `Failed` to `Downloading` or idle;
/// idle is a missing entry.
fn transition(
    nodes: &mut HashMap<&'static str, DownloadNode>,
    id: &'static str,
    next: Option<DownloadNode>,
) -> Option<DownloadNode> {
    let previous = match next {
        Some(next) => nodes.insert(id, next),
        None => nodes.remove(id),
    };
    debug_assert!(
        matches!(
            (&previous, nodes.get(id)),
            (
                None | Some(DownloadNode::Failed(_)),
                Some(DownloadNode::Downloading { .. })
            ) | (
                Some(DownloadNode::Downloading { .. }),
                None | Some(DownloadNode::Failed(_))
            ) | (Some(DownloadNode::Failed(_)) | None, None)
        ),
        "invalid font preset download transition"
    );
    previous
}

fn fingerprint(preset: &PresetFont) -> String {
    let hashes: Vec<_> = preset.files().map(|file| file.sha256).collect();
    format!("{}\n", hashes.join("\n"))
}

fn partial_path(directory: &Path, file: &PresetFile, generation: u64) -> PathBuf {
    directory.join(format!("{}.{generation}.part", file.name))
}

async fn discard_partials(directory: &Path, generation: u64) {
    let suffix = format!(".{generation}.part");
    let Ok(mut entries) = tokio::fs::read_dir(directory).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        if entry.file_name().to_string_lossy().ends_with(&suffix)
            && let Err(error) = tokio::fs::remove_file(entry.path()).await
        {
            warn!(%error, "could not remove a partial font download");
        }
    }
}

fn write_error(error: io::Error) -> String {
    format!("Caffold could not save the font: {error}")
}

#[cfg(test)]
mod tests {
    use std::{
        sync::atomic::{AtomicBool, AtomicUsize},
        time::Duration,
    };

    use axum::{
        Router,
        body::{Body, Bytes},
        extract::Path as UrlPath,
        routing::get,
    };
    use tempfile::TempDir;

    use super::super::preset_catalog::{PRESET_BASE_URL, PRESETS, preset};
    use super::*;

    fn published(name: &str) -> Vec<u8> {
        std::fs::read(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../website/docs/assets/fonts/presets")
                .join(name),
        )
        .unwrap()
    }

    async fn serve(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        format!("http://{address}/")
    }

    /// Serves the published files, passing each body through `alter` while
    /// `altering` holds.
    async fn preset_server(
        requests: Arc<AtomicUsize>,
        altering: Arc<AtomicBool>,
        alter: fn(Vec<u8>) -> Vec<u8>,
    ) -> String {
        serve(Router::new().route(
            "/{name}",
            get(move |UrlPath(name): UrlPath<String>| {
                let requests = requests.clone();
                let altering = altering.clone();
                async move {
                    requests.fetch_add(1, Ordering::SeqCst);
                    let body = published(&name);
                    if altering.load(Ordering::SeqCst) {
                        alter(body)
                    } else {
                        body
                    }
                }
            }),
        ))
        .await
    }

    /// Sends the first bytes of a file and then never finishes.
    async fn stalled_server() -> String {
        serve(Router::new().route(
            "/{name}",
            get(|| async {
                let chunks =
                    futures_util::stream::iter([Ok::<_, io::Error>(Bytes::from_static(b"wOF2"))])
                        .chain(futures_util::stream::pending());
                Body::from_stream(chunks)
            }),
        ))
        .await
    }

    fn downloads(temp: &TempDir, base_url: String) -> PresetDownloads {
        PresetDownloads::new(
            temp.path().join("presets"),
            base_url,
            reqwest::Client::new(),
        )
    }

    async fn settled(downloads: &PresetDownloads, preset: &PresetFont) -> PresetState {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let state = downloads.state(preset).await;
                if !matches!(state, PresetState::Downloading { .. }) {
                    return state;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the download must settle before the deadline")
    }

    fn partials(temp: &TempDir) -> Vec<String> {
        let mut names = Vec::new();
        for preset in PRESETS {
            let Ok(entries) = std::fs::read_dir(temp.path().join("presets").join(preset.id)) else {
                continue;
            };
            for entry in entries {
                let name = entry.unwrap().file_name().into_string().unwrap();
                if name.ends_with(".part") {
                    names.push(name);
                }
            }
        }
        names
    }

    #[tokio::test]
    async fn downloads_verifies_and_publishes_a_preset_once() {
        let temp = TempDir::new().unwrap();
        let requests = Arc::new(AtomicUsize::new(0));
        let base = preset_server(requests.clone(), Arc::new(AtomicBool::new(false)), |body| {
            body
        })
        .await;
        let downloads = downloads(&temp, base);
        let geist_mono = preset("geist-mono").unwrap();
        assert_eq!(downloads.state(geist_mono).await, PresetState::Absent);

        downloads.start(geist_mono).await;
        assert_eq!(settled(&downloads, geist_mono).await, PresetState::Present);
        let regular = &geist_mono.faces[0].file;
        let path = downloads.published_file(geist_mono, regular).await.unwrap();
        assert_eq!(std::fs::read(path).unwrap(), published(regular.name));
        assert!(partials(&temp).is_empty());
        assert_eq!(requests.load(Ordering::SeqCst), 3);

        downloads.start(geist_mono).await;
        assert_eq!(downloads.state(geist_mono).await, PresetState::Present);
        assert_eq!(requests.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn a_file_of_the_wrong_size_fails_and_leaves_nothing_partial() {
        let temp = TempDir::new().unwrap();
        let base = preset_server(
            Arc::new(AtomicUsize::new(0)),
            Arc::new(AtomicBool::new(true)),
            |mut body| {
                body.push(0);
                body
            },
        )
        .await;
        let downloads = downloads(&temp, base);
        let geist_mono = preset("geist-mono").unwrap();

        downloads.start(geist_mono).await;
        let PresetState::Failed { error } = settled(&downloads, geist_mono).await else {
            panic!("the download must fail");
        };
        assert!(error.contains("size"), "{error}");
        assert!(partials(&temp).is_empty());
        assert!(
            downloads
                .published_file(geist_mono, &geist_mono.faces[0].file)
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn a_changed_file_fails_its_checksum_and_a_retry_succeeds() {
        let temp = TempDir::new().unwrap();
        let altering = Arc::new(AtomicBool::new(true));
        let base = preset_server(
            Arc::new(AtomicUsize::new(0)),
            altering.clone(),
            |mut body| {
                body[0] ^= 1;
                body
            },
        )
        .await;
        let downloads = downloads(&temp, base);
        let geist_mono = preset("geist-mono").unwrap();

        downloads.start(geist_mono).await;
        let PresetState::Failed { error } = settled(&downloads, geist_mono).await else {
            panic!("the download must fail");
        };
        assert!(error.contains("checksum"), "{error}");

        altering.store(false, Ordering::SeqCst);
        downloads.start(geist_mono).await;
        assert_eq!(settled(&downloads, geist_mono).await, PresetState::Present);
    }

    #[tokio::test]
    async fn removing_cancels_a_running_download() {
        let temp = TempDir::new().unwrap();
        let downloads = downloads(&temp, stalled_server().await);
        let geist_mono = preset("geist-mono").unwrap();

        downloads.start(geist_mono).await;
        tokio::time::timeout(Duration::from_secs(10), async {
            while downloads.state(geist_mono).await != (PresetState::Downloading { received: 4 }) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the first bytes must arrive before the deadline");

        downloads.remove(geist_mono).await.unwrap();
        assert_eq!(downloads.state(geist_mono).await, PresetState::Absent);
        assert!(!temp.path().join("presets/geist-mono").exists());
    }

    #[tokio::test]
    async fn removing_a_downloaded_preset_makes_it_absent() {
        let temp = TempDir::new().unwrap();
        let base = preset_server(
            Arc::new(AtomicUsize::new(0)),
            Arc::new(AtomicBool::new(false)),
            |body| body,
        )
        .await;
        let downloads = downloads(&temp, base);
        let geist_mono = preset("geist-mono").unwrap();
        downloads.start(geist_mono).await;
        assert_eq!(settled(&downloads, geist_mono).await, PresetState::Present);

        downloads.remove(geist_mono).await.unwrap();
        assert_eq!(downloads.state(geist_mono).await, PresetState::Absent);
        downloads.remove(geist_mono).await.unwrap();
    }

    #[tokio::test]
    async fn a_download_from_an_older_catalog_is_absent() {
        let temp = TempDir::new().unwrap();
        let base = preset_server(
            Arc::new(AtomicUsize::new(0)),
            Arc::new(AtomicBool::new(false)),
            |body| body,
        )
        .await;
        let downloads = downloads(&temp, base);
        let geist_mono = preset("geist-mono").unwrap();
        downloads.start(geist_mono).await;
        assert_eq!(settled(&downloads, geist_mono).await, PresetState::Present);

        std::fs::write(
            temp.path().join("presets/geist-mono").join(VERIFIED_MARKER),
            "an older hash\n",
        )
        .unwrap();
        assert_eq!(downloads.state(geist_mono).await, PresetState::Absent);
    }

    #[tokio::test]
    #[ignore = "downloads every preset from caffold.dev, or from CAFFOLD_FONT_PRESETS_URL"]
    async fn downloads_every_preset_from_the_published_site() {
        let temp = TempDir::new().unwrap();
        let base = std::env::var("CAFFOLD_FONT_PRESETS_URL")
            .unwrap_or_else(|_| PRESET_BASE_URL.to_string());
        let downloads = downloads(&temp, base);
        for preset in PRESETS {
            downloads.start(preset).await;
        }
        for preset in PRESETS {
            assert_eq!(
                settled(&downloads, preset).await,
                PresetState::Present,
                "{}",
                preset.id
            );
        }
    }
}
