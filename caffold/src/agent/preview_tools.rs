//! The same four tools are available to Tasks and bots.
use serde::Deserialize;
use serde_json::{Value, json};

pub(crate) fn definitions() -> Vec<Value> {
    let title = json!({ "type": "string", "minLength": 1 });
    let description = json!({ "type": "string" });
    let id = json!({ "type": "string", "format": "uuid" });
    vec![
        tool(
            "create_preview",
            "Create a static preview for this conversation. Write index.html and relative \
             assets in directoryPath. Share a descriptive Markdown link to url. \
             Do not start a server. If url is null, report why and retry list_previews.",
            json!({ "title": title, "description": description }),
            &["title"],
        ),
        tool(
            "list_previews",
            "List this conversation's previews with directoryPath and the current url. \
             Edit files there without publishing. Localhost links work only on the host.",
            json!({}),
            &[],
        ),
        tool(
            "update_preview",
            "Edit the title or description. Omitted fields and files stay as they are. \
             An empty description clears it.",
            json!({ "previewId": id, "title": title, "description": description }),
            &["previewId"],
        ),
        tool(
            "delete_preview",
            "Stop serving a preview and delete its folder and files.",
            json!({ "previewId": id }),
            &["previewId"],
        ),
    ]
}

fn tool(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": required,
            "additionalProperties": false,
        }
    })
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "tool",
    content = "args",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum PreviewCall {
    CreatePreview {
        title: String,
        #[serde(default)]
        description: String,
    },
    ListPreviews {},
    UpdatePreview {
        preview_id: String,
        title: Option<String>,
        description: Option<String>,
    },
    DeletePreview {
        preview_id: String,
    },
}

pub(crate) fn parse(name: &str, args: &Value) -> Option<Result<PreviewCall, String>> {
    match name {
        "create_preview" | "list_previews" | "update_preview" | "delete_preview" => {
            Some(arguments(name, args))
        }
        _ => None,
    }
}

fn arguments(name: &str, args: &Value) -> Result<PreviewCall, String> {
    let Some(fields) = args.as_object() else {
        return Err("Expected named preview arguments.".into());
    };
    if fields.values().any(Value::is_null) {
        return Err("Omit unchanged fields instead of passing null.".into());
    }

    let mut call: PreviewCall = serde_json::from_value(json!({ "tool": name, "args": args }))
        .map_err(|error| error.to_string())?;
    let title = match &mut call {
        PreviewCall::CreatePreview { title, .. } => title,
        PreviewCall::UpdatePreview {
            title: Some(title), ..
        } => title,
        PreviewCall::UpdatePreview {
            title: None,
            description: None,
            ..
        } => {
            return Err("Provide a title or description.".into());
        }
        _ => return Ok(call),
    };

    *title = title.trim().to_owned();
    if title.is_empty() {
        return Err("A preview needs a title.".into());
    }
    Ok(call)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_only_the_declared_fields() {
        for (name, args) in [
            ("create_preview", json!({"title":" "})),
            ("create_preview", json!({"title":"a","directoryPath":"/"})),
            ("list_previews", json!({"taskId":"other"})),
            ("update_preview", json!({"previewId":"id"})),
            ("update_preview", json!({"previewId":"id","title":null})),
            ("delete_preview", json!({})),
        ] {
            assert!(parse(name, &args).unwrap().is_err());
        }
        assert!(
            parse(
                "update_preview",
                &json!({"previewId":"id","description":""})
            )
            .unwrap()
            .is_ok()
        );
        assert!(parse("list_previews", &json!({})).unwrap().is_ok());
    }
}
