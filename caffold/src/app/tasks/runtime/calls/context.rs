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

pub(super) struct Entry {
    at: u128,
    source: Source,
    pub(super) speaker: Speaker,
    pub(super) text: String,
}

enum Source {
    Chat,
    Call,
}

pub(super) async fn recent(runtime: &TaskRuntime, id: &str, driver: &Driver) -> Vec<Entry> {
    let (bot, task) = {
        let slot = runtime.calls.active.lock().await;
        let Some(call) = slot.as_ref().filter(|c| c.row.call_id == id) else {
            return Vec::new();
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
                        source: Source::Call,
                        speaker: line.speaker,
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
        let (speaker, text) = match &item.kind {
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
                (Speaker::User, text)
            }
            ItemKind::AssistantMessage { text, phase, .. }
                if direct && *phase != Some(MessagePhase::Progress) && text.trim() != "[ACK]" =>
            {
                (Speaker::Bot, text.trim())
            }
            _ => continue,
        };
        if !text.is_empty() {
            entries.push(Entry {
                at,
                source: Source::Chat,
                speaker,
                text: text.to_owned(),
            });
        }
    }
    entries
}

fn excerpt(mut entries: Vec<Entry>) -> Vec<Entry> {
    // Both histories arrive newest first. Stable sorting preserves order inside a turn.
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.at));
    let mut left = LIMIT;
    let mut lines = Vec::new();
    for mut entry in entries {
        // Charge every provider for the same labels and separators, even with native roles.
        let cost = entry.label().len() + usize::from(!lines.is_empty());
        let Some(room) = left.checked_sub(cost) else {
            break;
        };
        if entry.text.is_empty() {
            continue;
        }
        if entry.text.len() > room {
            let start = entry.text.ceil_char_boundary(entry.text.len() - room);
            if start < entry.text.len() {
                entry.text = entry.text[start..].to_owned();
                lines.push(entry);
            }
            break;
        }
        left = room - entry.text.len();
        lines.push(entry);
    }
    lines.reverse();
    lines
}

pub(super) fn labeled(entries: &[Entry]) -> String {
    entries
        .iter()
        .map(|entry| format!("{}{}", entry.label(), entry.text))
        .collect::<Vec<_>>()
        .join("\n")
}

impl Entry {
    fn label(&self) -> &'static str {
        match (&self.source, self.speaker) {
            (Source::Chat, Speaker::User) => "[Chat / User] ",
            (Source::Chat, Speaker::Bot) => "[Chat / Bot] ",
            (Source::Call, Speaker::User) => "[Call / User] ",
            (Source::Call, Speaker::Bot) => "[Call / Bot] ",
        }
    }

    #[cfg(test)]
    pub(super) fn chat(speaker: Speaker, text: &str) -> Self {
        Self {
            at: 0,
            source: Source::Chat,
            speaker,
            text: text.into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn another_call_id_cannot_read_the_active_bots_history() {
        use super::super::{Provider, tests::start_call_with_history};

        let (_dir, state, client, id) =
            start_call_with_history(Provider::Google, None, "private").await;
        let runtime = &state.task_runtime;

        assert!(recent(runtime, "other", &client.driver()).await.is_empty());
        assert!(
            !client
                .mock_requests()
                .await
                .iter()
                .any(|(method, _)| method == "thread/turns/list")
        );
        runtime.finish_call(&id, None).await.unwrap();
    }

    #[test]
    fn background_task_messages_are_not_direct_chat() {
        use crate::agent::{ActivityStatus, ConversationItem, TurnStatus};

        let turn = Turn {
            id: "background".into(),
            origin: TurnOrigin::BackgroundTask(Default::default()),
            status: TurnStatus::Completed,
            started_at_ms: Some(10),
            completed_at_ms: Some(20),
            items: vec![ConversationItem {
                id: "report".into(),
                observed_at_ms: None,
                status: ActivityStatus::Completed,
                kind: ItemKind::UserMessage {
                    text: "private report".into(),
                    content: vec![],
                },
            }],
        };
        assert!(direct_chat(turn).is_empty());
    }

    #[test]
    fn newest_first_budget_preserves_chronology_speaker_and_utf8() {
        assert!(excerpt(vec![]).is_empty());
        let result = excerpt(vec![
            Entry {
                at: 40,
                source: Source::Chat,
                speaker: Speaker::Bot,
                text: "ok".into(),
            },
            Entry {
                at: 40,
                source: Source::Chat,
                speaker: Speaker::User,
                text: "진행하자".into(),
            },
            Entry {
                at: 10,
                source: Source::Chat,
                speaker: Speaker::User,
                text: "old".into(),
            },
            Entry {
                at: 45,
                source: Source::Call,
                speaker: Speaker::Bot,
                text: "done".into(),
            },
            Entry {
                at: 25,
                source: Source::Call,
                speaker: Speaker::User,
                text: "가🎤".repeat(1000),
            },
        ]);
        assert_eq!(result.len(), 4);
        assert_eq!(result[0].speaker, Speaker::User);
        let result = labeled(&result);
        assert!((LIMIT - 3..=LIMIT).contains(&result.len()));
        assert!(result.starts_with("[Call / User] "));
        assert!(!result.contains("old"));
        assert!(
            result.ends_with("가🎤\n[Chat / User] 진행하자\n[Chat / Bot] ok\n[Call / Bot] done")
        );
    }

    #[test]
    fn empty_text_costs_nothing_and_an_exact_fit_excludes_older_speech() {
        let newest = "x".repeat(LIMIT - "[Chat / User] ".len());
        let result = excerpt(vec![
            Entry::chat(Speaker::Bot, ""),
            Entry::chat(Speaker::User, &newest),
            Entry::chat(Speaker::Bot, "older"),
        ]);
        assert_eq!(labeled(&result), format!("[Chat / User] {newest}"));
    }

    #[test]
    fn an_incomplete_oldest_character_never_leaves_an_empty_speaker() {
        let newest = "x".repeat(LIMIT - "[Chat / User] \n[Call / Bot] ".len() - 3);
        let result = excerpt(vec![
            Entry {
                at: 2,
                source: Source::Call,
                speaker: Speaker::Bot,
                text: newest.clone(),
            },
            Entry {
                at: 1,
                source: Source::Chat,
                speaker: Speaker::User,
                text: "🎤".into(),
            },
        ]);
        assert_eq!(labeled(&result), format!("[Call / Bot] {newest}"));
    }
}
