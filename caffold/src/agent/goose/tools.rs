//! The developer extension reports the same operations in ACP and native history.
use crate::agent::{ItemKind, ToolResultPart};
use serde_json::Value;
use std::path::Path;
use url::Url;

pub(super) fn result_part(block: &Value) -> Option<ToolResultPart> {
    if block["type"] == "image" {
        return Some(ToolResultPart::Binary {
            media_type: block["mimeType"].as_str().map(str::to_owned),
        });
    }
    block["text"]
        .as_str()
        .map(|text| ToolResultPart::Text(text.into()))
}

/// Only successful operations establish that a file was changed or an image read.
/// Keep rejected calls and their explanations in the regular tool detail.
pub(super) fn completed(kind: &mut ItemKind, output: &Value, locations: &Value, cwd: &str) {
    let ItemKind::ToolCall(call) = kind else {
        return;
    };
    if call.server.as_deref() != Some("developer") {
        return;
    }
    let input = call.input.as_ref().unwrap_or(&Value::Null);
    match call.name.as_str() {
        "write" | "edit" => {
            let mut paths = locations
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v["path"].as_str())
                .filter(|p| !p.is_empty())
                .map(str::to_owned)
                .collect::<Vec<_>>();
            // The ledger has the request but not ACP's locations.
            if paths.is_empty()
                && let Some(path) = input["path"].as_str().filter(|p| !p.is_empty())
            {
                paths.push(path.to_owned());
            }
            if !paths.is_empty() {
                *kind = ItemKind::FileChange { paths };
            }
        }
        "read_image" => {
            if let Some(source) = output["source"]
                .as_str()
                .or_else(|| input["source"].as_str())
            {
                call.image_path = local_image(source, cwd);
            }
        }
        _ => {}
    }
}

fn local_image(source: &str, cwd: &str) -> Option<String> {
    if source.trim().is_empty() {
        return None;
    }
    let path = match Url::parse(source) {
        Ok(url) if url.scheme() == "file" => url.to_file_path().ok()?,
        Ok(_) => return None,
        Err(_) => Path::new(cwd).join(source),
    };
    if !path.is_absolute() {
        return None;
    }
    path.to_str().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_sources_resolve_only_to_local_files_in_the_session_environment() {
        for (source, expected) in [
            ("sub/pic.png", Some("/work/sub/pic.png")),
            ("/other/pic.png", Some("/other/pic.png")),
            ("file:///work/a%20b.png", Some("/work/a b.png")),
            ("file://remote/pic.png", None),
            ("https://example.org/pic.png", None),
            ("data:image/png;base64,AAAA", None),
            (" ", None),
        ] {
            assert_eq!(
                local_image(source, "/work").as_deref(),
                expected,
                "{source}"
            );
        }
        assert!(local_image("pic.png", "relative").is_none());
    }
}
