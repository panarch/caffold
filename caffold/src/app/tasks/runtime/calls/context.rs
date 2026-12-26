//! A short excerpt for the first exchange. The Bot adds its own background separately.
use super::{
    TaskRuntime, blocking, internal,
    transcript::{self, Speaker},
};
use crate::{
    agent::{Driver, ItemKind, MessagePhase, Turn, TurnOrigin},
    app::tasks::{events::strip_ambient_browser_context, sent_by_agent::SentPrompt},
};
use tokio::time::{Duration, timeout};

pub(super) const LIMIT: usize = 6_144;
const PAGE: usize = 16;

struct Entry {
    at: u128,
    label: &'static str,
    text: String,
}

pub(super) async fn recent(runtime: &TaskRuntime, id: &str, driver: &Driver) -> String {
    let (bot, task) = {
        let slot = runtime.calls.active.lock().await;
        let Some(call) = slot.as_ref().filter(|c| c.row.call_id == id) else {
            return String::new();
        };
        (call.row.bot_id.clone(), call.task.clone())
    };

    let root = runtime.calls.root.clone();
    let store = runtime.task_store.clone();
    let calls = blocking(move || {
        let mut entries = Vec::new();
        let mut size = 0;
        let mut cursor: Option<(i64, String)> = None;
        while size < LIMIT {
            let before = cursor.as_ref().map(|(at, id)| (*at, id.as_str()));
            let rows = store
                .read(|t| t.calls(Some(&bot), before, PAGE as i64))
                .map_err(internal)?;
            cursor = rows.last().map(|c| (c.created_at, c.call_id.clone()));
            let last = rows.len() < PAGE;
            for call in rows {
                let Some(at) = call.connected_at else {
                    continue;
                };
                let Ok(lines) = transcript::read(&root, &call.call_id) else {
                    continue;
                };
                for line in lines.into_iter().rev() {
                    size += line.text.len();
                    entries.push(Entry {
                        at: (at as u128).saturating_add(line.offset_ms),
                        label: match line.speaker {
                            Speaker::User => "[Call / User] ",
                            Speaker::Bot => "[Call / Bot] ",
                        },
                        text: line.text,
                    });
                    if size >= LIMIT {
                        break;
                    }
                }
                if size >= LIMIT {
                    break;
                }
            }
            if last {
                break;
            }
        }
        Ok(entries)
    });

    // Slow history reads must not hold up a call. Keep completed pages from either source.
    let mut entries = Vec::new();
    let chat = async {
        let mut cursor = None;
        let mut size = 0;
        while size < LIMIT {
            let Ok(page) = driver.read_turns(&task, cursor.as_deref(), PAGE).await else {
                break;
            };
            for turn in page.turns {
                for entry in direct_chat(turn).into_iter().rev() {
                    size += entry.text.len();
                    entries.push(entry);
                    if size >= LIMIT {
                        return;
                    }
                }
            }
            if page.next_cursor.is_none() || page.next_cursor == cursor {
                break;
            }
            cursor = page.next_cursor;
        }
    };
    let wait = Duration::from_secs(1);
    let (_, calls) = tokio::join!(timeout(wait, chat), timeout(wait, calls));
    if let Ok(Ok(lines)) = calls {
        entries.extend(lines);
    }
    excerpt(entries)
}

fn direct_chat(turn: Turn) -> Vec<Entry> {
    if matches!(turn.origin, TurnOrigin::BackgroundTask(_)) {
        return Vec::new();
    }
    let at = turn
        .started_at_ms
        .or(turn.completed_at_ms)
        .unwrap_or_default() as u128;
    let mut direct = false;
    let mut entries = Vec::new();
    for item in turn.items {
        let (label, text) = match &item.kind {
            ItemKind::UserMessage { text, .. } => {
                let body = strip_ambient_browser_context(text).trim();
                direct = SentPrompt::read(text).is_none() && SentPrompt::read(body).is_none();
                if !direct {
                    continue;
                }
                // File lists are added by promptWithAttachedFiles in the user's locale.
                let text = match body.rsplit_once("\n\n") {
                    Some((body, list)) if list.contains("\n- .caffold/uploads/") => body,
                    None if body.contains("\n- .caffold/uploads/") => "",
                    _ => body,
                };
                ("[Chat / User] ", text)
            }
            ItemKind::AssistantMessage { text, phase, .. }
                if direct && *phase != Some(MessagePhase::Progress) && text.trim() != "[ACK]" =>
            {
                ("[Chat / Bot] ", text.trim())
            }
            _ => continue,
        };
        if !text.is_empty() {
            entries.push(Entry {
                at,
                label,
                text: text.to_owned(),
            });
        }
    }
    entries
}

fn excerpt(mut entries: Vec<Entry>) -> String {
    // Both histories arrive newest first. Stable sorting preserves order inside a turn.
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.at));
    let mut left = LIMIT;
    let mut lines = Vec::new();
    for Entry { label, text, .. } in entries {
        let Some(room) = left.checked_sub(label.len() + usize::from(!lines.is_empty())) else {
            break;
        };
        let start = text.ceil_char_boundary(text.len().saturating_sub(room));
        if text.is_empty() {
            continue;
        }
        if start == text.len() {
            break;
        }
        lines.push(format!("{label}{}", &text[start..]));
        left = room - (text.len() - start);
        if start != 0 {
            break;
        }
    }
    lines.reverse();
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newest_first_budget_preserves_chronology_speaker_and_utf8() {
        assert_eq!(excerpt(vec![]), "");
        let result = excerpt(vec![
            Entry {
                at: 40,
                label: "[Chat / Bot] ",
                text: "ok".into(),
            },
            Entry {
                at: 40,
                label: "[Chat / User] ",
                text: "진행하자".into(),
            },
            Entry {
                at: 10,
                label: "[Chat / User] ",
                text: "old".into(),
            },
            Entry {
                at: 45,
                label: "[Call / Bot] ",
                text: "done".into(),
            },
            Entry {
                at: 25,
                label: "[Call / User] ",
                text: "가🎤".repeat(1000),
            },
        ]);
        assert!((LIMIT - 3..=LIMIT).contains(&result.len()));
        assert!(result.starts_with("[Call / User] "));
        assert!(!result.contains("old"));
        assert!(
            result.ends_with("가🎤\n[Chat / User] 진행하자\n[Chat / Bot] ok\n[Call / Bot] done")
        );
    }
}
