use super::{ApiError, DELEGATE, Event, Fragment, Speaker, Value, audio, event_id, failure, json};

pub(super) const MODEL: &str = "muse-realtime-voice-1.0";
pub(super) const URL: &str = "wss://api.meta.ai/v1/voice/realtime";

pub(super) fn start(voice: &str, key: &str, instructions: &str) -> Value {
    let format = json!({"type": "audio/pcm", "rate": 24000});
    json!({
        "model": MODEL,
        "authorization": {"access_token": key},
        "session": {
            "instructions": instructions,
            "audio": {"input": {"format": format}, "output": {"format": format, "voice": voice}},
            "delegation": {"type": "CLIENT"},
            "delegation_instructions": DELEGATE,
        },
    })
}

fn wrap(message: Value) -> Value {
    json!({"type": message["type"], "event_id": event_id(), "message": message})
}

pub(super) fn audio_input(data: String) -> Value {
    wrap(json!({"type": "input_audio_buffer.append", "audio": data}))
}

fn item(id: Option<&str>, text: &str) -> Value {
    let mut item = match id {
        Some(id) => json!({"type": "commentary", "role": "delegation_output", "delegation_id": id}),
        None => json!({"type": "instruction", "role": "developer"}),
    };
    item["content"] = json!([{"type":"input_text","text":text}]);
    wrap(json!({"type": "conversation.item.create", "item": item}))
}

pub(super) fn background(text: &str) -> Value {
    item(None, &format!("Silent background only: {}", json!(text)))
}

pub(super) fn say(id: Option<&str>, text: &str) -> Vec<Value> {
    vec![item(id, text), wrap(json!({"type": "response.create"}))]
}

pub(super) fn parse(e: &Value) -> Result<Event, ApiError> {
    let m = &e["message"];
    let id = m["item_id"].as_str();
    Ok(match e["type"].as_str().unwrap_or_default() {
        "session.created" => Event::Ready,
        "response.output_audio.delta" => return audio(&m["delta"]),
        "input_audio_buffer.speech_started" => Event::Interrupt,
        "conversation.item.input_audio_transcription.delta" => {
            Fragment::delta(Speaker::User, &m["delta"], id)
        }
        "conversation.item.input_audio_transcription.completed" => {
            Fragment::replace(Speaker::User, &m["transcript"], id)
        }
        "response.output_audio_transcript.delta" => Fragment::delta(Speaker::Bot, &m["delta"], id),
        "response.output_audio_transcript.done" => {
            Fragment::replace(Speaker::Bot, &m["transcript"], id)
        }
        "conversation.delegation.created" => Event::Delegate(
            m["delegation_id"].as_str().ok_or_else(failure)?.into(),
            m.get("arguments").cloned(),
        ),
        "session.closed" => Event::Closed,
        "error" => return Err(failure()),
        _ => Event::Other,
    })
}
