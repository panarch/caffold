use super::{
    ApiError, Event, Fragment, Speaker, Value, audio, connection_error, event_id, failure, json,
};

pub(super) const MODEL: &str = "gpt-live-1.2";
pub(super) const URL: &str = "wss://api.openai.com/v1/live/sessions";

pub(super) fn start(voice: &str, instructions: &str, recent: &str) -> Value {
    let mut start = json!({
        "type": "session.start",
        "event_id": event_id(),
        "session": {
            "model": MODEL,
            "store": false,
            "instructions": instructions,
            "audio": {"format": {"type": "audio/pcm", "rate": 24000}, "output": {"voice": voice}},
            "delegation": {"type": "client"},
        },
    });
    if !recent.is_empty() {
        start["session"]["input"] = json!([{
            "type": "message",
            "role": "user",
            "content": [{"type": "input_text", "text": format!("Historical excerpt only:\n{recent}")}],
        }]);
    }
    start
}

pub(super) fn background(mut text: &str) -> Vec<Value> {
    // Live accepts 500 tokens per event. A byte bound also covers multibyte text.
    let mut events = Vec::new();
    while !text.is_empty() {
        let (chunk, rest) = text.split_at(text.floor_char_boundary(500));
        events.push(json!({
            "type": "session.thinking.append",
            "event_id": event_id(),
            "delegation_id": null,
            "content": chunk,
        }));
        text = rest;
    }
    events
}

pub(super) fn audio_input(data: String) -> Value {
    json!({"type": "session.input_audio.append", "audio": data})
}

pub(super) fn instruction(text: &str) -> Value {
    json!({
        "type": "session.instructions.append",
        "event_id": event_id(),
        "delegation_id": null,
        "content": text,
    })
}

pub(super) fn say(id: Option<&str>, text: &str) -> Vec<Value> {
    vec![json!({
        "type": "session.commentary.append",
        "event_id": event_id(),
        "delegation_id": id,
        "content": text,
    })]
}

pub(super) fn parse(e: &Value) -> Result<Event, ApiError> {
    Ok(match e["type"].as_str().unwrap_or_default() {
        "session.started" => Event::Ready,
        "session.output_audio.delta" => return audio(&e["delta"]),
        "session.input_transcript.delta" => Fragment::delta(Speaker::User, &e["delta"], None),
        "session.output_transcript.delta" => Fragment::delta(Speaker::Bot, &e["delta"], None),
        "session.delegation.created" => Event::Delegate(
            e["delegation"]["id"].as_str().ok_or_else(failure)?.into(),
            e["delegation"].get("arguments").cloned(),
        ),
        "session.closed" => Event::Closed,
        "session.error" | "error" => return Err(rejected(&e["error"])),
        _ => Event::Other,
    })
}

fn rejected(error: &Value) -> ApiError {
    let code = error["code"].as_str().or_else(|| error["type"].as_str());
    if code == Some("missing_scope")
        && error["message"]
            .as_str()
            .is_some_and(|s| s.contains("api.responses.write"))
    {
        return ApiError::Unavailable {
            code: "voice_connection_failed",
            message: "OpenAI requires Responses write access. (api.responses.write)".into(),
        };
    }

    // Only protocol identifiers may leave this driver. An error message can
    // repeat part of an API key or the user's instructions.
    let code = match code {
        Some(name)
            if name.len() <= 64
                && name.contains('_')
                && name.bytes().all(|b| b == b'_' || b.is_ascii_lowercase()) =>
        {
            name
        }
        _ => "session.error",
    };
    match error["param"].as_str() {
        Some(
            field @ ("session.model"
            | "session.instructions"
            | "session.store"
            | "session.delegation"
            | "session.delegation.type"
            | "session.audio"
            | "session.audio.format"
            | "session.audio.output.voice"
            | "event_id"),
        ) => connection_error(&format!("{code} · {field}")),
        _ => connection_error(code),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_background_retains_every_character_without_requesting_speech() {
        let text = "말🎤".repeat(877);
        let messages = background(&text);
        assert!(messages.len() > 1);
        let mut result = String::new();
        for message in messages {
            assert_eq!(message["type"], "session.thinking.append");
            assert!(message["delegation_id"].is_null());
            let chunk = message["content"].as_str().unwrap();
            assert!(chunk.len() <= 500);
            result.push_str(chunk);
        }
        assert_eq!(result, text);
    }

    #[test]
    fn missing_responses_scope_does_not_echo_account_or_key_details() {
        let Err(ApiError::Unavailable { message, .. }) = parse(&json!({
            "type":"error",
            "error":{
                "type":"invalid_request_error", "code":"missing_scope",
                "message":"Missing scopes: api.responses.write. Private account and key information."
            }
        })) else {
            panic!("Expected permission failure");
        };
        assert_eq!(
            message,
            "OpenAI requires Responses write access. (api.responses.write)"
        );
    }

    #[test]
    fn session_rejection_only_reports_protocol_identifiers() {
        for (code, param, expected) in [
            (
                "invalid_model",
                "session.model",
                "Voice connection failed. (invalid_model · session.model)",
            ),
            (
                "insufficient_permissions",
                "private text",
                "Voice access denied. (insufficient_permissions)",
            ),
            (
                "sk-secret",
                "sk-secret",
                "Voice connection failed. (session.error)",
            ),
        ] {
            let Err(ApiError::Unavailable { message, .. }) = parse(&json!({
                "type":"error",
                "error":{"code": code, "param":param, "message":"private text sk-secret"},
            })) else {
                panic!("Expected session rejection");
            };
            assert_eq!(message, expected);
        }
    }
}
