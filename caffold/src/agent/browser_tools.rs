//! Caffold prepares the CLI workspace and accepts human input for a specific tab.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Clone, Debug)]
pub(crate) enum BrowserCall {
    Setup,
    Prepare(String),
    Save(ProfileInput),
    Request(SecretInput),
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProfileInput {
    pub(crate) name: String,
    pub(crate) purpose: String,
    pub(crate) profile_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct SecretInput {
    pub origin: String,
    pub target: SecretTarget,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum SecretTarget {
    Password { selectors: Vec<String> },
    Keypad { keys: [Point; 10] },
}

const MAX_COORDINATE: u32 = 16_383;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Point {
    pub x: u32,
    pub y: u32,
}

impl SecretInput {
    pub fn validate(&self) -> bool {
        let Ok(url) = url::Url::parse(&self.origin) else {
            return false;
        };
        if !matches!(url.scheme(), "http" | "https")
            || url.origin().ascii_serialization() != self.origin
        {
            return false;
        }

        match &self.target {
            SecretTarget::Password { selectors } => {
                (1..=2).contains(&selectors.len())
                    && selectors
                        .iter()
                        .all(|s| !s.trim().is_empty() && s.len() <= 512)
                    && (selectors.len() == 1 || selectors[0] != selectors[1])
            }

            SecretTarget::Keypad { keys } => keys.iter().enumerate().all(|(i, point)| {
                point.x <= MAX_COORDINATE && point.y <= MAX_COORDINATE && !keys[..i].contains(point)
            }),
        }
    }
}

pub(crate) fn definitions() -> [Value; 3] {
    let setup = json!({
        "name": "get_browser_setup",
        "description": "Get this Task's browserViewPath, Playwright CLI workspace and session, saved profiles, \
            readiness and host instructions. Use an optional profileId to prepare a shared browser and this \
            Task's own tab. Use the returned CLI session for navigation. Link browserViewPath to show your selected tab.",
        "inputSchema": {
            "type": "object",
            "properties": { "profileId": { "type": "string" } },
            "additionalProperties": false
        }
    });

    let save_profile = json!({
        "name": "save_browser_profile",
        "description": "Register a named login profile or change its name and purpose by profileId. \
            The profile's CLI session can serve multiple Tasks.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": { "type": "string", "minLength": 1 },
                "purpose": { "type": "string" },
                "profileId": { "type": "string" }
            },
            "required": ["name", "purpose"],
            "additionalProperties": false
        }
    });

    let password = json!({
        "type": "object",
        "properties": {
            "kind": { "const": "password" },
            "selectors": {
                "type": "array",
                "minItems": 1,
                "maxItems": 2,
                "uniqueItems": true,
                "items": { "type": "string", "minLength": 1, "maxLength": 512 }
            }
        },
        "required": ["kind", "selectors"],
        "additionalProperties": false
    });

    let coordinate = json!({ "type": "integer", "minimum": 0, "maximum": MAX_COORDINATE });
    let keypad = json!({
        "type": "object",
        "properties": {
            "kind": { "const": "keypad" },
            "keys": {
                "type": "array",
                "minItems": 10,
                "maxItems": 10,
                "uniqueItems": true,
                "items": {
                    "type": "object",
                    "properties": { "x": coordinate, "y": coordinate },
                    "required": ["x", "y"],
                    "additionalProperties": false
                }
            }
        },
        "required": ["kind", "keys"],
        "additionalProperties": false
    });

    let request_secret = json!({
        "name": "request_browser_secret",
        "description": "Ask the person to enter a secret for the selected tab at this exact HTTP(S) origin. \
            For a password give one or two unique CSS selectors of password fields in the main document. \
            For a fixed numeric keypad, inspect the current layout and supply the centers of all ten \
            distinct HTML buttons in digit order 0 through 9, in viewport CSS pixels. Do not use a keypad \
            that rearranges during entry or whose digits you cannot identify. \
            Put the returned input link in your reply and stop interacting with that tab until Caffold sends \
            the result. Never supply the secret.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "origin": { "type": "string" },
                "target": { "oneOf": [password, keypad] }
            },
            "required": ["origin", "target"],
            "additionalProperties": false
        }
    });

    [setup, save_profile, request_secret]
}

pub(crate) fn parse(name: &str, args: &Value) -> Option<Result<BrowserCall, String>> {
    Some(match name {
        "get_browser_setup" if args.as_object().is_some_and(|a| a.is_empty()) => {
            Ok(BrowserCall::Setup)
        }
        "get_browser_setup"
            if args.as_object().is_some_and(|a| a.len() == 1)
                && args["profileId"]
                    .as_str()
                    .is_some_and(|s| Uuid::parse_str(s).is_ok()) =>
        {
            Ok(BrowserCall::Prepare(
                args["profileId"].as_str().unwrap().to_owned(),
            ))
        }
        "get_browser_setup" => Err("get_browser_setup accepts only an optional profileId.".into()),

        "save_browser_profile" => serde_json::from_value(args.clone())
            .map(BrowserCall::Save)
            .map_err(|e| e.to_string()),

        "request_browser_secret" => serde_json::from_value::<SecretInput>(args.clone())
            .ok()
            .filter(SecretInput::validate)
            .map(BrowserCall::Request)
            .ok_or_else(|| {
                "Supply an exact origin and a valid password field or complete keypad layout."
                    .into()
            }),

        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_accepts_only_an_optional_profile_id() {
        assert!(matches!(
            parse("get_browser_setup", &json!({})),
            Some(Ok(BrowserCall::Setup))
        ));

        let id = Uuid::new_v4().to_string();
        let profile = json!({ "profileId": id });
        assert!(matches!(
            parse("get_browser_setup", &profile),
            Some(Ok(BrowserCall::Prepare(selected))) if selected == id
        ));

        let invalid = json!({ "profileId": "unknown" });
        assert!(parse("get_browser_setup", &invalid).unwrap().is_err());

        let override_task = json!({ "profileId": id, "taskId": "other" });
        assert!(parse("get_browser_setup", &override_task).unwrap().is_err());
    }

    #[test]
    fn a_secret_request_identifies_only_an_origin_and_target() {
        let target = json!({ "kind": "password", "selectors": ["#password"] });
        let input = json!({ "origin": "https://example.test", "target": target });
        assert!(matches!(
            parse("request_browser_secret", &input),
            Some(Ok(BrowserCall::Request(_)))
        ));

        let extra =
            json!({ "origin": "https://example.test", "target": target, "value": "example" });
        assert!(parse("request_browser_secret", &extra).unwrap().is_err());

        assert!(
            parse(
                "request_browser_secret",
                &json!({ "origin": "https://example.test/path", "target": target })
            )
            .unwrap()
            .is_err()
        );
    }

    #[test]
    fn a_fixed_keypad_requires_ten_distinct_viewport_points() {
        let keys: Vec<_> = (0..10).map(|x| json!({ "x": x + 5, "y": 12 })).collect();
        let mut request = json!({
            "origin": "https://portal.example",
            "target": { "kind": "keypad", "keys": keys }
        });
        assert!(parse("request_browser_secret", &request).unwrap().is_ok());

        request["target"]["keys"][9] = json!({ "x": 16384, "y": 12 });
        assert!(parse("request_browser_secret", &request).unwrap().is_err());

        request["target"]["keys"][9] = json!({ "x": 15, "y": 16384 });
        assert!(parse("request_browser_secret", &request).unwrap().is_err());

        request["target"]["keys"][9] = json!({ "x": 5, "y": 12 });
        assert!(parse("request_browser_secret", &request).unwrap().is_err());

        request["target"]["keys"].as_array_mut().unwrap().pop();
        assert!(parse("request_browser_secret", &request).unwrap().is_err());
    }
}
