//! Prompts Caffold delivers into a Task on an agent's behalf.
//!
//! Such a prompt opens with a fenced `caffold` block of TOML string keys, then
//! a blank line, then the message. The receiving agent reads the block as plain
//! text; the conversation reads it back to show the message apart from one a
//! person typed.

use std::collections::HashMap;

use super::task_path;
use crate::app::browser_use::Outcome;
use serde::Serialize;

const OPENING_FENCE: &str = "```caffold\n";
const CLOSING_FENCE: &str = "```";
const WORKTREE_INSTRUCTION: &str = "Caffold moved this Task into its managed worktree. Continue the request below in this directory.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(in crate::app::tasks) enum Sender {
    #[serde(rename = "fromTaskId")]
    Task(String),
    #[serde(rename = "fromBotId")]
    Bot(String),
}

impl Sender {
    pub(in crate::app::tasks) fn field(&self) -> (&'static str, &str) {
        match self {
            Self::Task(id) => ("fromTaskId", id),
            Self::Bot(id) => ("fromBotId", id),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::app::tasks) enum TaskTurnKind {
    Completed,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub(in crate::app::tasks) enum SentByAgent {
    #[serde(rename_all = "camelCase")]
    VoiceCall { call_id: String, kind: String },
    /// A Task or bot prompt is a reply when it names the request it
    /// answers.
    #[serde(rename_all = "camelCase")]
    TaskPrompt {
        #[serde(flatten)]
        sender: Sender,
        request_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        reply_to: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    TaskTurnEvent {
        task_id: String,
        title: String,
        task_path: String,
        kind: TaskTurnKind,
    },
    #[serde(rename_all = "camelCase")]
    SchedulePrompt {
        schedule_id: String,
        name: String,
        scheduled_at: String,
        attempted_at: String,
        time_zone: String,
    },
    /// The request an agent left for its Task to carry on with once Caffold
    /// moved it into a managed worktree.
    WorktreeContinuation { instruction: String },
    #[serde(rename_all = "camelCase")]
    BrowserSecretResult { request_id: String, status: Outcome },
}

impl SentByAgent {
    pub(in crate::app::tasks) fn task_event(
        task_id: &str,
        title: String,
        kind: TaskTurnKind,
    ) -> String {
        let body = match kind {
            TaskTurnKind::Completed => "A turn completed in this subscribed Task.",
            TaskTurnKind::Failed => "A turn failed in this subscribed Task.",
        };
        Self::TaskTurnEvent {
            task_id: task_id.to_owned(),
            title,
            task_path: task_path(task_id),
            kind,
        }
        .prompt(body)
    }

    pub(in crate::app::tasks) fn worktree_continuation() -> Self {
        Self::WorktreeContinuation {
            instruction: WORKTREE_INSTRUCTION.to_owned(),
        }
    }

    pub(in crate::app::tasks) fn prompt(&self, body: &str) -> String {
        let mut prompt = String::from(OPENING_FENCE);
        for (key, value) in self.fields() {
            prompt.push_str(key);
            prompt.push_str(" = ");
            push_basic_string(&mut prompt, value);
            prompt.push('\n');
        }
        prompt.push_str(CLOSING_FENCE);
        prompt.push_str("\n\n");
        prompt.push_str(body);
        prompt
    }

    fn fields(&self) -> Vec<(&'static str, &str)> {
        match self {
            Self::VoiceCall { call_id, kind } => {
                vec![("type", "voice-call"), ("callId", call_id), ("kind", kind)]
            }
            Self::TaskPrompt {
                sender,
                request_id,
                reply_to,
            } => {
                let mut fields = vec![
                    ("type", "task-prompt"),
                    sender.field(),
                    ("requestId", request_id.as_str()),
                ];
                if let Some(reply_to) = reply_to {
                    fields.push(("replyTo", reply_to));
                }
                fields
            }
            Self::TaskTurnEvent {
                task_id,
                title,
                task_path,
                kind,
            } => vec![
                ("type", "task-turn-event"),
                ("taskId", task_id),
                ("title", title),
                ("taskPath", task_path),
                (
                    "kind",
                    match kind {
                        TaskTurnKind::Completed => "completed",
                        TaskTurnKind::Failed => "failed",
                    },
                ),
            ],
            Self::SchedulePrompt {
                schedule_id,
                name,
                scheduled_at,
                attempted_at,
                time_zone,
            } => vec![
                ("type", "schedule-prompt"),
                ("scheduleId", schedule_id),
                ("name", name),
                ("scheduledAt", scheduled_at),
                ("attemptedAt", attempted_at),
                ("timeZone", time_zone),
            ],
            Self::BrowserSecretResult { request_id, status } => vec![
                ("type", "browser-secret-result"),
                ("requestId", request_id),
                ("status", status.code()),
            ],
            Self::WorktreeContinuation { instruction } => vec![
                ("type", "worktree-continuation"),
                ("instruction", instruction.as_str()),
            ],
        }
    }

    /// Keys a later version adds are ignored.
    fn from_fields(fields: &mut HashMap<&str, String>) -> Option<Self> {
        match fields.remove("type")?.as_str() {
            "voice-call" => Some(Self::VoiceCall {
                call_id: fields.remove("callId")?,
                kind: fields.remove("kind").filter(|kind| {
                    matches!(
                        kind.as_str(),
                        "prepare" | "cancel" | "delegate" | "approvals" | "end"
                    )
                })?,
            }),
            "task-prompt" => Some(Self::TaskPrompt {
                sender: match (fields.remove("fromTaskId"), fields.remove("fromBotId")) {
                    (Some(id), None) => Sender::Task(id),
                    (None, Some(id)) => Sender::Bot(id),
                    _ => return None,
                },
                request_id: fields.remove("requestId")?,
                reply_to: fields.remove("replyTo"),
            }),
            "schedule-prompt" => {
                let schedule_id = fields.remove("scheduleId")?;
                let name = fields.remove("name")?;
                let time_zone = fields.remove("timeZone")?;
                let scheduled_at = fields.remove("scheduledAt")?;
                let attempted_at = fields.remove("attemptedAt")?;
                if schedule_id.is_empty() || name.trim().is_empty() || time_zone.is_empty() {
                    return None;
                }
                chrono::DateTime::parse_from_rfc3339(&scheduled_at).ok()?;
                chrono::DateTime::parse_from_rfc3339(&attempted_at).ok()?;
                Some(Self::SchedulePrompt {
                    schedule_id,
                    name,
                    scheduled_at,
                    attempted_at,
                    time_zone,
                })
            }
            "task-turn-event" => {
                let task_id = fields.remove("taskId")?;
                let path = task_path(&task_id);
                if task_id.is_empty() || fields.remove("taskPath")? != path {
                    return None;
                }
                Some(Self::TaskTurnEvent {
                    task_id,
                    title: fields.remove("title")?,
                    task_path: path,
                    kind: match fields.remove("kind")?.as_str() {
                        "completed" => TaskTurnKind::Completed,
                        "failed" => TaskTurnKind::Failed,
                        _ => return None,
                    },
                })
            }
            "browser-secret-result" => Some(Self::BrowserSecretResult {
                request_id: fields.remove("requestId")?,
                status: Outcome::parse(&fields.remove("status")?)?,
            }),
            "worktree-continuation" => Some(Self::WorktreeContinuation {
                instruction: fields.remove("instruction")?,
            }),
            _ => None,
        }
    }
}

/// A prompt read back from an agent's conversation.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub(in crate::app::tasks) struct SentPrompt<'a> {
    #[serde(flatten)]
    pub(in crate::app::tasks) sender: SentByAgent,
    /// The block exactly as the agent received it.
    pub(in crate::app::tasks) header: &'a str,
    #[serde(skip)]
    pub(in crate::app::tasks) body: &'a str,
}

impl<'a> SentPrompt<'a> {
    /// `None` unless the text opens with a block this version can read in full
    /// and a message follows it, so anything else is shown as it was written.
    pub(in crate::app::tasks) fn read(text: &'a str) -> Option<Self> {
        let mut fields = HashMap::new();
        let mut end = OPENING_FENCE.len();
        for line in text.strip_prefix(OPENING_FENCE)?.split_inclusive('\n') {
            end += line.len();
            let line = line.strip_suffix('\n')?;
            if line == CLOSING_FENCE {
                let body = text[end..].strip_prefix('\n')?;
                if body.trim().is_empty() {
                    return None;
                }
                return Some(Self {
                    sender: SentByAgent::from_fields(&mut fields)?,
                    header: &text[..end - 1],
                    body,
                });
            }

            let (key, value) = line.split_once('=')?;
            let key = key.trim();
            if key.is_empty()
                || !key
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
            {
                return None;
            }
            if fields.insert(key, basic_string(value.trim())?).is_some() {
                return None;
            }
        }
        None
    }
}

/// TOML requires these to be escaped in a basic string; tab may stand as is.
fn must_escape(character: char) -> bool {
    matches!(character, '\u{0}'..='\u{8}' | '\u{a}'..='\u{1f}' | '\u{7f}' | '"' | '\\')
}

fn push_basic_string(out: &mut String, value: &str) {
    out.push('"');
    for character in value.chars() {
        match character {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            character if must_escape(character) => {
                out.push_str(&format!("\\u{:04X}", u32::from(character)));
            }
            character => out.push(character),
        }
    }
    out.push('"');
}

fn basic_string(quoted: &str) -> Option<String> {
    let inner = quoted.strip_prefix('"')?.strip_suffix('"')?;
    let mut value = String::with_capacity(inner.len());
    let mut characters = inner.chars();
    while let Some(character) = characters.next() {
        if character != '\\' {
            if must_escape(character) {
                return None;
            }
            value.push(character);
            continue;
        }
        value.push(match characters.next()? {
            'b' => '\u{8}',
            't' => '\t',
            'n' => '\n',
            'f' => '\u{c}',
            'r' => '\r',
            '"' => '"',
            '\\' => '\\',
            'u' => unicode_escape(&mut characters, 4)?,
            'U' => unicode_escape(&mut characters, 8)?,
            _ => return None,
        });
    }
    Some(value)
}

fn unicode_escape(characters: &mut std::str::Chars<'_>, digits: usize) -> Option<char> {
    let hex: String = characters.by_ref().take(digits).collect();
    if hex.len() != digits || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    char::from_u32(u32::from_str_radix(&hex, 16).ok()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const TYPE: &str = r#"type = "task-prompt""#;
    const FROM: &str = r#"fromTaskId = "T2""#;
    const REQUEST_ID: &str = r#"requestId = "R2""#;

    fn request(reply_to: Option<&str>) -> SentByAgent {
        SentByAgent::TaskPrompt {
            sender: Sender::Task("T2".into()),
            request_id: "R2".into(),
            reply_to: reply_to.map(str::to_owned),
        }
    }

    /// A block holding these key lines, followed by a message.
    fn block(lines: &[&str]) -> String {
        format!("```caffold\n{}\n```\n\nBody", lines.join("\n"))
    }

    #[test]
    fn scheduled_prompts_need_both_instants_and_a_named_source() {
        let prompt = SentByAgent::SchedulePrompt {
            schedule_id: "id".into(),
            name: "daily".into(),
            time_zone: "UTC".into(),
            scheduled_at: "2026-12-15T09:00:00Z".into(),
            attempted_at: "2026-12-15T09:03:00Z".into(),
        }
        .prompt("Read me");
        assert_eq!(SentPrompt::read(&prompt).unwrap().body, "Read me");

        for value in [
            "daily",
            "UTC",
            "09:00",
            "09:03",
            "attemptedAt",
            "scheduleId",
        ] {
            assert!(SentPrompt::read(&prompt.replace(value, "")).is_none());
        }
    }

    #[test]
    fn a_task_event_carries_only_the_source_and_outcome() {
        let title = "Fix \"escaping\"\n```";
        let prompt = SentByAgent::task_event("a/b", title.into(), TaskTurnKind::Failed);
        let read = SentPrompt::read(&prompt).unwrap();
        assert_eq!(
            json!(read),
            json!({
                "type":"task-turn-event","taskId":"a/b","title":title,
                "kind":"failed","taskPath":"/tasks/a%2Fb","header":read.header,
            })
        );

        assert!(SentPrompt::read(&prompt.replace("failed", "interrupted")).is_none());
        assert!(SentPrompt::read(&prompt.replace("/tasks/a%2Fb", "https://elsewhere")).is_none());
    }

    #[test]
    fn a_task_prompt_opens_with_its_block_and_reads_back_to_the_same_sender() {
        let prompt = request(None).prompt("Report the version.");
        assert_eq!(
            prompt,
            r#"```caffold
type = "task-prompt"
fromTaskId = "T2"
requestId = "R2"
```

Report the version."#
        );

        let read = SentPrompt::read(&prompt).unwrap();
        assert_eq!(read.sender, request(None));
        assert_eq!(read.body, "Report the version.");
        assert_eq!(
            read.header,
            r#"```caffold
type = "task-prompt"
fromTaskId = "T2"
requestId = "R2"
```"#
        );
        assert_eq!(
            json!(read),
            json!({
                "type": "task-prompt",
                "fromTaskId": "T2",
                "requestId": "R2",
                "header": read.header,
            })
        );
    }

    #[test]
    fn a_bot_sender_is_not_the_id_of_its_backing_conversation() {
        let sender = SentByAgent::TaskPrompt {
            sender: Sender::Bot("B".into()),
            request_id: "R2".into(),
            reply_to: Some("R1".into()),
        };
        let prompt = sender.prompt("Done");
        let read = SentPrompt::read(&prompt).unwrap();
        assert_eq!(read.sender, sender);
        assert_eq!(read.body, "Done");
        assert_eq!(json!(read)["fromBotId"], "B");
        assert!(json!(read).get("fromTaskId").is_none());

        let ambiguous = block(&[TYPE, FROM, r#"fromBotId = "B""#, REQUEST_ID]);
        assert!(SentPrompt::read(&ambiguous).is_none());
    }

    #[test]
    fn a_reply_names_the_request_it_answers_however_the_agent_wrote_it() {
        // What the agent gave as replyTo, and the line the block holds for it.
        for (reply_to, line) in [
            ("R1", r#"replyTo = "R1""#),
            (r#"say "hi""#, r#"replyTo = "say \"hi\"""#),
            (r"C:\work", r#"replyTo = "C:\\work""#),
            ("two\nlines\r", r#"replyTo = "two\nlines\r""#),
            // TOML lets a tab stand as it is.
            ("a\tb", "replyTo = \"a\tb\""),
            ("\u{0}\u{7f}", r#"replyTo = "\u0000\u007F""#),
            ("요청", r#"replyTo = "요청""#),
        ] {
            let prompt = request(Some(reply_to)).prompt("Version 4.7\n\nDetails follow.");
            assert_eq!(prompt.lines().nth(4), Some(line), "{prompt}");
            assert_eq!(prompt.lines().nth(5), Some("```"), "{prompt}");
            let read = SentPrompt::read(&prompt).unwrap();
            assert_eq!(read.sender, request(Some(reply_to)));
            assert_eq!(read.body, "Version 4.7\n\nDetails follow.");
            assert_eq!(json!(read)["replyTo"], reply_to);
        }
    }

    #[test]
    fn a_worktree_continuation_carries_its_instruction() {
        let prompt = SentByAgent::worktree_continuation().prompt("Write the plan.");
        assert_eq!(
            prompt,
            r#"```caffold
type = "worktree-continuation"
instruction = "Caffold moved this Task into its managed worktree. Continue the request below in this directory."
```

Write the plan."#
        );

        let read = SentPrompt::read(&prompt).unwrap();
        assert_eq!(json!(read)["type"], "worktree-continuation");
        assert_eq!(json!(read)["instruction"], WORKTREE_INSTRUCTION);
        assert_eq!(read.body, "Write the plan.");
    }

    #[test]
    fn other_toml_escapes_and_keys_a_later_version_adds_are_read() {
        let read = SentPrompt::read(
            r#"```caffold
type="task-prompt"
fromTaskId = "T\u00e92\U0001F600"
requestId = "R\b\t\f"
sentAt = "2026-12-10"
```

Hello"#,
        )
        .unwrap();
        assert_eq!(
            read.sender,
            SentByAgent::TaskPrompt {
                sender: Sender::Task("Té2😀".into()),
                request_id: "R\u{8}\t\u{c}".into(),
                reply_to: None,
            }
        );
        assert!(json!(read).get("sentAt").is_none());
    }

    #[test]
    fn a_block_out_of_place_or_without_a_message_after_it_stays_as_written() {
        let valid = block(&[TYPE, FROM, REQUEST_ID]);
        assert!(SentPrompt::read(&valid).is_some());
        for text in [
            "Report the version.".to_owned(),
            format!(" {valid}"),
            format!("Hi\n{valid}"),
            valid.replace("```caffold", "```toml"),
            valid.replace("```\n\nBody", "\nBody"),
            valid.replace("```\n\nBody", ""),
            valid.replace("\n\nBody", ""),
            valid.replace("Body", ""),
            valid.replace("Body", " \n"),
            valid.replace("```\n\nBody", "```\nBody"),
            valid.replace('\n', "\r\n"),
        ] {
            assert_eq!(SentPrompt::read(&text), None, "{text:?}");
        }
    }

    #[test]
    fn a_block_with_keys_caffold_cannot_read_stays_as_written() {
        for text in [
            block(&[TYPE, FROM, r#"fromTaskId = "T3""#, REQUEST_ID]),
            block(&[TYPE, r#"fromTaskId = 'T2'"#, REQUEST_ID]),
            block(&[TYPE, r#"fromTaskId = "T2" # sender"#, REQUEST_ID]),
            block(&[TYPE, r#"fromTaskId = "T"2""#, REQUEST_ID]),
            block(&[TYPE, r#"fromTaskId = "T2\""#, REQUEST_ID]),
            block(&[TYPE, r#"fromTaskId = "T2\x""#, REQUEST_ID]),
            block(&[TYPE, r#"fromTaskId = "T2\u12""#, REQUEST_ID]),
            block(&[TYPE, r#"fromTaskId = "T2\u+123""#, REQUEST_ID]),
            block(&[TYPE, r#"fromTaskId = "T2\uD800""#, REQUEST_ID]),
            block(&[TYPE, "fromTaskId = \"T\u{1}2\"", REQUEST_ID]),
            block(&[TYPE, r#"from TaskId = "T2""#, REQUEST_ID]),
            block(&[TYPE, r#" = "T2""#, REQUEST_ID]),
            block(&[TYPE, "fromTaskId", REQUEST_ID]),
            block(&[TYPE, "fromTaskId = 2", REQUEST_ID]),
            block(&[FROM, REQUEST_ID]),
            block(&[r#"type = "task-handoff""#, FROM, REQUEST_ID]),
            block(&[TYPE, FROM]),
            block(&[r#"type = "worktree-continuation""#]),
        ] {
            assert_eq!(SentPrompt::read(&text), None, "{text:?}");
        }
    }
}
