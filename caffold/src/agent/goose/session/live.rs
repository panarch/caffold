//! The native ledger supplies the frozen history prefix. A live turn owns
//! subsequent ACP updates, including the remainder of a recovered turn.
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;
use uuid::Uuid;

use super::super::{GooseError, protocol, record::Snapshot, tools};
use crate::agent::{
    ActivityStatus, ConversationItem, ItemKind, MessageContent, MessagePhase, SessionEventKind,
    TokenCount, TokenUsage, ToolCall, ToolResultPart, Turn, TurnOrigin, TurnPage, TurnState,
    TurnStatus,
};

pub(super) struct Live {
    epoch: String,
    cwd: String,
    // Newest first. Only the initial native page and this process's live turns
    // are retained; older native pages are read using their original cursor.
    turns: Vec<Turn>,
    native_next: Option<String>,
    active: Option<String>,
    // Whether the active turn continues a prompt the native record began
    // before this view opened.
    continuing: bool,
    chunk: Option<(String, usize)>,
    pending_start: bool,
    live_turns: usize,
    total_usage: Option<TokenCount>,
}

impl Live {
    pub(super) fn new(baseline: TurnPage, cwd: String) -> Self {
        Self {
            epoch: Uuid::new_v4().to_string(),
            cwd,
            turns: baseline.turns,
            native_next: baseline.next_cursor,
            active: None,
            continuing: false,
            chunk: None,
            pending_start: false,
            live_turns: 0,
            total_usage: None,
        }
    }

    /// Reattach to the persisted part of this very turn, including any
    /// pending tool. A runner can have accepted input before Goose stores it.
    pub(super) fn continuing(baseline: Snapshot, previous: Option<&String>) -> Self {
        let mut live = Self::new(baseline.page, baseline.cwd);
        let id = if let Some(turn) = live.turns.first_mut().filter(|t| Some(&t.id) != previous) {
            turn.status = TurnStatus::InProgress;
            turn.completed_at_ms = None;
            turn.id.clone()
        } else {
            let id = format!("acp:{}:{}", live.epoch, Uuid::new_v4());
            live.turns.insert(
                0,
                Turn {
                    id: id.clone(),
                    origin: TurnOrigin::User,
                    status: TurnStatus::InProgress,
                    started_at_ms: Some(now_ms()),
                    completed_at_ms: None,
                    items: Vec::new(),
                },
            );
            id
        };
        live.active = Some(id);
        live.continuing = true;
        live.live_turns = 1;
        live.pending_start = true;
        live.total_usage = Some(baseline.total_usage);
        live
    }

    pub(super) fn set_baseline_usage(&mut self, usage: TokenCount) {
        self.total_usage = Some(usage);
    }

    pub(super) fn continues(&self) -> bool {
        self.continuing
    }

    pub(super) fn needs_rebuild(&self) -> bool {
        self.active.is_none()
            && (self.live_turns >= 8
                || self
                    .turns
                    .iter()
                    .map(|turn| turn.items.len())
                    .sum::<usize>()
                    >= 300)
    }

    pub(super) fn begin(&mut self, text: &str, content: Vec<MessageContent>) -> Turn {
        let id = format!("acp:{}:{}", self.epoch, Uuid::new_v4());
        let at = now_ms();
        let turn = Turn {
            id: id.clone(),
            origin: TurnOrigin::User,
            status: TurnStatus::InProgress,
            started_at_ms: Some(at),
            completed_at_ms: None,
            items: vec![ConversationItem {
                id: format!("{id}:prompt"),
                observed_at_ms: Some(at),
                status: ActivityStatus::Completed,
                kind: ItemKind::UserMessage {
                    text: text.into(),
                    content,
                },
            }],
        };
        self.active = Some(id);
        self.continuing = false;
        self.live_turns += 1;
        self.pending_start = true;
        self.chunk = None;
        self.turns.insert(0, turn.clone());
        turn
    }

    pub(super) fn reject(&mut self, id: &str) {
        if self.active.as_deref() == Some(id) {
            self.turns.retain(|turn| turn.id != id);
            self.active = None;
            self.live_turns = self.live_turns.saturating_sub(1);
            self.chunk = None;
            self.pending_start = false;
        }
    }

    pub(super) fn active_turn(&self) -> Option<&str> {
        self.active.as_deref()
    }

    pub(super) fn steer(
        &mut self,
        rpc: &str,
        text: &str,
        content: Vec<MessageContent>,
    ) -> Result<ConversationItem, GooseError> {
        let id = self.active.as_ref().ok_or(GooseError::InputGone)?;
        let item = ConversationItem {
            id: format!("{id}:prompt:{rpc}"),
            observed_at_ms: Some(now_ms()),
            status: ActivityStatus::Completed,
            kind: ItemKind::UserMessage {
                text: text.into(),
                content,
            },
        };
        self.turns[0].items.push(item.clone());

        self.chunk = None;
        Ok(item)
    }

    pub(super) fn start_events(&mut self) -> Vec<SessionEventKind> {
        if !std::mem::take(&mut self.pending_start) {
            return vec![];
        }
        let turn = &self.turns[0];
        let mut events = vec![SessionEventKind::TurnStarted {
            turn: TurnState::from(turn),
        }];
        events.extend(
            turn.items
                .first()
                .map(|prompt| SessionEventKind::ItemChanged {
                    turn_id: turn.id.clone(),
                    item: prompt.clone(),
                    at_ms: turn.started_at_ms.unwrap_or(0),
                }),
        );
        events
    }

    pub(super) fn read_page(
        &self,
        before: Option<&str>,
        limit: usize,
    ) -> Result<Option<TurnPage>, GooseError> {
        let prefix = format!("acp:{}:page:", self.epoch);
        let start = match before {
            None => 0,
            Some(cursor) if cursor.starts_with(&prefix) => self
                .turns
                .iter()
                .position(|turn| cursor.strip_prefix(&prefix) == Some(turn.id.as_str()))
                .map(|index| index + 1)
                .ok_or_else(|| invalid("unknown display history cursor"))?,
            Some(cursor) if cursor.starts_with("acp:") => {
                return Err(invalid(
                    "this history page belongs to a discarded display conversation",
                ));
            }
            Some(_) => return Ok(None),
        };

        let end = (start + limit.clamp(1, 100)).min(self.turns.len());
        Ok(Some(TurnPage {
            turns: self.turns[start..end].to_vec(),
            next_cursor: if end < self.turns.len() {
                Some(format!("{prefix}{}", self.turns[end - 1].id))
            } else {
                self.native_next.clone()
            },
            backwards_cursor: None,
        }))
    }

    pub(super) fn active_ids(&self, tool: &str) -> Option<(String, String)> {
        let turn = self.active.as_ref()?;
        Some((turn.clone(), format!("{turn}:tool:{tool}")))
    }

    /// Goose 1.64 reports compaction on its own status channel. A manual
    /// /compact can send the history replacement notice without progress.
    pub(super) fn compaction(&mut self, update: &Value) -> Option<SessionEventKind> {
        let id = self.active.as_ref()?;
        if update["sessionUpdate"] != "status_message" {
            return None;
        }
        let report = &update["status"];
        let status = match (report["type"].as_str()?, report["message"].as_str()?) {
            ("progress", "Compacting the conversation...") => ActivityStatus::InProgress,
            ("notice", "Context compacted — earlier messages archived") => {
                ActivityStatus::Completed
            }
            _ => return None,
        };
        let turn = self.turns.first_mut()?;
        let at = now_ms();
        let index = turn.items.len();
        let item = if let Some(item) = turn.items.iter_mut().find(|item| {
            item.kind == ItemKind::ContextCompaction && item.status == ActivityStatus::InProgress
        }) {
            item.status = status;
            item.clone()
        } else {
            let item = ConversationItem {
                id: format!("{id}:item:{index}"),
                observed_at_ms: Some(at),
                status,
                kind: ItemKind::ContextCompaction,
            };
            turn.items.push(item.clone());
            item
        };
        self.chunk = None;
        Some(SessionEventKind::ItemChanged {
            turn_id: id.clone(),
            item,
            at_ms: at,
        })
    }

    pub(super) fn update(&mut self, update: &Value) -> Result<Vec<SessionEventKind>, GooseError> {
        let kind = protocol::required_string(update, "sessionUpdate")?;
        let Some(id) = self.active.clone() else {
            return Ok(vec![]);
        };
        let turn = self
            .turns
            .iter_mut()
            .find(|turn| turn.id == id)
            .expect("active display turn");
        let at = now_ms();

        let index = match kind {
            "agent_message_chunk" | "agent_thought_chunk" => {
                let content = &update["content"];
                if content["type"].as_str() != Some("text") {
                    return Ok(vec![]);
                }
                let Some(text) = content["text"].as_str().filter(|s| !s.is_empty()) else {
                    return Ok(vec![]);
                };
                let key = format!(
                    "{}:{}",
                    kind,
                    update["messageId"].as_str().unwrap_or_default()
                );

                let index = match &self.chunk {
                    Some((previous, index)) if *previous == key => *index,
                    _ => {
                        let index = turn.items.len();
                        turn.items.push(ConversationItem {
                            id: format!("{id}:item:{index}"),
                            observed_at_ms: Some(at),
                            status: ActivityStatus::InProgress,
                            kind: if kind == "agent_thought_chunk" {
                                ItemKind::Reasoning {
                                    summary: vec![],
                                    content: vec![String::new()],
                                }
                            } else {
                                ItemKind::AssistantMessage {
                                    text: String::new(),
                                    phase: Some(MessagePhase::Progress),
                                    suggested_prompts: vec![],
                                }
                            },
                        });
                        self.chunk = Some((key, index));
                        index
                    }
                };

                match &mut turn.items[index].kind {
                    ItemKind::AssistantMessage { text: value, .. } => value.push_str(text),
                    ItemKind::Reasoning { content, .. } => content[0].push_str(text),
                    _ => unreachable!("chunk owns its item"),
                }
                index
            }
            "tool_call" | "tool_call_update" => {
                self.chunk = None;
                let tool = protocol::required_string(update, "toolCallId")?;
                let item_id = format!("{id}:tool:{tool}");
                let index = match turn.items.iter().position(|item| item.id == item_id) {
                    Some(index) => index,
                    None => {
                        turn.items.push(ConversationItem {
                            id: item_id,
                            observed_at_ms: Some(at),
                            status: ActivityStatus::InProgress,
                            kind: tool_kind(update),
                        });
                        turn.items.len() - 1
                    }
                };
                apply_tool_update(&mut turn.items[index], update, &self.cwd);
                index
            }
            _ => return Ok(vec![]),
        };
        Ok(vec![SessionEventKind::ItemChanged {
            turn_id: id,
            item: turn.items[index].clone(),
            at_ms: at,
        }])
    }

    pub(super) fn finish(&mut self, result: &Result<Value, GooseError>) -> Vec<SessionEventKind> {
        let Some((ended, mut events)) = self.end_active(result) else {
            return vec![];
        };
        events.extend(self.report_usage(&ended.id, result));
        events.push(SessionEventKind::TurnEnded { turn: ended });
        events
    }

    fn report_usage(
        &mut self,
        id: &str,
        result: &Result<Value, GooseError>,
    ) -> Vec<SessionEventKind> {
        let mut events = Vec::new();
        if let Ok(result) = result
            && let Some(usage) = turn_usage(&result["usage"])
            && let Some(total) = &mut self.total_usage
        {
            total.total_tokens += usage.total_tokens;
            total.input_tokens += usage.input_tokens;
            total.cached_input_tokens += usage.cached_input_tokens;
            total.cache_write_input_tokens += usage.cache_write_input_tokens;
            total.output_tokens += usage.output_tokens;
            total.reasoning_output_tokens += usage.reasoning_output_tokens;
            events.push(SessionEventKind::UsageReported {
                turn_id: id.into(),
                usage: TokenUsage {
                    total: total.clone(),
                    last: usage,
                    model_context_window: None,
                },
            });
        }
        events
    }

    /// The native usage total already includes the part before reattachment.
    pub(super) fn finish_continued(
        &mut self,
        result: &Result<Value, GooseError>,
        native: Option<&Snapshot>,
    ) -> Vec<SessionEventKind> {
        let Some((ended, mut events)) = self.end_active(result) else {
            return vec![];
        };

        self.total_usage = native.map(|native| native.total_usage.clone());
        if let Ok(result) = result
            && let Some(usage) = turn_usage(&result["usage"])
            && let Some(total) = &self.total_usage
        {
            events.push(SessionEventKind::UsageReported {
                turn_id: ended.id.clone(),
                usage: TokenUsage {
                    total: total.clone(),
                    last: usage,
                    model_context_window: None,
                },
            });
        }

        events.push(SessionEventKind::TurnEnded { turn: ended });
        events
    }

    /// Ends the active turn and reports its final items, leaving its usage and
    /// end to the caller.
    fn end_active(
        &mut self,
        result: &Result<Value, GooseError>,
    ) -> Option<(TurnState, Vec<SessionEventKind>)> {
        let id = self.active.take()?;
        self.continuing = false;
        let turn = self
            .turns
            .iter_mut()
            .find(|turn| turn.id == id)
            .expect("active display turn");

        let at = now_ms();
        turn.status = match result {
            Ok(value) if value["stopReason"].as_str() == Some("cancelled") => {
                TurnStatus::Interrupted
            }
            Ok(_) => TurnStatus::Completed,
            Err(_) => TurnStatus::Failed,
        };
        turn.completed_at_ms = Some(at);
        if let Err(error) = result {
            turn.items.push(ConversationItem {
                id: format!("{id}:failure"),
                observed_at_ms: Some(at),
                status: ActivityStatus::Failed,
                kind: ItemKind::Failure {
                    text: error.to_string(),
                },
            });
        }

        let last_answer = turn
            .items
            .iter()
            .rposition(|item| matches!(item.kind, ItemKind::AssistantMessage { .. }));
        for (index, item) in turn.items.iter_mut().enumerate() {
            if item.status == ActivityStatus::InProgress {
                item.status = if turn.status == TurnStatus::Completed {
                    ActivityStatus::Completed
                } else {
                    ActivityStatus::Failed
                };
            }
            if Some(index) == last_answer
                && turn.status == TurnStatus::Completed
                && let ItemKind::AssistantMessage { phase, .. } = &mut item.kind
            {
                *phase = Some(MessagePhase::Final);
            }
        }

        let events = turn
            .items
            .iter()
            .map(|item| SessionEventKind::ItemChanged {
                turn_id: id.clone(),
                item: item.clone(),
                at_ms: at,
            })
            .collect::<Vec<_>>();
        let ended = TurnState::from(&*turn);
        self.chunk = None;
        Some((ended, events))
    }
}

fn tool_kind(update: &Value) -> ItemKind {
    let native = &update["_meta"]["goose"]["toolCall"];
    let name = native["toolName"]
        .as_str()
        .or_else(|| update["title"].as_str())
        .unwrap_or("Tool");
    if native["extensionName"] == "developer" && name == "shell" {
        return ItemKind::CommandExecution(protocol::command(&update["rawInput"]));
    }
    ItemKind::ToolCall(ToolCall {
        name: name.into(),
        server: native["extensionName"].as_str().map(str::to_owned),
        input: update.get("rawInput").cloned(),
        result: vec![],
        duration_ms: None,
        image_path: None,
    })
}

// A completion can carry only the ID and result. The request already lives
// in the turn, even when it came from the ledger before the runner reattached.
fn apply_tool_update(item: &mut ConversationItem, update: &Value, cwd: &str) {
    match update["status"].as_str() {
        Some("completed") => item.status = ActivityStatus::Completed,
        Some("failed") => item.status = ActivityStatus::Failed,
        _ => {}
    }
    let output = &update["rawOutput"];
    let mut result = update["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| tools::result_part(&v["content"]))
        .collect::<Vec<_>>();
    if result.is_empty()
        && let Some(text) = output.as_str()
    {
        result.push(ToolResultPart::Text(text.into()));
    }

    match &mut item.kind {
        ItemKind::CommandExecution(command) => {
            if let Some(chunks) = update
                .pointer("/_meta/toolNotification/params/chunks")
                .and_then(Value::as_array)
            {
                for chunk in chunks {
                    if let Some(text) = chunk["output"].as_str() {
                        command
                            .output
                            .get_or_insert_with(String::new)
                            .push_str(text);
                    }
                }
            }
            if let Some(text) = tool_text(&result) {
                command.output = Some(text);
            }
            if let Some(code) = output["exit_code"].as_i64() {
                command.exit_code = Some(code);
            }
        }
        ItemKind::ToolCall(call) => {
            if !result.is_empty() {
                call.result = result;
            }
            if item.status == ActivityStatus::Completed {
                tools::completed(&mut item.kind, output, &update["locations"], cwd);
            }
        }
        _ => {}
    }
}

fn tool_text(parts: &[ToolResultPart]) -> Option<String> {
    let mut lines = parts
        .iter()
        .filter_map(|part| match part {
            ToolResultPart::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .peekable();
    lines.peek()?;
    Some(lines.collect::<Vec<_>>().join("\n"))
}

fn turn_usage(value: &Value) -> Option<TokenCount> {
    Some(TokenCount {
        total_tokens: value["totalTokens"].as_u64()?,
        input_tokens: value["inputTokens"].as_u64()?,
        output_tokens: value["outputTokens"].as_u64()?,
        cached_input_tokens: value["cachedReadTokens"].as_u64().unwrap_or(0),
        cache_write_input_tokens: value["cachedWriteTokens"].as_u64().unwrap_or(0),
        reasoning_output_tokens: value["thoughtTokens"].as_u64().unwrap_or(0),
    })
}

pub(super) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn invalid(message: &str) -> GooseError {
    GooseError::Protocol(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn empty() -> Live {
        Live::new(
            TurnPage {
                turns: vec![],
                next_cursor: None,
                backwards_cursor: None,
            },
            "/work".into(),
        )
    }

    #[test]
    fn only_explicit_compaction_status_for_an_active_turn_changes_the_display() {
        let mut live = empty();
        let progress = json!({"sessionUpdate":"status_message",
            "status":{"type":"progress","message":"Compacting the conversation..."}});
        let notice = json!({"sessionUpdate":"status_message",
            "status":{"type":"notice","message":"Context compacted — earlier messages archived"}});
        assert!(live.compaction(&notice).is_none());

        live.begin("first", vec![]);
        let chunk = json!({"sessionUpdate":"agent_message_chunk",
            "content":{"type":"text","text":"Compaction complete"}});
        live.update(&chunk).unwrap();
        assert!(live.compaction(&chunk).is_none());
        assert!(
            live.compaction(&json!({"sessionUpdate":"status_message",
            "status":{"type":"notice","message":"Compaction complete"}}))
                .is_none()
        );
        live.compaction(&progress).unwrap();
        let item = &live.turns[0].items[2];
        assert_eq!(item.status, ActivityStatus::InProgress);
        let id = item.id.clone();
        live.compaction(&notice).unwrap();
        live.update(&chunk).unwrap();
        let items = &live.turns[0].items;
        assert_eq!(items.len(), 4);
        assert_eq!(items[2].id, id);
        assert_eq!(items[2].kind, ItemKind::ContextCompaction);
        assert_eq!(items[2].status, ActivityStatus::Completed);
        live.finish(&Ok(json!({"stopReason":"end_turn"})));

        live.begin("/compact", vec![]);
        live.compaction(&notice).unwrap();
        assert_eq!(live.turns[0].items[1].status, ActivityStatus::Completed);
    }

    #[test]
    fn only_confirmed_developer_writes_become_file_changes_under_the_original_id() {
        for (server, name, status, path, changes) in [
            ("developer", "edit", "completed", "dest", true),
            ("developer", "edit", "completed", "", false),
            ("developer", "edit", "failed", "dest", false),
            ("developer", "read", "completed", "dest", false),
            ("other", "edit", "completed", "dest", false),
        ] {
            let mut live = empty();
            live.begin("edit", vec![]);
            live.update(&json!({"sessionUpdate":"tool_call","toolCallId":"call",
                "rawInput":{"path":if path.is_empty() { "" } else { "input" }},
                "_meta":{"goose":{"toolCall":{"extensionName":server,"toolName":name}}}}))
                .unwrap();
            let id = live.turns[0].items[1].id.clone();
            live.update(
                &json!({"sessionUpdate":"tool_call_update","toolCallId":"call",
                "status":status,"locations":[{"path":path}],
                "content":[{"type":"content","content":{"type":"text","text":"detail"}}]}),
            )
            .unwrap();
            let item = &live.turns[0].items[1];
            assert_eq!(item.id, id);
            if changes {
                assert!(matches!(&item.kind, ItemKind::FileChange {paths} if paths==&["dest"]));
            } else {
                assert!(
                    matches!(&item.kind, ItemKind::ToolCall(c) if c.result == [ToolResultPart::Text("detail".into())])
                );
            }
        }
    }

    #[test]
    fn a_result_after_reattachment_uses_the_request_already_in_the_turn() {
        let mut live = empty();
        let turn = live.begin("write", vec![]);
        let id = format!("{}:tool:original", turn.id);
        live.turns[0].items.push(ConversationItem {
            id: id.clone(),
            observed_at_ms: Some(123),
            status: ActivityStatus::InProgress,
            kind: ItemKind::ToolCall(ToolCall {
                name: "write".into(),
                server: Some("developer".into()),
                input: Some(json!({"path":"example.md"})),
                result: vec![],
                duration_ms: None,
                image_path: None,
            }),
        });
        live.update(
            &json!({"sessionUpdate":"tool_call_update","toolCallId":"original",
            "status":"completed"}),
        )
        .unwrap();
        let items = &live.turns[0].items;
        assert_eq!(items.len(), 2);
        assert_eq!(items[1].id, id);
        assert_eq!(items[1].observed_at_ms, Some(123));
        assert!(
            matches!(&items[1].kind, ItemKind::FileChange { paths } if paths == &["example.md"])
        );
    }

    #[test]
    fn image_results_keep_the_reported_source_and_media_type_without_the_bytes() {
        let mut live = empty();
        live.begin("image", vec![]);
        live.update(&json!({"sessionUpdate":"tool_call","toolCallId":"picture",
            "rawInput":{"source":"request.png"},
            "_meta":{"goose":{"toolCall":{"extensionName":"developer","toolName":"read_image"}}}}))
            .unwrap();
        live.update(&json!({"sessionUpdate":"tool_call_update","toolCallId":"picture","status":"completed",
            "rawOutput":{"source":"actual.png"},
            "content":[{"type":"content","content":{"type":"image","mimeType":"image/png","data":"AAAA"}}]})).unwrap();
        assert!(matches!(&live.turns[0].items[1].kind, ItemKind::ToolCall(c)
            if c.image_path.as_deref()==Some("/work/actual.png")
            && c.result == [ToolResultPart::Binary {media_type:Some("image/png".into())}]));
    }

    #[test]
    fn shell_progress_keeps_the_tool_identity_and_final_output_is_not_doubled() {
        let mut live = empty();
        live.begin("test", vec![]);
        for update in [
            json!({"sessionUpdate":"tool_call","toolCallId":"id","rawInput":{"command":"printf ok"},
                "_meta":{"goose":{"toolCall":{"extensionName":"developer","toolName":"shell"}}}}),
            json!({"sessionUpdate":"tool_call_update","toolCallId":"id","status":"in_progress",
                "_meta":{"toolNotification":{"type":"live_output","params":{"chunks":[{"output":"ok"}]}}}}),
            json!({"sessionUpdate":"tool_call_update","toolCallId":"id","status":"completed",
                "content":[{"type":"content","content":{"type":"text","text":"ok"}}],"rawOutput":{"exit_code":0}}),
        ] {
            live.update(&update).unwrap();
        }
        assert!(
            matches!(&live.turns[0].items[1].kind, ItemKind::CommandExecution(c)
            if c.command.as_deref()==Some("printf ok") && c.output.as_deref()==Some("ok") && c.exit_code==Some(0))
        );
    }

    #[test]
    fn chunks_tools_and_terminal_status_keep_their_own_identities() {
        let mut live = empty();
        let first = live.begin("same", vec![]);
        assert_eq!(live.start_events().len(), 2);
        assert!(live.start_events().is_empty());
        for (kind, id, text) in [
            ("agent_thought_chunk", "a", "thought"),
            ("agent_message_chunk", "a", "first"),
            ("agent_message_chunk", "a", " part"),
            ("agent_message_chunk", "b", "second"),
        ] {
            live.update(&json!({"sessionUpdate":kind,"messageId":id,
                "content":{"type":"text","text":text}}))
                .unwrap();
        }
        assert_eq!(live.turns[0].items.len(), 4);
        assert!(
            matches!(&live.turns[0].items[2].kind,ItemKind::AssistantMessage{text,..} if text=="first part")
        );
        live.update(&json!({"sessionUpdate":"tool_call","toolCallId":"abc",
            "rawInput":{"x":1},"title":"read"}))
            .unwrap();
        live.update(
            &json!({"sessionUpdate":"tool_call_update","toolCallId":"abc",
            "rawOutput":"result","status":"completed"}),
        )
        .unwrap();
        let tool = &live.turns[0].items[4];
        assert_eq!(live.active_ids("abc").unwrap().1, tool.id);
        assert!(
            matches!(&tool.kind,ItemKind::ToolCall(c) if c.name=="read" && c.result.len()==1 && c.input.is_some())
        );
        assert!(
            live.update(&json!({"sessionUpdate":"tool_call_update"}))
                .is_err()
        );
        assert!(
            live.update(&json!({"sessionUpdate":"future"}))
                .unwrap()
                .is_empty()
        );
        let end = Ok(json!({"stopReason":"end_turn"}));
        assert!(!live.finish(&end).is_empty());
        assert!(live.finish(&end).is_empty());
        live.begin("same", vec![]);
        live.finish(&Ok(json!({"stopReason":"cancelled"})));
        assert_eq!(live.turns[0].status, TurnStatus::Interrupted);
        let one = live.read_page(None, 1).unwrap().unwrap();
        let cursor = one.next_cursor.as_deref();
        assert!(empty().read_page(cursor, 1).is_err());
        assert_eq!(
            live.read_page(cursor, 1).unwrap().unwrap().turns[0].id,
            first.id
        );
        assert!(live.read_page(Some("goose:native"), 1).unwrap().is_none());
        let rejected = live.begin("discard", vec![]);
        live.reject(&rejected.id);
        assert_eq!(live.turns.len(), 2);
        live.begin("error", vec![]);
        live.finish(&Err(invalid("error")));
        assert_eq!(live.turns[0].status, TurnStatus::Failed);
    }
}
