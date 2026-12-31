use super::{
    ApiError, DELEGATE, Event, Fragment, IntoClientRequest, Message, SinkExt, Socket, Speaker,
    Value, audio, connect_async, failure, json,
};
use std::collections::HashMap;

pub(super) const MODEL: &str = "gemini-live-1";
pub(super) const URL: &str = "wss://generativelanguage.googleapis.com/v1beta/interactions/live";

pub(super) fn start(voice: &str, instructions: &str) -> Value {
    json!({
        "event_type": "interaction.create",
        "model": MODEL,
        "store": false,
        "system_instruction": instructions,
        "tools": [{
            "type": "function",
            "name": "delegate",
            "description": DELEGATE,
            "parameters": {
                "type": "object",
                "properties": {"request": {"type": "string"}},
                "required": ["request"],
            },
        }],
        "generation_config": {
            "thinking_level": "high",
            "speech_config": [{"voice": voice}],
            "audio_config": {"input_stream": "audio/pcm;rate=16000", "vad_mode": "auto"},
        },
    })
}

pub(super) fn audio_input(data: String) -> Value {
    json!({"event_type": "input.audio.append", "data": data})
}

pub(super) fn say(id: Option<&str>, text: &str) -> Vec<Value> {
    vec![match id {
        Some(id) => json!({
            "event_type": "function_result",
            "name": "delegate",
            "call_id": id,
            "is_error": false,
            "result": {"message": text},
        }),
        None => json!({"event_type": "input", "content": [{"type": "text", "text": text}]}),
    }]
}

#[derive(Default)]
pub(super) struct State {
    pub(super) instructions: String,
    interaction: Option<String>,
    transcripts: HashMap<String, (Speaker, String)>,
}

impl State {
    pub(super) fn background(&self, text: &str) -> Value {
        // Updating this field replaces the original system instruction.
        json!({
            "event_type": "interaction.update",
            "system_instruction": format!("{}\nSilent background only: {}", self.instructions, json!(text)),
        })
    }

    pub(super) async fn resume(&self, key: &str) -> Result<Socket, ApiError> {
        let id = self.interaction.as_ref().ok_or_else(failure)?;
        let mut request = URL.into_client_request().map_err(|_| failure())?;
        request
            .headers_mut()
            .insert("x-goog-api-key", key.parse().map_err(|_| failure())?);

        let (mut socket, _) = connect_async(request).await.map_err(|_| failure())?;
        let connect = json!({"event_type": "interaction.connect", "id": id});
        socket
            .send(Message::Text(connect.to_string().into()))
            .await
            .map_err(|_| failure())?;
        Ok(socket)
    }

    pub(super) fn parse(&mut self, e: &Value) -> Result<Event, ApiError> {
        let id = e["transcript_id"].as_str().unwrap_or_default();
        let source = if e["source"] == "user" {
            Speaker::User
        } else {
            Speaker::Bot
        };
        Ok(match e["event_type"].as_str().unwrap_or_default() {
            "interaction.created" | "interaction.connected" => {
                if let Some(id) = e["interaction"]["id"]
                    .as_str()
                    .or(e["id"].as_str())
                    .or(e["interaction_id"].as_str())
                {
                    self.interaction = Some(id.into())
                }
                Event::Ready
            }
            "output.audio.append" => return audio(&e["data"]),
            "output.interrupted" => Event::Interrupt,
            "output.transcript.start" => {
                self.transcripts.insert(id.into(), (source, String::new()));
                Event::Other
            }
            "output.transcript.delta" => {
                let (speaker, confirmed) = self
                    .transcripts
                    .entry(id.into())
                    .or_insert((source, String::new()));
                let text = e["text"].as_str().unwrap_or_default();
                let line = if e["transcription_type"] == "interim" {
                    format!("{confirmed}{text}")
                } else {
                    confirmed.push_str(text);
                    confirmed.clone()
                };
                Fragment::replace(*speaker, &Value::String(line), Some(id))
            }
            "output.transcript.stop" => {
                self.transcripts.remove(id);
                Event::Other
            }
            "function_call" if e["name"] == "delegate" => Event::Delegate(
                e["call_id"].as_str().ok_or_else(failure)?.into(),
                e.get("arguments").cloned(),
            ),
            "interaction.completed" => Event::Closed,
            "error" | "interaction.failed" | "interaction.cancelled" => {
                return Err(failure());
            }
            _ => Event::Other,
        })
    }
}

pub(super) async fn voices(key: &str) -> Result<Value, ApiError> {
    let client = reqwest::Client::new();
    let mut list = Vec::new();
    let mut token = String::new();
    loop {
        let mut req = client
            .get("https://generativelanguage.googleapis.com/v1beta/voices")
            .header("x-goog-api-key", key)
            .query(&[("type", "prebuilt"), ("page_size", "1000")]);
        if !token.is_empty() {
            req = req.query(&[("page_token", &token)])
        }

        let data = req
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|_| failure())?
            .bytes()
            .await
            .map_err(|_| failure())?;
        let page: Value = serde_json::from_slice(&data).map_err(|_| failure())?;

        for v in page["voices"].as_array().ok_or_else(failure)? {
            if let Some(id) = v["id"].as_str() {
                list.push(json!({
                    "id": id,
                    "name": v["display_name"],
                    "language": v["language_code"],
                    "description": v["description"],
                    "gender": v["gender"],
                }));
            }
        }

        let Some(next) = page["next_page_token"].as_str().filter(|s| !s.is_empty()) else {
            break;
        };
        token = next.into();
    }
    Ok(Value::Array(list))
}
