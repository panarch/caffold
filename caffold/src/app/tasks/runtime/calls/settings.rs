mod preview;

use super::{ApiError, Calls, Provider, blocking, internal, invalid};
use crate::app::voice::keys::{read_keys, validate_key, write_keys};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use tokio::time::{Duration, timeout};

#[derive(Default, Serialize, Deserialize)]
struct Settings {
    #[serde(default)]
    hidden: bool,
    keys: BTreeMap<String, String>,
}

impl Calls {
    async fn settings(&self) -> Result<Settings, ApiError> {
        let dir = self.root.with_file_name("voice-chat");
        blocking(move || read_keys(&dir).map_err(internal)).await
    }

    pub(in crate::app::tasks) async fn configuration(&self) -> Result<Value, ApiError> {
        let current = self.settings().await?;
        let providers = Provider::ALL.map(|p| {
            json!({
                "provider": p,
                "models": [p.model()],
                "defaultVoice": p.default_voice(),
                "languages": p.preview_languages(),
                "configured": current.keys.contains_key(p.name()),
                "inputRate": if p == Provider::Google { 16000 } else { 24000 },
            })
        });
        Ok(json!({
            "visible": !current.hidden,
            "providers": providers,
            "previewHashes": preview::hashes(),
        }))
    }

    pub(in crate::app::tasks) async fn configure(
        &self,
        visible: Option<bool>,
        provider: Option<Provider>,
        key: Option<String>,
    ) -> Result<(), ApiError> {
        let _guard = self.settings_write.lock().await;
        let mut next = self.settings().await?;

        if let Some(show) = visible {
            next.hidden = !show
        }
        if let Some(p) = provider {
            if let Some(key) = key {
                next.keys.insert(
                    p.name().into(),
                    validate_key(&key).map_err(|_| invalid("Enter a valid API key."))?,
                );
            } else {
                next.keys.remove(p.name());
            }
        }

        let dir = self.root.with_file_name("voice-chat");
        blocking(move || write_keys(&dir, &next).map_err(internal)).await?;
        self.changed("settings");
        Ok(())
    }

    pub(super) async fn key(&self, p: Provider) -> Result<String, ApiError> {
        self.settings()
            .await?
            .keys
            .remove(p.name())
            .ok_or_else(|| invalid("Configure the voice service first."))
    }

    pub(in crate::app::tasks) async fn voices(&self, p: Provider) -> Result<Value, ApiError> {
        let key = self.key(p).await?;
        timeout(Duration::from_secs(25), p.voices(&key))
            .await
            .map_err(|_| internal("Voice list timed out."))?
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Choice, Uuid, transcript};
    use super::*;
    use futures_util::{SinkExt, StreamExt};
    use tokio::net::TcpListener;
    use tokio_tungstenite::{accept_async, tungstenite::Message};

    #[tokio::test]
    async fn settings_are_separate_and_do_not_return_or_validate_credentials() {
        let temp = tempfile::tempdir().unwrap();
        let calls = Calls::new(temp.path().join("call-transcripts"));
        assert!(
            calls.configuration().await.unwrap()["visible"]
                .as_bool()
                .unwrap()
        );
        for p in Provider::ALL {
            calls
                .configure(None, Some(p), Some("test-secret".into()))
                .await
                .unwrap();
            assert_eq!(calls.key(p).await.unwrap(), "test-secret")
        }
        let config = calls.configuration().await.unwrap();
        assert!(
            config["providers"]
                .as_array()
                .unwrap()
                .iter()
                .all(|p| p["configured"] == true)
        );
        assert!(!config.to_string().contains("test-secret"));
        for p in Provider::ALL {
            let catalogue = config["providers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["provider"] == p.name())
                .unwrap();
            assert!(
                catalogue["languages"]
                    .as_array()
                    .unwrap()
                    .contains(&json!("ko"))
            );
            let choice = Choice {
                provider: p,
                model: p.model().into(),
                voice: p.default_voice().into(),
            };
            assert!(calls.preview(&choice, "unknown").await.is_err());
        }
        calls
            .configure(Some(false), Some(Provider::Openai), None)
            .await
            .unwrap();
        assert!(calls.key(Provider::Openai).await.is_err());
        assert_eq!(calls.configuration().await.unwrap()["visible"], false);
        assert!(calls.key(Provider::Meta).await.is_ok());
        assert!(!temp.path().join("voice").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::{PermissionsExt, symlink};
            let path = temp.path().join("voice-chat/keys.json");
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
            symlink(temp.path(), &calls.root).unwrap();
            assert!(transcript::path(&calls.root, &Uuid::new_v4().to_string()).is_err());
            assert!(transcript::path(&calls.root, "../keys").is_err());
        }
    }

    #[tokio::test]
    async fn openai_preview_feeds_silence_after_ready_without_a_call_or_transcript() {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let temp = tempfile::tempdir().unwrap();
        let mut calls = Calls::new(temp.path().join("call-transcripts"));
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        calls.mock_endpoint = Some(format!("ws://{}", server.local_addr().unwrap()));
        let provider = Provider::Openai;
        calls
            .configure(None, Some(provider), Some("example-key".into()))
            .await
            .unwrap();
        let choice = Choice {
            provider,
            model: provider.model().into(),
            voice: "noeul".into(),
        };

        let (heard, first_chunk) = tokio::sync::oneshot::channel();
        let fixture = tokio::spawn(async move {
            let mut wire = accept_async(server.accept().await.unwrap().0)
                .await
                .unwrap();
            let start = wire.next().await.unwrap().unwrap().into_text().unwrap();
            let start: Value = serde_json::from_str(&start).unwrap();
            assert_eq!(start["type"], "session.start");
            assert_eq!(start["session"]["store"], false);
            assert_eq!(start["session"]["audio"]["output"]["voice"], "noeul");
            assert_eq!(start["session"]["delegation"]["type"], "client");
            wire.send(Message::text(r#"{"type":"session.started"}"#))
                .await
                .unwrap();
            let read = wire.next().await.unwrap().unwrap().into_text().unwrap();
            let read: Value = serde_json::from_str(&read).unwrap();
            assert_eq!(read["type"], "session.instructions.append");
            assert!(read["content"].as_str().unwrap().contains("안녕하세요"));

            for _ in 0..2 {
                let msg = wire.next().await.unwrap().unwrap().into_text().unwrap();
                let frame: Value = serde_json::from_str(&msg).unwrap();
                assert_eq!(frame["type"], "session.input_audio.append");
                let audio = STANDARD.decode(frame["audio"].as_str().unwrap()).unwrap();
                assert_eq!(audio, vec![0; 1920]);
            }
            wire.send(Message::text(
                r#"{"type":"session.output_audio.delta","delta":"AAA="}"#,
            ))
            .await
            .unwrap();
            wire.send(Message::text(
                r#"{"type":"session.output_audio.delta","delta":"AQI="}"#,
            ))
            .await
            .unwrap();
            // Do not release the second chunk until the caller got the first.
            first_chunk.await.unwrap();
            wire.send(Message::text(
                r#"{"type":"session.output_audio.delta","delta":"AwQ="}"#,
            ))
            .await
            .unwrap();
            wire.send(Message::text(
                json!({"type":"session.output_audio.delta", "delta":STANDARD.encode([0; 48_000])})
                    .to_string(),
            ))
            .await
            .unwrap();
            while let Some(Ok(Message::Text(text))) = wire.next().await {
                if text.contains("session.close") {
                    return;
                }
            }
            panic!("Missing session.close");
        });
        let mut pcm = timeout(Duration::from_secs(5), calls.preview(&choice, "ko"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(pcm.next().await.unwrap().unwrap(), [1, 2]);
        heard.send(()).unwrap();
        assert_eq!(pcm.next().await.unwrap().unwrap(), [3, 4]);
        assert_eq!(pcm.next().await.unwrap().unwrap().len(), 48_000);
        assert!(pcm.next().await.is_none());
        fixture.await.unwrap();
        assert!(calls.active.lock().await.is_none());
        assert!(!calls.root.exists());
    }
}
