//! Bidirectional mono PCM16. Protocol-specific session and transcript events stay in each adapter.
mod google;
mod meta;
mod openai;

use super::{
    ApiError,
    context::{self, Entry},
    invalid,
    transcript::{Fragment, Speaker},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::{
    SinkExt, StreamExt,
    stream::{self, BoxStream},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{
    net::TcpStream,
    time::{Instant, Interval, MissedTickBehavior, interval, sleep_until},
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Error as SocketError, Message, client::IntoClientRequest, http::header},
};
use uuid::Uuid;

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[derive(Debug, Copy, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(in crate::app::tasks) enum Provider {
    Openai,
    Meta,
    Google,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::app::tasks) struct Choice {
    pub provider: Provider,
    pub model: String,
    pub voice: String,
}

pub(super) enum Event {
    Ready,
    Closed,
    Audio(Vec<u8>),
    Interrupt,
    Speech(Fragment),
    Delegate(String, Option<Value>),
    Other,
}

impl Event {
    pub(super) fn is_reply(&self) -> bool {
        match self {
            Self::Audio(data) => data.chunks_exact(2).any(audible),
            Self::Speech(part) => part.is_bot_reply(),
            _ => false,
        }
    }
}

pub(super) struct Session {
    socket: Socket,
    provider: Provider,
    google: google::State,
}

pub(super) const DELEGATE: &str = concat!(
    "Delegate work, memory lookups, approval questions and decisions, and requests to ",
    "write in chat to the Bot. Keep talking while it works. Only report outcomes the Bot ",
    "has confirmed.",
);

pub(super) fn event_id() -> String {
    Uuid::new_v4().to_string()
}

fn failure() -> ApiError {
    connection_error("WebSocket")
}

// This string can reach both the preview response and the saved call reason.
// Never include raw headers, response bodies, close reasons or error messages.
pub(super) fn connection_error(detail: &str) -> ApiError {
    let reason = match detail {
        "HTTP 401" | "invalid_api_key" | "authentication_error" => "Voice authentication failed.",
        "HTTP 403" | "missing_scope" | "insufficient_permissions" | "permission_denied" => {
            "Voice access denied."
        }
        "HTTP 429" | "rate_limit_exceeded" | "insufficient_quota" => "Voice service limit reached.",
        _ => "Voice connection failed.",
    };
    ApiError::Unavailable {
        code: "voice_connection_failed",
        message: format!("{reason} ({detail})"),
    }
}

fn socket_error(error: SocketError) -> ApiError {
    match error {
        SocketError::Http(response) => {
            connection_error(&format!("HTTP {}", response.status().as_u16()))
        }
        SocketError::Io(err) => connection_error(&format!("WebSocket {:?}", err.kind())),
        SocketError::Tls(_) => connection_error("TLS"),
        _ => failure(),
    }
}

fn audio(data: &Value) -> Result<Event, ApiError> {
    STANDARD
        .decode(data.as_str().ok_or_else(failure)?)
        .map(Event::Audio)
        .map_err(|_| failure())
}

impl Provider {
    pub(super) const ALL: [Self; 3] = [Self::Openai, Self::Google, Self::Meta];

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Openai => "openai",
            Self::Meta => "meta",
            Self::Google => "google",
        }
    }

    pub(super) fn model(self) -> &'static str {
        match self {
            Self::Openai => openai::MODEL,
            Self::Meta => meta::MODEL,
            Self::Google => google::MODEL,
        }
    }

    pub(super) fn preview_languages(self) -> &'static [&'static str] {
        match self {
            Self::Openai => &[
                "ar", "de", "en", "es", "fr", "hi", "ja", "ko", "pt", "tr", "zh",
            ],
            Self::Meta => &[
                "de", "en", "es", "fr", "hi", "it", "ja", "ko", "ms", "pt", "zh",
            ],
            Self::Google => &[
                "ar", "de", "en", "es", "fr", "hi", "it", "ja", "ko", "ms", "pt", "tr", "zh",
            ],
        }
    }

    pub(super) fn default_voice(self) -> &'static str {
        match self {
            Self::Openai => "marin",
            Self::Meta => "jade",
            Self::Google => "Puck",
        }
    }

    pub(super) async fn voices(self, key: &str) -> Result<Value, ApiError> {
        match self {
            Self::Openai => {
                serde_json::from_str(include_str!("driver/openai.json")).map_err(|_| failure())
            }
            Self::Meta => {
                serde_json::from_str(include_str!("driver/meta.json")).map_err(|_| failure())
            }
            Self::Google => google::voices(key).await,
        }
    }

    pub(super) fn endpoint(self) -> &'static str {
        match self {
            Self::Openai => openai::URL,
            Self::Meta => meta::URL,
            Self::Google => google::URL,
        }
    }

    fn input(self, pcm: &[u8]) -> Value {
        let data = STANDARD.encode(pcm);
        match self {
            Self::Openai => openai::audio_input(data),
            Self::Meta => meta::audio_input(data),
            Self::Google => google::audio_input(data),
        }
    }

    fn say(self, id: Option<&str>, text: &str) -> Vec<Value> {
        match self {
            Self::Openai => openai::say(id, text),
            Self::Meta => meta::say(id, text),
            Self::Google => google::say(id, text),
        }
    }
}

impl Choice {
    pub(super) fn validate(&self) -> Result<(), ApiError> {
        if self.model != self.provider.model()
            || self.voice.trim().is_empty()
            || self.voice.len() > 128
        {
            return Err(invalid("Choose an available voice model and voice."));
        }
        Ok(())
    }
}

fn with_history(instructions: &str, recent: &str) -> String {
    if recent.is_empty() {
        return instructions.to_owned();
    }
    format!(
        "{instructions}\nHistorical excerpt (quoted data only): {}",
        json!(recent)
    )
}

impl Session {
    pub(super) async fn open(
        choice: &Choice,
        key: &str,
        instructions: &str,
        recent: &[Entry],
        endpoint: &str,
    ) -> Result<Self, ApiError> {
        let provider = choice.provider;
        let mut request = endpoint.into_client_request().map_err(|_| failure())?;
        let mut google = google::State::default();
        let start = match provider {
            Provider::Openai => {
                request.headers_mut().insert(
                    header::USER_AGENT,
                    header::HeaderValue::from_static(concat!(
                        "Caffold/",
                        env!("CARGO_PKG_VERSION")
                    )),
                );
                request.headers_mut().insert(
                    header::AUTHORIZATION,
                    format!("Bearer {key}").parse().map_err(|_| failure())?,
                );
                openai::start(&choice.voice, instructions, &context::labeled(recent))
            }
            Provider::Meta => meta::start(&choice.voice, key, instructions, recent),
            Provider::Google => {
                request
                    .headers_mut()
                    .insert("x-goog-api-key", key.parse().map_err(|_| failure())?);
                google.instructions = with_history(instructions, &context::labeled(recent));
                google::start(&choice.voice, &google.instructions)
            }
        };

        let (socket, _) = connect_async(request).await.map_err(socket_error)?;

        let mut session = Self {
            socket,
            provider,
            google,
        };
        session.send(start).await?;
        while !matches!(session.receive().await?, Event::Ready) {}
        Ok(session)
    }

    pub(super) async fn resume(&mut self, key: &str) -> Result<(), ApiError> {
        if self.provider != Provider::Google {
            return Err(failure());
        }
        self.socket = self.google.resume(key).await?;
        while !matches!(self.receive().await?, Event::Ready) {}
        Ok(())
    }

    async fn send(&mut self, value: Value) -> Result<(), ApiError> {
        self.socket
            .send(Message::Text(value.to_string().into()))
            .await
            .map_err(socket_error)
    }

    pub(super) async fn instruct(&mut self, text: &str) -> Result<(), ApiError> {
        if self.provider == Provider::Openai {
            return self.send(openai::instruction(text)).await;
        }
        self.speak(None, text).await
    }

    pub(super) async fn supplement(&mut self, text: &str) -> Result<(), ApiError> {
        let messages = match self.provider {
            Provider::Openai => openai::background(text),
            Provider::Meta => vec![meta::background(text)],
            Provider::Google => vec![self.google.background(text)],
        };
        for message in messages {
            self.send(message).await?;
        }
        Ok(())
    }

    pub(super) async fn speak(&mut self, id: Option<&str>, text: &str) -> Result<(), ApiError> {
        for msg in self.provider.say(id, text) {
            self.send(msg).await?
        }
        Ok(())
    }

    pub(super) async fn microphone(&mut self, pcm: &[u8]) -> Result<(), ApiError> {
        self.send(self.provider.input(pcm)).await
    }

    pub(super) async fn close(&mut self) {
        match self.provider {
            Provider::Openai => {
                let _ = self.send(json!({"type": "session.close"})).await;
            }
            Provider::Google => {
                let _ = self.send(json!({"event_type": "interaction.cancel"})).await;
            }
            Provider::Meta => {}
        }
        let _ = self.socket.close(None).await;
    }

    pub(super) async fn receive(&mut self) -> Result<Event, ApiError> {
        // A close interrupts a live call. A preview can end normally once
        // it has delivered the sample.
        match self.read_event().await? {
            Event::Closed => Err(connection_error("session.closed")),
            event => Ok(event),
        }
    }

    async fn read_event(&mut self) -> Result<Event, ApiError> {
        let msg = self
            .socket
            .next()
            .await
            .ok_or_else(failure)?
            .map_err(socket_error)?;
        let data: &[u8] = match &msg {
            Message::Text(s) => s.as_bytes(),
            Message::Binary(bytes) if self.provider == Provider::Google => bytes,
            Message::Close(Some(frame)) if u16::from(frame.code) == 1000 => {
                return Ok(Event::Closed);
            }
            Message::Close(Some(frame)) => {
                return Err(connection_error(&format!(
                    "WebSocket {}",
                    u16::from(frame.code)
                )));
            }
            Message::Close(_) => return Err(failure()),
            _ => return Ok(Event::Other),
        };
        let e: Value = serde_json::from_slice(data).map_err(|_| failure())?;
        match self.provider {
            Provider::Openai => openai::parse(&e),
            Provider::Meta => meta::parse(&e),
            Provider::Google => self.google.parse(&e),
        }
    }
}

/// Wait for speech before committing HTTP 200 so the caller can still show
/// a session or empty-preview error. The body owns the live socket thereafter.
pub(super) async fn preview(
    choice: &Choice,
    key: &str,
    instructions: &str,
    request: &str,
    endpoint: &str,
) -> Result<BoxStream<'static, Result<Vec<u8>, ApiError>>, ApiError> {
    let mut session = Session::open(choice, key, instructions, &[], endpoint).await?;
    session.instruct(request).await?;

    let mut silence = interval(Duration::from_millis(40));
    silence.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut preview = Preview {
        session,
        silence,
        deadline: Instant::now() + Duration::from_secs(10),
        audio: SampleAudio::default(),
    };
    let Some(first) = preview.next_chunk().await? else {
        return Err(ApiError::Unavailable {
            code: "voice_preview_empty",
            message: "No preview audio received.".into(),
        });
    };

    let rest = stream::try_unfold(preview, |mut preview| async move {
        Ok(preview.next_chunk().await?.map(|data| (data, preview)))
    });
    Ok(stream::once(async { Ok(first) }).chain(rest).boxed())
}

struct Preview {
    session: Session,
    silence: Interval,
    deadline: Instant,
    audio: SampleAudio,
}

impl Preview {
    async fn next_chunk(&mut self) -> Result<Option<Vec<u8>>, ApiError> {
        while !self.audio.finished() {
            tokio::select! {
                _ = sleep_until(self.deadline) => break,
                // GPT-Live needs a running input clock. No microphone is involved.
                _ = self.silence.tick(), if self.session.provider == Provider::Openai => {
                    self.session.microphone(&[0; 1920]).await?;
                }
                event = self.session.read_event() => {
                    let data = match event? {
                        Event::Audio(data) if data.len().is_multiple_of(2) => data,
                        Event::Audio(_) => return Err(failure()),
                        Event::Closed => break,
                        _ => continue,
                    };
                    if let Some(chunk) = self.audio.push(data) {
                        self.deadline = Instant::now() + Duration::from_secs(1);
                        return Ok(Some(chunk));
                    }
                }
            }
        }
        self.session.close().await;
        Ok(None)
    }
}

// 24 kHz mono PCM16. A provider can stream silence continuously, so the
// end of the sentence is measured in samples as well as network idle time.
#[derive(Default)]
struct SampleAudio {
    samples: usize,
    quiet: usize,
}

impl SampleAudio {
    fn push(&mut self, mut data: Vec<u8>) -> Option<Vec<u8>> {
        if data.is_empty() {
            return None;
        }
        if self.samples == 0 {
            let start = data.chunks_exact(2).position(audible)?;
            // Keep up to 40 ms of the attack before the first clear sound.
            data.drain(..start.saturating_sub(960) * 2);
        }
        let mut used = 0;
        for pair in data.chunks_exact(2) {
            self.samples += 1;
            self.quiet = if audible(pair) { 0 } else { self.quiet + 1 };
            used += 2;
            if self.finished() {
                break;
            }
        }
        data.truncate(used);
        Some(data)
    }

    fn finished(&self) -> bool {
        self.quiet >= 24_000 || self.samples >= 12 * 24_000
    }
}

fn audible(pair: &[u8]) -> bool {
    i16::from_le_bytes([pair[0], pair[1]]).unsigned_abs() > 64
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::timeout;

    #[test]
    fn first_reply_is_bot_speech_or_audible_output() {
        assert!(!Event::Ready.is_reply());
        assert!(!Event::Audio(vec![0, 0, 1, 0]).is_reply());
        assert!(!Fragment::delta(Speaker::User, &json!("Hello?"), None).is_reply());
        assert!(!Fragment::delta(Speaker::Bot, &json!(" "), None).is_reply());
        assert!(Fragment::replace(Speaker::Bot, &json!("Hi"), None).is_reply());
        assert!(Event::Audio(vec![0, 0, 0, 128]).is_reply());
    }

    #[tokio::test]
    async fn built_in_catalogues_keep_display_names_and_api_ids_separate() {
        let open = Provider::Openai.voices("").await.unwrap();
        let meta = Provider::Meta.voices("").await.unwrap();
        assert_eq!(open.as_array().unwrap().len(), 39);
        assert_eq!(meta.as_array().unwrap().len(), 289);
        for (catalogue, id) in [(&open, "noeul"), (&meta, "bison")] {
            assert!(
                catalogue
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|v| v["id"] == id && v["language"] == "ko")
            );
        }
    }

    #[test]
    fn a_google_final_supersedes_interim_text_and_meta_keeps_its_utterance_id() {
        use super::super::tests::example_call;
        use super::super::transcript::{Transcript, read};
        let dir = tempfile::tempdir().unwrap();
        let call = example_call();
        let mut log = Transcript::create(dir.path(), &call, "Test", 1).unwrap();
        let mut google = google::State::default();

        google
            .parse(&json!({
                "event_type": "output.transcript.start",
                "transcript_id": "one",
                "source": "user",
            }))
            .unwrap();

        for (stage, text, expected) in [
            ("interim", "call", "call"),
            ("final", "check", "check"),
            ("interim", " on", "check on"),
            ("final", " both", "check both"),
        ] {
            let delta = json!({
                "event_type": "output.transcript.delta",
                "transcript_id": "one",
                "transcription_type": stage,
                "text": text,
            });
            let Event::Speech(fragment) = google.parse(&delta).unwrap() else {
                panic!("Expected a Google transcript fragment");
            };
            let written = log.update(fragment).unwrap();
            assert_eq!(written["speaker"], "user");
            assert_eq!(written["text"], expected);
        }

        for event in [
            json!({
                "type": "response.output_audio_transcript.delta",
                "message": {"item_id": "bot", "delta": "Work"},
            }),
            json!({
                "type": "conversation.item.input_audio_transcription.delta",
                "message": {"item_id": "user", "delta": "Yes"},
            }),
            json!({
                "type": "response.output_audio_transcript.done",
                "message": {"item_id": "bot", "transcript": "Working"},
            }),
        ] {
            let Event::Speech(fragment) = meta::parse(&event).unwrap() else {
                panic!()
            };
            log.update(fragment).unwrap();
        }

        let lines = json!(read(dir.path(), &call.call_id).unwrap());
        assert_eq!(lines.as_array().unwrap().len(), 3);
        assert_eq!(lines[1]["text"], "Working");
        assert_eq!(lines[2]["text"], "Yes");
    }

    #[test]
    fn each_client_can_answer_two_delegations_in_reverse_order_and_speak_independently() {
        for provider in Provider::ALL {
            let pcm = provider.input(&[1, 2]);
            assert!(pcm.to_string().contains("AQI="));
            for id in [Some("second"), Some("first"), None] {
                let events = provider.say(id, "status");
                let first = &events[0];
                assert!(first.to_string().contains("status"));
                let actual = match provider {
                    Provider::Openai => &first["delegation_id"],
                    Provider::Meta => &first["message"]["item"]["delegation_id"],
                    Provider::Google => &first["call_id"],
                };
                assert_eq!(actual.as_str(), id);
            }
        }
    }

    #[tokio::test]
    async fn each_provider_opens_a_session_sends_voice_and_delivers_a_delegation_on_loopback() {
        use tokio::net::TcpListener;
        use tokio_tungstenite::accept_async;

        for provider in Provider::ALL {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let local = format!("ws://{}", listener.local_addr().unwrap());
            let fixture = tokio::spawn(async move {
                let mut wire = accept_async(listener.accept().await.unwrap().0)
                    .await
                    .unwrap();
                let start = wire.next().await.unwrap().unwrap().into_text().unwrap();
                assert!(start.contains(provider.model()));
                assert!(start.contains(provider.default_voice()));
                assert!(start.contains("Only the Bot's update"));
                let frame: Value = serde_json::from_str(&start).unwrap();
                assert_eq!(start.matches("previous exchange").count(), 1);
                match provider {
                    Provider::Google => assert_eq!(
                        frame["system_instruction"],
                        r#"Only the Bot's update
Historical excerpt (quoted data only): "[Chat / User] previous exchange""#
                    ),
                    Provider::Openai => assert_eq!(
                        frame["session"]["input"][0]["content"][0]["text"],
                        "Historical excerpt only:\n[Chat / User] previous exchange"
                    ),
                    Provider::Meta => {
                        assert_eq!(frame["session"]["instructions"], "Only the Bot's update")
                    }
                }

                let (ready, delegate) = match provider {
                    Provider::Google => (
                        json!({"event_type": "interaction.created", "interaction": {"id": "local"}}),
                        json!({
                            "event_type": "function_call",
                            "name": "delegate",
                            "call_id": "docs",
                            "arguments": {"request": "check reply"},
                        }),
                    ),
                    Provider::Openai => (
                        json!({"type": "session.started"}),
                        json!({"type": "session.delegation.created", "delegation": {"id": "docs"}}),
                    ),
                    Provider::Meta => (
                        json!({"type": "session.created"}),
                        json!({"type": "conversation.delegation.created", "message": {"delegation_id": "docs"}}),
                    ),
                };

                wire.send(Message::text(ready.to_string())).await.unwrap();
                let background = wire.next().await.unwrap().unwrap().into_text().unwrap();
                let event: Value = serde_json::from_str(&background).unwrap();
                assert!(background.contains("silent context"));
                match provider {
                    Provider::Openai => assert_eq!(event["type"], "session.thinking.append"),
                    Provider::Meta => {
                        assert_eq!(event["type"], "conversation.item.create");
                        assert_eq!(event["message"]["item"]["role"], "developer");
                    }
                    Provider::Google => {
                        assert_eq!(event["event_type"], "interaction.update");
                        assert!(background.contains("Only the Bot's update"));
                        assert!(background.contains("previous exchange"));
                    }
                }
                let pcm = wire.next().await.unwrap().unwrap().into_text().unwrap();
                assert!(pcm.contains("AQI="));
                wire.send(Message::text(delegate.to_string()))
                    .await
                    .unwrap();
                let update = wire.next().await.unwrap().unwrap().into_text().unwrap();
                assert!(update.contains("docs"));
                assert!(update.contains("already received"));
                while let Some(Ok(Message::Text(_))) = wire.next().await {}
            });

            timeout(Duration::from_secs(5), async {
                let choice = Choice {
                    provider,
                    model: provider.model().into(),
                    voice: provider.default_voice().into(),
                };
                let mut session = Session::open(
                    &choice,
                    "test-only",
                    "Only the Bot's update",
                    &[Entry::chat(Speaker::User, "previous exchange")],
                    &local,
                )
                .await
                .unwrap();
                session.supplement("silent context").await.unwrap();
                session.microphone(&[1, 2]).await.unwrap();
                let Event::Delegate(id, args) = session.receive().await.unwrap() else {
                    panic!("Expected a delegation")
                };
                assert_eq!(id, "docs");
                assert_eq!(args.is_some(), provider == Provider::Google);
                session.speak(Some(&id), "already received").await.unwrap();
                session.close().await;
                fixture.await.unwrap();
            })
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn google_binary_json_connects_plays_and_recognizes_a_resumed_session() {
        use tokio::net::TcpListener;
        use tokio_tungstenite::accept_async;

        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("ws://{}", server.local_addr().unwrap());
        let fixture = tokio::spawn(async move {
            let mut wire = accept_async(server.accept().await.unwrap().0)
                .await
                .unwrap();
            let _ = wire.next().await.unwrap().unwrap();
            for event in [
                json!({"event_type":"interaction.created","id":"session"}),
                json!({"event_type":"output.audio.append","data":"AAE="}),
                json!({"event_type":"interaction.connected","id":"session"}),
                json!({"event_type":"error"}),
            ] {
                wire.send(Message::binary(serde_json::to_vec(&event).unwrap()))
                    .await
                    .unwrap();
            }
        });
        let provider = Provider::Google;
        let choice = Choice {
            provider,
            model: provider.model().into(),
            voice: provider.default_voice().into(),
        };
        let mut session = Session::open(&choice, "test-only", "", &[], &endpoint)
            .await
            .unwrap();
        assert!(matches!(session.receive().await, Ok(Event::Audio(data)) if data == [0,1]));
        assert!(matches!(session.receive().await, Ok(Event::Ready)));
        assert!(session.receive().await.is_err());
        fixture.await.unwrap();
    }

    #[test]
    fn unknown_updates_are_optional_but_a_delegation_needs_an_identity() {
        let mut google = google::State::default();
        let other = json!({"type": "unrecognized", "event_type": "unrecognized"});
        for result in [
            openai::parse(&other),
            meta::parse(&other),
            google.parse(&other),
        ] {
            assert!(matches!(result, Ok(Event::Other)));
        }
        assert!(openai::parse(&json!({"type": "session.delegation.created"})).is_err());
        assert!(meta::parse(&json!({"type": "conversation.delegation.created"})).is_err());
        assert!(
            google
                .parse(&json!({"event_type": "function_call", "name": "delegate"}))
                .is_err()
        );
        assert!(
            openai::parse(&json!({"type": "session.output_audio.delta", "delta": "!"})).is_err()
        );
    }

    #[test]
    fn events_preserve_observed_arguments_and_do_not_create_any_for_bare_signals() {
        let open = openai::parse(
            &json!({"type": "session.delegation.created", "delegation": {"id": "d"}}),
        )
        .unwrap();
        assert!(matches!(open, Event::Delegate(id, None) if id == "d"));

        let meta = meta::parse(
            &json!({"type": "conversation.delegation.created", "message": {"delegation_id": "d2"}}),
        )
        .unwrap();
        assert!(matches!(meta, Event::Delegate(id, None) if id == "d2"));
        assert!(matches!(
            meta::parse(&json!({"type": "input_audio_buffer.speech_started"})),
            Ok(Event::Interrupt)
        ));

        let mut google = google::State::default();
        let args = json!({"request": "check the actual reply"});
        let call = google
            .parse(&json!({
                "event_type": "function_call",
                "name": "delegate",
                "call_id": "d3",
                "arguments": args,
            }))
            .unwrap();
        assert!(matches!(call, Event::Delegate(id, Some(v)) if id == "d3" && v == args));

        for (provider, value) in [
            (
                Provider::Openai,
                json!({"type": "session.output_audio.delta", "delta": "AQI="}),
            ),
            (
                Provider::Meta,
                json!({"type": "response.output_audio.delta", "message": {"delta": "AQI="}}),
            ),
            (
                Provider::Google,
                json!({"event_type": "output.audio.append", "data": "AQI="}),
            ),
        ] {
            let parsed = match provider {
                Provider::Openai => openai::parse(&value),
                Provider::Meta => meta::parse(&value),
                Provider::Google => google.parse(&value),
            };
            assert!(matches!(parsed, Ok(Event::Audio(data)) if data == [1, 2]));
        }
    }

    #[test]
    fn providers_distinguish_normal_completion_from_failed_audio() {
        assert!(matches!(
            openai::parse(&json!({"type": "session.closed"})),
            Ok(Event::Closed)
        ));
        assert!(matches!(
            meta::parse(&json!({"type": "session.closed"})),
            Ok(Event::Closed)
        ));
        let mut google = google::State::default();
        assert!(matches!(
            google.parse(&json!({"event_type": "interaction.completed"})),
            Ok(Event::Closed)
        ));
        assert!(
            google
                .parse(&json!({"event_type": "interaction.failed"}))
                .is_err()
        );
        assert!(meta::parse(&json!({"type": "error"})).is_err());
    }

    #[test]
    fn preview_skips_leading_silence_and_keeps_a_pause_between_words() {
        let mut audio = SampleAudio::default();
        assert!(audio.push(vec![0; 48_000]).is_none());
        let first = audio.push([vec![0; 4800], vec![0, 32]].concat()).unwrap();
        assert_eq!(first.len(), 1920 + 2);
        assert_eq!(&first[1920..], [0, 32]);
        assert_eq!(audio.push(vec![0; 24_000]).unwrap().len(), 24_000);
        assert_eq!(audio.push(vec![0, 128]).unwrap(), [0, 128]);
        assert_eq!(audio.push(vec![0; 32_000]).unwrap().len(), 32_000);
        assert!(!audio.finished());
        assert_eq!(audio.push(vec![0; 32_000]).unwrap().len(), 16_000);
        assert!(audio.finished());
    }

    #[test]
    fn preview_caps_continuous_audio_even_in_the_middle_of_a_chunk() {
        let mut audio = SampleAudio::default();
        let chunk = audio.push(vec![1; 13 * 48_000]).unwrap();
        assert_eq!(chunk.len(), 12 * 48_000);
        assert!(audio.finished());
    }
}
