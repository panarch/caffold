//! Snapshot the native Goose ledger without loading (and potentially resuming)
//! the agent. Empty tagged sessions are omitted by ACP session/list.
use super::{
    GooseError, TurnOptions,
    binding::{Binding, Identity},
    protocol,
    settings::Selection,
    tools,
};
use crate::agent::{
    ActivityStatus, BackgroundWork, Conversation, ConversationItem, ItemKind, MessageContent,
    MessagePhase, ThreadStatus, TokenCount, ToolCall, Turn, TurnOrigin, TurnPage, TurnStatus,
    driver::NORMAL_SPEED,
};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::Value;
use std::{env, path::PathBuf};
use uuid::Uuid;

#[derive(Clone)]
pub(super) struct Records(PathBuf);

pub(super) struct Snapshot {
    pub(super) page: TurnPage,
    pub(super) cwd: String,
    pub(super) total_usage: TokenCount,
    pub(super) selection: Selection,
    pub(super) mode: Option<String>,
    pub(super) effort: Option<String>,
    created_at_ms: u64,
    updated_at_ms: u64,
}

pub(super) fn validate_session(task: &str) -> Result<(), GooseError> {
    if Uuid::parse_str(task).is_ok_and(|id| id.to_string() == task) {
        Ok(())
    } else {
        Err(GooseError::Binding("Invalid Task identifier".into()))
    }
}

pub(super) fn validate_native(id: &str) -> Result<(), GooseError> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err(GooseError::Binding(
            "Invalid native session identifier".into(),
        ));
    }
    Ok(())
}

impl From<rusqlite::Error> for GooseError {
    fn from(e: rusqlite::Error) -> Self {
        Self::Record(e.to_string())
    }
}

impl Records {
    pub(super) fn from_environment() -> Self {
        let absolute = |name: &str| {
            env::var_os(name)
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
        };
        let data = absolute("GOOSE_PATH_ROOT")
            .map(|p| p.join("data"))
            .or_else(|| absolute("XDG_DATA_HOME").map(|p| p.join("goose")))
            .or_else(|| absolute("HOME").map(|p| p.join(".local/share/goose")))
            .unwrap_or_default();
        // On macOS /tmp and /var are links. Resolve the trusted profile
        // root before applying SQLite NOFOLLOW to its native ledger.
        let data = if let Some(parent) = data.parent().filter(|p| p.is_absolute())
            && let Ok(root) = parent.canonicalize()
            && let Some(name) = data.file_name()
        {
            root.join(name)
        } else {
            data
        };
        Self(data.join("sessions/sessions.db"))
    }

    pub(super) fn read(
        &self,
        binding: &Binding,
        before: Option<&str>,
        limit: usize,
    ) -> Result<Snapshot, GooseError> {
        let mut db = self.open()?;
        let tx = db.transaction()?;
        let cwd = Self::check_owner(&tx, binding)?;
        Self::snapshot(
            &tx,
            &binding.task_id,
            &binding.native_id,
            cwd,
            before,
            limit,
        )
    }

    pub(super) fn open(&self) -> Result<Connection, GooseError> {
        if !self.0.is_absolute()
            || ["-wal", "-shm", "-journal"].iter().any(|suffix| {
                self.0
                    .with_file_name(format!("sessions.db{suffix}"))
                    .is_symlink()
            })
        {
            return Err(GooseError::Record("Unsafe Goose database path".into()));
        }
        Ok(Connection::open_with_flags(
            &self.0,
            OpenFlags::SQLITE_OPEN_READ_ONLY
                | OpenFlags::SQLITE_OPEN_NO_MUTEX
                | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?)
    }

    /// Verify the native record before trusting a reusable Goose ID. Return
    /// the stored directory because session/fork omits it from the reply.
    pub(super) fn check_owner(db: &Connection, binding: &Binding) -> Result<String, GooseError> {
        binding.validate(&binding.task_id)?;
        let query = match binding.identity {
            Identity::SessionTag => {
                "SELECT working_dir, EXISTS(
                SELECT 1 FROM session_tags WHERE session_id=?1 AND key='caffold' AND value=?2)
                FROM sessions WHERE id=?1"
            }
            Identity::McpFragment => {
                r#"SELECT working_dir, EXISTS(
                SELECT 1 FROM json_each(extension_data, '$."enabled_extensions.v0".extensions')
                WHERE json_extract(value,'$.name')='caffold'
                  AND json_extract(value,'$.type')='streamable_http'
                  AND json_extract(value,'$.uri') GLOB '*#' || ?2)
                FROM sessions WHERE id=?1"#
            }
        };
        let (cwd, owned) = db
            .query_row(query, [&binding.native_id, &binding.task_id], |row| {
                Ok((row.get(0)?, row.get::<_, bool>(1)?))
            })
            .optional()?
            .ok_or_else(|| GooseError::ConversationGone("Goose session no longer exists".into()))?;
        if !owned {
            return Err(GooseError::Binding(
                "Goose session belongs to a different Task".into(),
            ));
        }
        Ok(cwd)
    }

    pub(super) fn snapshot(
        tx: &Connection,
        scope: &str,
        native: &str,
        cwd: String,
        before: Option<&str>,
        limit: usize,
    ) -> Result<Snapshot, GooseError> {
        let (created_at_ms, updated_at_ms, provider, model, mode, effort, total_usage) = tx
            .query_row(
                "SELECT unixepoch(created_at)*1000, unixepoch(updated_at)*1000, provider_name,
                    json_extract(model_config_json,'$.model_name'), goose_mode,
                    json_extract(model_config_json,'$.request_params.thinking_effort'),
                    coalesce(accumulated_total_tokens,0), coalesce(accumulated_input_tokens,0),
                    coalesce(accumulated_output_tokens,0)
             FROM sessions WHERE id=?1",
                [native],
                |r| {
                    let count =
                        |index: usize| r.get::<_, i64>(index).map(|v| v.max(0).cast_unsigned());
                    let total_usage = TokenCount {
                        total_tokens: count(6)?,
                        input_tokens: count(7)?,
                        output_tokens: count(8)?,
                        cached_input_tokens: 0,
                        cache_write_input_tokens: 0,
                        reasoning_output_tokens: 0,
                    };
                    Ok((
                        count(0)?,
                        count(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        total_usage,
                    ))
                },
            )?;
        let selection = Selection::new(provider, model)?;
        let page = page(tx, scope, native, &cwd, before, limit.clamp(1, 100))?;
        Ok(Snapshot {
            page,
            cwd,
            total_usage,
            selection,
            mode,
            effort,
            created_at_ms,
            updated_at_ms,
        })
    }
}

enum Role {
    Prompt,
    Steer,
    Assistant,
}

struct Message {
    row: i64,
    role: Role,
    at: u64,
    parts: Vec<Value>,
}

impl Message {
    fn starts_turn(&self) -> bool {
        matches!(self.role, Role::Prompt)
            && self
                .parts
                .iter()
                .any(|p| matches!(p["type"].as_str(), Some("text" | "image")))
    }
}

fn page(
    db: &Connection,
    scope: &str,
    native: &str,
    cwd: &str,
    before: Option<&str>,
    limit: usize,
) -> Result<TurnPage, GooseError> {
    // message_id can be missing or repeated. The database row, scoped to
    // this particular binding, is the evidence for ordering and identity.
    let prefix = format!("goose:{scope}:{native}:");
    let end = match before {
        Some(cursor) => cursor
            .strip_prefix(&prefix)
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|n| *n > 0)
            .ok_or_else(|| GooseError::Record("Invalid Goose history cursor".into()))?,
        None => i64::MAX,
    };
    let mut statement = db.prepare(
        "SELECT id, role, created_timestamp,content_json,coalesce(json_extract(metadata_json,'$.steer'),0) FROM messages
        WHERE session_id=?1 AND id<?2 AND json_extract(metadata_json,'$.userVisible')=1
        AND role IN ('user','assistant') ORDER BY id DESC",
    )?;
    let mut rows = statement.query(rusqlite::params![native, end])?;
    let mut turns = Vec::new();
    let mut pending = Vec::new();
    let mut next_cursor = None;
    while let Some(row) = rows.next()? {
        if turns.len() == limit {
            next_cursor = turns.last().map(|t: &Turn| t.id.clone());
            break;
        }
        let message = Message {
            row: row.get(0)?,
            role: match row.get::<_, String>(1)?.as_str() {
                "user" if row.get(4)? => Role::Steer,
                "user" => Role::Prompt,
                _ => Role::Assistant,
            },
            at: row.get::<_, i64>(2)?.cast_unsigned().saturating_mul(1000),
            parts: serde_json::from_str(&row.get::<_, String>(3)?)
                .map_err(|_| GooseError::Record("Unreadable Goose message".into()))?,
        };
        let start = message.starts_turn();
        pending.push(message);
        if start {
            turns.push(project(&prefix, cwd, &mut pending));
        }
    }
    if !pending.is_empty() {
        turns.push(project(&prefix, cwd, &mut pending))
    }
    Ok(TurnPage {
        turns,
        next_cursor,
        backwards_cursor: None,
    })
}

fn project(prefix: &str, cwd: &str, pending: &mut Vec<Message>) -> Turn {
    let first = pending.last().expect("nonempty message group");
    let id = format!("{prefix}{}", first.row);
    let mut turn = Turn {
        id: id.clone(),
        origin: if first.starts_turn() {
            TurnOrigin::User
        } else {
            TurnOrigin::Unknown
        },
        status: TurnStatus::Interrupted,
        started_at_ms: Some(first.at),
        completed_at_ms: Some(pending[0].at),
        items: Vec::new(),
    };
    let mut tools = std::collections::HashMap::<String, usize>::new();
    for m in pending.drain(..).rev() {
        let mut user_content = Vec::new();
        for (index, p) in m.parts.into_iter().enumerate() {
            let mut status = ActivityStatus::Completed;
            let kind = match p["type"].as_str() {
                Some("text") => {
                    let Some(text) = p["text"].as_str() else {
                        continue;
                    };
                    if !matches!(m.role, Role::Assistant) {
                        user_content.push(MessageContent::Text { text: text.into() });
                        continue;
                    }
                    ItemKind::AssistantMessage {
                        text: text.into(),
                        phase: Some(MessagePhase::Progress),
                        suggested_prompts: vec![],
                    }
                }
                Some("thinking") if matches!(m.role, Role::Assistant) => {
                    let Some(thought) = p["thinking"].as_str().filter(|s| !s.is_empty()) else {
                        continue;
                    };
                    ItemKind::Reasoning {
                        summary: vec![],
                        content: vec![thought.into()],
                    }
                }
                Some("image") if !matches!(m.role, Role::Assistant) => {
                    if let (Some(mime), Some(data)) = (p["mimeType"].as_str(), p["data"].as_str())
                        && matches!(
                            mime,
                            "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/avif"
                        )
                    {
                        user_content.push(MessageContent::Image {
                            url: format!("data:{mime};base64,{data}"),
                        });
                    }
                    continue;
                }
                Some("toolRequest") => {
                    let call = &p["toolCall"]["value"];
                    let (Some(key), Some(name)) = (p["id"].as_str(), call["name"].as_str()) else {
                        continue;
                    };
                    tools.insert(key.into(), turn.items.len());
                    status = ActivityStatus::InProgress;
                    if name == "shell" && p["_meta"]["goose_extension"] == "developer" {
                        ItemKind::CommandExecution(protocol::command(&call["arguments"]))
                    } else {
                        ItemKind::ToolCall(ToolCall {
                            name: name.into(),
                            server: p["_meta"]["goose_extension"]
                                .as_str()
                                .or_else(|| name.split_once("__").map(|(server, _)| server))
                                .map(str::to_owned),
                            input: call.get("arguments").cloned(),
                            result: vec![],
                            duration_ms: None,
                            image_path: None,
                        })
                    }
                }
                Some("toolResponse") => {
                    if let Some(i) = p["id"].as_str().and_then(|k| tools.remove(k)) {
                        let result = &p["toolResult"];
                        let item = &mut turn.items[i];
                        item.status = if result["status"] == "success"
                            && result["value"]["isError"] != true
                        {
                            ActivityStatus::Completed
                        } else {
                            ActivityStatus::Failed
                        };
                        let blocks = result["value"]["content"].as_array().into_iter().flatten();
                        match &mut item.kind {
                            ItemKind::ToolCall(call) => {
                                call.result = blocks.filter_map(tools::result_part).collect();
                                if item.status == ActivityStatus::Completed {
                                    tools::completed(
                                        &mut item.kind,
                                        &result["value"]["structuredContent"],
                                        &Value::Null,
                                        cwd,
                                    );
                                }
                            }
                            ItemKind::CommandExecution(command) => {
                                command.output = Some(
                                    blocks
                                        .filter_map(|b| b["text"].as_str())
                                        .collect::<Vec<_>>()
                                        .join("\n"),
                                );
                                command.exit_code =
                                    result["value"]["structuredContent"]["exit_code"].as_i64();
                            }
                            _ => unreachable!("only tools have native call IDs"),
                        }
                    }
                    continue;
                }
                _ => continue,
            };
            turn.items.push(ConversationItem {
                id: match p["id"].as_str() {
                    Some(key)
                        if matches!(
                            kind,
                            ItemKind::ToolCall(_) | ItemKind::CommandExecution(_)
                        ) =>
                    {
                        format!("{id}:tool:{key}")
                    }
                    _ => format!("{id}:{}:{index}", m.row),
                },
                observed_at_ms: Some(m.at),
                status,
                kind,
            });
        }
        if !user_content.is_empty() {
            let text = user_content
                .iter()
                .filter_map(|c| {
                    if let MessageContent::Text { text } = c {
                        Some(text.as_str())
                    } else {
                        None
                    }
                })
                .collect::<Vec<_>>()
                .join("\n");
            turn.items.push(ConversationItem {
                id: format!("{id}:{}:prompt", m.row),
                observed_at_ms: Some(m.at),
                status: ActivityStatus::Completed,
                kind: ItemKind::UserMessage {
                    text,
                    content: user_content,
                },
            });
        }
    }
    if let Some(ConversationItem {
        kind: ItemKind::AssistantMessage { phase, .. },
        ..
    }) = turn.items.last_mut()
    {
        *phase = Some(MessagePhase::Final);
        turn.status = TurnStatus::Completed;
    }
    turn
}

impl Snapshot {
    pub(super) fn settings(&self) -> TurnOptions {
        TurnOptions {
            model: Some(self.selection.key()),
            effort: self.effort.clone(),
            speed: NORMAL_SPEED.into(),
            permission_mode: self.mode.clone(),
        }
    }

    pub(super) fn conversation(&self, task: &str, cwd: &str, status: ThreadStatus) -> Conversation {
        let preview = self
            .page
            .turns
            .first()
            .and_then(|t| t.items.first())
            .and_then(|item| match &item.kind {
                ItemKind::UserMessage { text, .. } => Some(text.clone()),
                _ => None,
            })
            .unwrap_or_default();
        Conversation {
            id: task.into(),
            title: None,
            preview,
            status,
            background_work: BackgroundWork::None,
            cwd: cwd.into(),
            transcript_path: None,
            created_at_ms: self.created_at_ms,
            updated_at_ms: self.updated_at_ms,
            recency_at_ms: None,
            turns: self.page.turns.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;
    use serde_json::json;

    #[test]
    fn history_uses_visible_thinking_and_matches_developer_results_by_call_id() {
        let db = ledger();
        for (role, visible, parts) in [
            (
                "user",
                true,
                json!([{"type":"image","mimeType":"image/avif","data":"AQ=="}]),
            ),
            (
                "assistant",
                false,
                json!([{"type":"thinking","thinking":"hidden"}]),
            ),
            (
                "assistant",
                true,
                json!([
                    {"type":"thinking","thinking":"visible","signature":"signature"},
                    {"type":"thinking","thinking":""},
                    {"type":"toolRequest","id":"1","_meta":{"goose_extension":"developer"},
                     "toolCall":{"value":{"name":"read_image","arguments":{"source":"s.png"}}}},
                    {"type":"toolRequest","id":"2","_meta":{"goose_extension":"developer"},
                     "toolCall":{"value":{"name":"write","arguments":{"path":"example"}}}},
                    {"type":"toolRequest","id":"3","_meta":{"goose_extension":"developer"},
                     "toolCall":{"value":{"name":"edit","arguments":{"path":"failed"}}}}
                ]),
            ),
            (
                "user",
                true,
                json!([
                    {"type":"toolResponse","id":"2","toolResult":{"status":"success","value":{}}},
                    {"type":"toolResponse","id":"3","toolResult":{"status":"success","value":{"isError":true}}},
                    {"type":"toolResponse","id":"1","toolResult":{"status":"success","value":{
                        "content":[{"type":"image","mimeType":"image/png","data":"AAAA"}]
                    }}}
                ]),
            ),
        ] {
            db.execute(
                "INSERT INTO messages VALUES(NULL,'day_1',?1,1,?2,?3)",
                params![
                    role,
                    parts.to_string(),
                    json!({"userVisible":visible}).to_string()
                ],
            )
            .unwrap();
        }

        let page = page(&db, "binding", "day_1", "/session", None, 1).unwrap();
        let items = &page.turns[0].items;
        assert_eq!(items.len(), 5);
        assert!(matches!(&items[0].kind, ItemKind::UserMessage {content, ..}
            if matches!(&content[..], [MessageContent::Image {url}] if url=="data:image/avif;base64,AQ==")));
        assert!(
            matches!(&items[1].kind, ItemKind::Reasoning {content, ..} if content==&["visible"])
        );
        assert!(matches!(&items[2].kind, ItemKind::ToolCall(c)
            if c.image_path.as_deref()==Some("/session/s.png")
            && matches!(&c.result[..], [crate::agent::ToolResultPart::Binary { .. }])));
        assert!(matches!(&items[3].kind, ItemKind::FileChange {paths} if paths==&["example"]));
        assert!(matches!(&items[4].kind, ItemKind::ToolCall(_)));
        assert_eq!(items[4].status, ActivityStatus::Failed);
    }

    #[test]
    fn a_visible_shell_result_survives_even_when_the_prompt_is_missing() {
        let db = ledger();
        let request = json!([{"type":"toolRequest","id":"a","_meta":{"goose_extension":"developer"},
            "toolCall":{"value":{"name":"shell","arguments":{"command":"exit 7"}}}}]);
        let response = json!([{"type":"toolResponse","id":"a","toolResult":{"status":"success",
            "value":{"isError":true,"content":[{"type":"text","text":"error"}],
            "structuredContent":{"exit_code":7}}}}]);
        for (role, parts) in [("assistant", request), ("user", response)] {
            db.execute(
                "INSERT INTO messages VALUES(NULL,'day_1',?1,1,?2,?3)",
                params![
                    role,
                    parts.to_string(),
                    json!({"userVisible":true}).to_string()
                ],
            )
            .unwrap();
        }

        let page = page(&db, "binding", "day_1", "/work", None, 1).unwrap();
        let turn = &page.turns[0];
        assert_eq!(turn.origin, TurnOrigin::Unknown);
        assert_eq!(turn.items.len(), 1);
        assert_eq!(turn.items[0].status, ActivityStatus::Failed);
        assert!(matches!(&turn.items[0].kind, ItemKind::CommandExecution(c)
            if c.command.as_deref()==Some("exit 7") && c.output.as_deref()==Some("error")
            && c.exit_code==Some(7)));
    }

    #[test]
    fn ledger_scopes_cursors_and_keeps_steers_and_tools_with_their_original_turn() {
        let db = ledger();
        let scope = Uuid::new_v4().to_string();
        let insert = |role, part: Value, visible, steer| {
            db.execute(
                "INSERT INTO messages VALUES(NULL,'day_1',?1,1,?2,?3)",
                params![
                    role,
                    json!([part]).to_string(),
                    json!({"userVisible":visible, "steer":steer}).to_string()
                ],
            )
            .unwrap();
        };
        let prompt = json!({"type":"text", "text":"same"});
        for _ in 0..101 {
            insert("user", prompt.clone(), true, false);
            insert(
                "assistant",
                json!({"type":"text", "text":"done"}),
                true,
                false,
            );
        }
        insert("user", prompt.clone(), true, false);
        insert(
            "user",
            json!({"type":"text", "text":"hidden"}),
            false,
            false,
        );
        insert(
            "assistant",
            json!({"type":"toolRequest", "id":"1",
            "toolCall":{"value":{"name":"caffold__tool","arguments":{}}}}),
            true,
            false,
        );
        insert("user", prompt, true, true);
        insert(
            "user",
            json!({"type":"toolResponse","id":"1",
            "toolResult":{"status":"success","value":{"content":[{"text":"result"}]}}}),
            true,
            false,
        );
        insert(
            "assistant",
            json!({"type":"text","text":"end"}),
            true,
            false,
        );

        let head = page(&db, &scope, "day_1", "/work", None, 1).unwrap();
        let turn = &head.turns[0];
        assert_eq!(turn.items.len(), 4);
        assert_eq!(turn.status, TurnStatus::Completed);
        assert!(matches!(&turn.items[1].kind, ItemKind::ToolCall(call)
            if call.name == "caffold__tool" && call.result.len()==1));
        assert_eq!(turn.items[1].status, ActivityStatus::Completed);
        assert_ne!(turn.items[0].id, turn.items[2].id);
        let next = page(
            &db,
            &scope,
            "day_1",
            "/work",
            head.next_cursor.as_deref(),
            100,
        )
        .unwrap();
        assert_eq!(next.turns.len(), 100);
        assert_ne!(turn.id, next.turns[0].id);
        let tail = page(
            &db,
            &scope,
            "day_1",
            "/work",
            next.next_cursor.as_deref(),
            100,
        )
        .unwrap();
        assert_eq!(tail.turns.len(), 1);
        assert!(tail.next_cursor.is_none());
        let scope = Uuid::new_v4().to_string();
        assert!(
            page(
                &db,
                &scope,
                "day_1",
                "/work",
                head.next_cursor.as_deref(),
                1
            )
            .is_err()
        );
    }

    fn ledger() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE messages(
             id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, created_timestamp INTEGER,
             content_json TEXT, metadata_json TEXT)",
        )
        .unwrap();
        db
    }
}
