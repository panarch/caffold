//! Only generated samples enter this cache. Calls and transcripts never do.
use super::super::{ApiError, Calls, Choice, driver, invalid};
use crate::app::voice::keys::secure_directory;
use futures_util::{
    StreamExt, TryStreamExt,
    stream::{self, BoxStream},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use tokio::{
    task::spawn_blocking,
    time::{Duration, timeout},
};

type Audio = BoxStream<'static, Result<Vec<u8>, ApiError>>;

impl Calls {
    pub(in crate::app::tasks) async fn preview(
        &self,
        choice: &Choice,
        language: &str,
    ) -> Result<Audio, ApiError> {
        choice.validate()?;
        let &(_, sample) = SAMPLES
            .iter()
            .find(|(code, _)| {
                *code == language && choice.provider.preview_languages().contains(code)
            })
            .ok_or_else(|| invalid("Choose a supported preview language."))?;
        let key = self.key(choice.provider).await?;
        let prompt = Prompt::new(sample);
        let path = self
            .root
            .with_file_name("voice-chat")
            .join("previews")
            .join(format!(
                "{}.pcm",
                digest(&(choice, language, digest(&prompt)))
            ));
        let file = path.clone();
        if let Ok(Some(pcm)) = spawn_blocking(move || read_sample(&file)).await {
            return Ok(stream::once(async move { Ok(pcm) }).boxed());
        }

        let endpoint = choice.provider.endpoint();
        #[cfg(test)]
        let endpoint = self.mock_endpoint.as_deref().unwrap_or(endpoint);
        let audio = timeout(
            Duration::from_secs(25),
            driver::preview(choice, &key, prompt.instructions, &prompt.request, endpoint),
        )
        .await
        .map_err(|_| driver::connection_error("timeout"))??;
        Ok(cache_sample(audio, path))
    }
}

// A dialer can outlive a server update. Its in-memory key already includes
// the choice and language, so only the prompt digest needs to cross the wire.
pub(super) fn hashes() -> BTreeMap<&'static str, String> {
    SAMPLES
        .iter()
        .map(|&(code, text)| (code, digest(&Prompt::new(text))))
        .collect()
}

#[derive(Serialize)]
struct Prompt {
    instructions: &'static str,
    request: String,
}

impl Prompt {
    fn new(sample: &str) -> Self {
        Self {
            instructions: "Read the requested sample exactly once. Do not add any other words or use tools.",
            request: format!("Say this sentence now, exactly as written, then stop: {sample}"),
        }
    }
}

const SAMPLES: &[(&str, &str)] = &[
    ("ko", "안녕하세요. 오늘은 어떤 이야기를 나눠볼까요?"),
    ("ja", "こんにちは。今日は何について話しましょうか？"),
    ("de", "Hallo. Worüber wollen wir heute sprechen?"),
    ("es", "Hola. ¿De qué hablamos hoy?"),
    ("fr", "Bonjour. De quoi allons-nous parler aujourd’hui ?"),
    ("pt", "Olá. Sobre o que vamos conversar hoje?"),
    ("it", "Ciao. Di cosa parliamo oggi?"),
    ("ar", "مرحبًا. عمّ نتحدث اليوم؟"),
    ("zh", "你好，今天我们聊点什么？"),
    ("hi", "नमस्ते। आज हम किस बारे में बात करें?"),
    ("tr", "Merhaba. Bugün ne konuşalım?"),
    ("ms", "Hai. Apa yang ingin kita bualkan hari ini?"),
    ("en", "Hello. What shall we talk about today?"),
];

fn digest(value: &impl Serialize) -> String {
    let bytes = serde_json::to_vec(value).expect("preview key contains only text");
    format!("{:x}", Sha256::digest(bytes))
}

fn read_sample(path: &Path) -> Option<Vec<u8>> {
    if !path.parent()?.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file()
        || meta.len() == 0
        || !meta.len().is_multiple_of(2)
        || meta.len() > 12 * 24_000 * 2
    {
        return None;
    }
    fs::read(path).ok()
}

// Forward the bounded PCM stream as it arrives. Errors and dropped bodies
// discard the in-progress bytes. Only clean EOF can publish a completed file.
fn cache_sample(audio: Audio, path: PathBuf) -> Audio {
    stream::try_unfold(
        (audio, Vec::new(), path),
        |(mut audio, mut pcm, path)| async move {
            if let Some(chunk) = audio.try_next().await? {
                pcm.extend_from_slice(&chunk);
                return Ok(Some((chunk, (audio, pcm, path))));
            }
            if !pcm.is_empty() {
                let _ = spawn_blocking(move || write_sample(&path, &pcm)).await;
            }
            Ok(None)
        },
    )
    .boxed()
}

fn write_sample(path: &Path, pcm: &[u8]) -> io::Result<()> {
    let directory = path.parent().expect("preview file has a parent");
    secure_directory(directory.parent().expect("voice-chat directory"))?;
    secure_directory(directory)?;
    let mut file = NamedTempFile::new_in(directory)?;
    file.write_all(pcm)?;
    file.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::super::Provider;
    use super::*;
    use crate::{
        agent::codex::CodexThreadClient,
        app::tasks::{routes, test_support::task_state_with_codex_client},
        fs::RootedFs,
    };
    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode},
    };
    use futures_util::SinkExt;
    use tempfile::tempdir;
    use tokio::net::TcpListener;
    use tokio_tungstenite::{
        accept_async,
        tungstenite::{
            Message,
            protocol::{CloseFrame, frame::coding::CloseCode},
        },
    };
    use tower::ServiceExt;

    #[tokio::test]
    async fn fresh_http_clients_reuse_one_raw_file_until_it_is_removed() {
        let temp = tempdir().unwrap();
        let root = temp.path().join("call-transcripts");
        let directory = temp.path().join("voice-chat/previews");
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("ws://{}", server.local_addr().unwrap());
        let provider = Provider::Openai;
        let calls = Calls::new(root.clone());
        calls
            .configure(None, Some(provider), Some("test-key".into()))
            .await
            .unwrap();
        let fixture = tokio::spawn(async move {
            // A second generation has distinct PCM so a false cache hit is visible.
            for delta in ["AQI=", "AwQ="] {
                let mut wire = accept_async(server.accept().await.unwrap().0)
                    .await
                    .unwrap();
                let _start = wire.next().await.unwrap().unwrap();
                wire.send(Message::text(r#"{"type":"session.started"}"#))
                    .await
                    .unwrap();
                let _request = wire.next().await.unwrap().unwrap();
                let _clock = wire.next().await.unwrap().unwrap();
                wire.send(Message::text(format!(
                    r#"{{"type":"session.output_audio.delta","delta":"{delta}"}}"#
                )))
                .await
                .unwrap();
                wire.send(Message::Close(Some(CloseFrame {
                    code: CloseCode::Normal,
                    reason: "".into(),
                })))
                .await
                .unwrap();
                while let Some(Ok(Message::Text(_))) = wire.next().await {}
            }
        });
        let request = || async {
            let mut state = task_state_with_codex_client(
                RootedFs::new(temp.path()).unwrap(),
                CodexThreadClient::mock(vec![]),
            )
            .await;
            state.task_runtime.calls = Calls::new(root.clone());
            state.task_runtime.calls.mock_endpoint = Some(endpoint.clone());
            let body = serde_json::json!({
                "choice": {"provider":"openai","model":provider.model(),"voice":"noeul"},
                "language": "ko",
            });
            let req = Request::post("/api/voice-chat/preview")
                .header("host", "example.test")
                .header("origin", "https://example.test")
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let response = routes::router(state).oneshot(req).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()["cache-control"], "no-store");
            to_bytes(response.into_body(), 128).await.unwrap().to_vec()
        };
        assert_eq!(request().await, [1, 2]);
        let mut entries = fs::read_dir(directory).unwrap();
        let path = entries.next().unwrap().unwrap().path();
        assert!(entries.next().is_none());
        let stem = path.file_stem().unwrap().to_str().unwrap();
        assert_eq!(stem.len(), 64);
        assert!(stem.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(path.extension().unwrap(), "pcm");
        assert_eq!(fs::read(&path).unwrap(), [1, 2]);

        calls.configure(None, Some(provider), None).await.unwrap();
        let choice = Choice {
            provider,
            model: provider.model().into(),
            voice: "noeul".into(),
        };
        assert!(calls.preview(&choice, "ko").await.is_err());
        calls
            .configure(None, Some(provider), Some("replaced".into()))
            .await
            .unwrap();
        assert_eq!(request().await, [1, 2]);
        fs::remove_file(path).unwrap();
        assert_eq!(request().await, [3, 4]);
        fixture.await.unwrap();
        assert!(!root.exists());
    }

    #[test]
    fn dialer_hashes_follow_the_exact_prompt_in_each_language() {
        let hashes = hashes();
        for provider in Provider::ALL {
            for code in provider.preview_languages() {
                assert!(hashes.contains_key(code));
            }
        }
        for (language, text) in SAMPLES {
            let mut prompt = Prompt::new(text);
            assert_eq!(hashes[language], digest(&prompt));
            prompt.instructions = "Read slowly.";
            assert_ne!(hashes[language], digest(&prompt));
            assert_ne!(hashes[language], digest(&Prompt::new("changed")));
        }
    }

    #[test]
    fn an_invalid_pcm_file_is_a_cache_miss() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("sample.pcm");
        for len in [0, 3, 12 * 24_000 * 2 + 2] {
            fs::write(&path, vec![1; len]).unwrap();
            assert_eq!(read_sample(&path), None);
        }
    }

    #[tokio::test]
    async fn an_empty_stream_leaves_no_cache_entry() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("voice-chat/previews/sample.pcm");
        let mut response = cache_sample(stream::empty().boxed(), path.clone());
        assert!(response.try_next().await.unwrap().is_none());
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn errors_and_dropped_responses_never_publish_partial_audio() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("voice-chat/previews/sample.pcm");
        let audio = stream::iter([Ok(vec![1, 2]), Err(invalid("lost connection"))]);
        let mut response = cache_sample(audio.boxed(), path.clone());
        assert_eq!(response.try_next().await.unwrap().unwrap(), [1, 2]);
        assert!(response.try_next().await.is_err());
        let mut response = cache_sample(stream::iter([Ok(vec![1, 2])]).boxed(), path.clone());
        assert!(response.try_next().await.unwrap().is_some());
        drop(response);
        assert!(!path.exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_unusable_cache_cannot_redirect_files_or_interrupt_playback() {
        use std::os::unix::fs::symlink;
        let temp = tempdir().unwrap();
        let dir = temp.path().join("voice-chat");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("previews/sample.pcm");
        fs::write(dir.join("sample.pcm"), [3, 4]).unwrap();
        symlink(&dir, dir.join("previews")).unwrap();
        assert_eq!(read_sample(&path), None);
        let response = cache_sample(stream::iter([Ok(vec![1, 2])]).boxed(), path);
        assert_eq!(
            response.try_collect::<Vec<_>>().await.unwrap(),
            [vec![1, 2]]
        );
        assert_eq!(fs::read(dir.join("sample.pcm")).unwrap(), [3, 4]);
    }
}
