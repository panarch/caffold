use std::{
    collections::HashMap,
    fs::{self, File},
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
use tempfile::TempDir;
use tokio::{io::AsyncWriteExt, sync::Mutex, task::JoinHandle};
use tracing::warn;

use super::{
    FileFormat, gzip_bytes, gzip_path,
    preset_catalog::{PresetFile, PresetFont, PresetSource},
};

mod archive;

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

/// Downloads verified upstream presets into `<data>/fonts/presets/<id>/`.
#[derive(Clone)]
pub(super) struct PresetDownloads {
    inner: Arc<Inner>,
}

struct Inner {
    client: reqwest::Client,
    directory: PathBuf,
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
    pub(super) fn new(directory: PathBuf, client: reqwest::Client) -> Self {
        Self {
            inner: Arc::new(Inner {
                client,
                directory,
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
        remove_directory(&self.staging_directory(preset))?;
        remove_directory(&self.preset_directory(preset))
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
    async fn download(
        &self,
        preset: &'static PresetFont,
        generation: u64,
        received: Arc<AtomicU64>,
    ) {
        let staging = self.staging_directory(preset);
        let fetched = self.stage(preset, &staging, &received).await;

        let mut nodes = self.inner.nodes.lock().await;
        let current = matches!(
            nodes.get(preset.id),
            Some(DownloadNode::Downloading { generation: running, .. }) if *running == generation
        );
        if !current {
            return;
        }

        let outcome = fetched.and_then(|stage| {
            let directory = self.preset_directory(preset);
            remove_directory(&directory).map_err(write_error)?;
            fs::rename(stage.path(), directory).map_err(write_error)
        });
        if let Err(error) = remove_directory(&staging) {
            warn!(preset = preset.id, %error, "could not remove font download staging directory");
        }

        let next = outcome.err().map(|message| {
            warn!(preset = preset.id, %message, "font preset download failed");
            DownloadNode::Failed(message)
        });
        transition(&mut nodes, preset.id, next);
    }

    /// Each attempt writes in its own directory, which can be discarded even
    /// if a cancelled filesystem operation still holds an open file handle.
    async fn stage(
        &self,
        preset: &'static PresetFont,
        staging: &Path,
        received: &AtomicU64,
    ) -> Result<TempDir, String> {
        // Collect interrupted attempts before assigning a fresh path.
        remove_directory(staging).map_err(write_error)?;
        fs::create_dir_all(staging).map_err(write_error)?;
        let stage = tempfile::tempdir_in(staging).map_err(write_error)?;
        let directory = stage.path();

        match preset.source {
            PresetSource::Files { base } => {
                for file in preset.files() {
                    let url = format!("{base}{}", file.path);
                    self.fetch_verified(
                        &url,
                        file.bytes,
                        file.sha256,
                        &directory.join(file.name),
                        received,
                    )
                    .await?;
                }
            }
            PresetSource::TarXz { url, bytes, sha256 } => {
                let path = directory.join("upstream.tar.xz");
                self.fetch_verified(url, bytes, sha256, &path, received)
                    .await?;
                let archive = File::open(&path).map_err(write_error)?;
                let files = archive::extract(archive, preset).await?;
                for (file, bytes) in files {
                    tokio::fs::write(directory.join(file.name), bytes)
                        .await
                        .map_err(write_error)?;
                }
                tokio::fs::remove_file(path).await.map_err(write_error)?;
            }
        }

        if preset.format != FileFormat::Woff2 {
            for face in preset.faces {
                let part = directory.join(face.file.name);
                let bytes = tokio::fs::read(&part).await.map_err(write_error)?;
                let compressed = gzip_bytes(bytes).await.map_err(write_error)?;
                tokio::fs::write(gzip_path(&part), compressed)
                    .await
                    .map_err(write_error)?;
            }
        }

        tokio::fs::write(directory.join(VERIFIED_MARKER), fingerprint(preset))
            .await
            .map_err(write_error)?;
        Ok(stage)
    }

    async fn fetch_verified(
        &self,
        url: &str,
        expected_bytes: u64,
        sha256: &str,
        part: &Path,
        received: &AtomicU64,
    ) -> Result<(), String> {
        let response = self
            .inner
            .client
            .get(url)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|error| format!("The font download failed: {error}"))?;
        if response
            .content_length()
            .is_some_and(|length| length != expected_bytes)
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
            if bytes > expected_bytes {
                return Err("The font download exceeded the pinned size.".to_string());
            }
            hasher.update(&chunk);
            output.write_all(&chunk).await.map_err(write_error)?;
            received.fetch_add(chunk.len() as u64, Ordering::Relaxed);
        }
        output.flush().await.map_err(write_error)?;
        output.sync_all().await.map_err(write_error)?;

        if bytes != expected_bytes {
            return Err(format!(
                "The font download was incomplete ({bytes} of {} bytes).",
                expected_bytes
            ));
        }
        if format!("{:x}", hasher.finalize()) != sha256 {
            return Err("The font download failed checksum verification.".to_string());
        }
        Ok(())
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

        if preset.format != FileFormat::Woff2 {
            for face in preset.faces {
                if !tokio::fs::try_exists(gzip_path(&directory.join(face.file.name)))
                    .await
                    .unwrap_or(false)
                {
                    return false;
                }
            }
        }
        true
    }

    fn staging_directory(&self, preset: &PresetFont) -> PathBuf {
        self.inner.directory.join(format!(".{}.staging", preset.id))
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

fn remove_directory(directory: &Path) -> io::Result<()> {
    match fs::remove_dir_all(directory) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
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

    use super::super::tests::{fixture_bytes, fixture_catalog, fixture_source};
    use super::*;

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
                    let body = fixture_bytes(&name);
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

    fn downloads(temp: &TempDir) -> PresetDownloads {
        PresetDownloads::new(temp.path().join("presets"), reqwest::Client::new())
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

    #[tokio::test]
    async fn downloads_verifies_and_publishes_a_preset_once() {
        let temp = TempDir::new().unwrap();
        let requests = Arc::new(AtomicUsize::new(0));
        let base = preset_server(requests.clone(), Arc::new(AtomicBool::new(false)), |body| {
            body
        })
        .await;
        let downloads = downloads(&temp);
        let fixture = &fixture_catalog(base)[0];
        assert_eq!(downloads.state(fixture).await, PresetState::Absent);

        downloads.start(fixture).await;
        assert_eq!(settled(&downloads, fixture).await, PresetState::Present);
        let regular = &fixture.faces[0].file;
        let path = downloads.published_file(fixture, regular).await.unwrap();
        assert_eq!(std::fs::read(path).unwrap(), fixture_bytes(regular.name));
        assert!(!temp.path().join("presets/.fixture-mono.staging").exists());
        assert_eq!(requests.load(Ordering::SeqCst), 2);

        downloads.start(fixture).await;
        assert_eq!(downloads.state(fixture).await, PresetState::Present);
        assert_eq!(requests.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn publishes_only_the_pinned_faces_license_and_gzip_from_an_archive() {
        let temp = TempDir::new().unwrap();
        let archive = include_bytes!("fixtures/preset.tar.xz");
        let base =
            serve(Router::new().route("/family.tar.xz", get(move || async { archive.as_slice() })))
                .await;
        let fixture = &fixture_source(PresetSource::TarXz {
            url: format!("{base}family.tar.xz").leak(),
            bytes: 13492,
            sha256: "b1f4cf80d8a40fa37b7d4c5a044d85a21fc77ccada1c7682fca1b8a0e7c6d637",
        })[0];
        let downloads = downloads(&temp);

        downloads.start(fixture).await;
        assert_eq!(settled(&downloads, fixture).await, PresetState::Present);
        let directory = temp.path().join("presets/fixture-mono");
        assert_eq!(
            std::fs::read(directory.join("GeistMono-Regular.ttf")).unwrap(),
            fixture_bytes("GeistMono-Regular.ttf")
        );
        assert_eq!(
            std::fs::read(directory.join("OFL.txt")).unwrap(),
            fixture_bytes("OFL.txt")
        );
        assert!(directory.join("GeistMono-Regular.ttf.gz").is_file());
        assert_eq!(std::fs::read_dir(directory).unwrap().count(), 4);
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
        let downloads = downloads(&temp);
        let fixture = &fixture_catalog(base)[0];

        downloads.start(fixture).await;
        let PresetState::Failed { error } = settled(&downloads, fixture).await else {
            panic!("the download must fail");
        };
        assert!(error.contains("size"), "{error}");
        assert!(!temp.path().join("presets/.fixture-mono.staging").exists());
        assert!(
            downloads
                .published_file(fixture, &fixture.faces[0].file)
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
        let downloads = downloads(&temp);
        let fixture = &fixture_catalog(base)[0];

        downloads.start(fixture).await;
        let PresetState::Failed { error } = settled(&downloads, fixture).await else {
            panic!("the download must fail");
        };
        assert!(error.contains("checksum"), "{error}");

        altering.store(false, Ordering::SeqCst);
        downloads.start(fixture).await;
        assert_eq!(settled(&downloads, fixture).await, PresetState::Present);
    }

    #[tokio::test]
    async fn removing_cancels_a_running_download() {
        let temp = TempDir::new().unwrap();
        let base = stalled_server().await;
        let downloads = downloads(&temp);
        let fixture = &fixture_catalog(base)[0];

        downloads.start(fixture).await;
        tokio::time::timeout(Duration::from_secs(10), async {
            while downloads.state(fixture).await != (PresetState::Downloading { received: 4 }) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the first bytes must arrive before the deadline");

        downloads.remove(fixture).await.unwrap();
        assert_eq!(downloads.state(fixture).await, PresetState::Absent);
        assert!(!temp.path().join("presets/fixture-mono").exists());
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
        let downloads = downloads(&temp);
        let fixture = &fixture_catalog(base)[0];
        downloads.start(fixture).await;
        assert_eq!(settled(&downloads, fixture).await, PresetState::Present);

        downloads.remove(fixture).await.unwrap();
        assert_eq!(downloads.state(fixture).await, PresetState::Absent);
        downloads.remove(fixture).await.unwrap();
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
        let downloads = downloads(&temp);
        let fixture = &fixture_catalog(base)[0];
        downloads.start(fixture).await;
        assert_eq!(settled(&downloads, fixture).await, PresetState::Present);

        std::fs::write(
            temp.path()
                .join("presets/fixture-mono")
                .join(VERIFIED_MARKER),
            "an older hash\n",
        )
        .unwrap();
        assert_eq!(downloads.state(fixture).await, PresetState::Absent);
    }
}
