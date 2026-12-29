//! The transient MSP fold. Revisions replace whole items, cursors identify
//! deliveries, and deltas change only their named field on an open item.

use super::{
    MuseClient, MuseEvent, Result, approval::Pending, decode, failed, field, output::OutputRef,
};
use crate::agent::{
    ActivityStatus, CommandExecution, ContextUsage, ConversationItem, ItemKind, MessagePhase,
    SessionEvent, SessionEventKind as Event, ThreadActiveFlag, ThreadStatus, TokenCount,
    TokenUsage, ToolCall, ToolResultPart, Turn, TurnOrigin, TurnState, TurnStatus,
    driver::submitted_user_message,
};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use tokio::sync::{mpsc, oneshot};

#[derive(Default)]
pub(super) struct View {
    pub task: String,
    pub(super) effort_change: Option<oneshot::Sender<Value>>,
    context: Option<ContextUsage>,
    pub(super) background: Option<mpsc::Sender<()>>,
    pub turns: Vec<Turn>,
    items: HashMap<String, Item>,
    cursors: HashSet<String>,
    pub pending: HashMap<String, Pending>,
}

impl View {
    pub fn new(task: &str) -> Self {
        Self {
            task: task.into(),
            ..Self::default()
        }
    }

    pub(super) fn read_context(&mut self, value: &Value) {
        self.context = value["usedTokens"]
            .as_u64()
            .zip(value["windowTokens"].as_u64().filter(|n| *n > 0))
            .map(|(used_tokens, window_tokens)| ContextUsage {
                used_tokens,
                window_tokens,
            });
    }

    pub(super) fn context_event(&self) -> Event {
        match self.context {
            Some(context) => Event::ContextReported { context },
            None => Event::ContextCleared,
        }
    }

    pub fn event(&mut self, client: &MuseClient, method: &str, p: &Value) -> Result<()> {
        if method == "session/reasoningEffortChanged" {
            if let Some(tx) = self.effort_change.take() {
                let _ = tx.send(p["reasoningEffort"].clone());
            }
            return Ok(());
        }
        let cursor = p["viewCursor"].as_str();
        if method == "item/delta" && cursor.is_none() {
            return Err(failed("Missing Muse delta cursor."));
        }

        if method == "item/delta"
            && let Some(c) = cursor
            && !self.cursors.insert(c.into())
        {
            return Ok(());
        }

        if method == "turn/completed" {
            self.cursors.clear();
            self.refresh_background();
        } else if (method == "session/statusChanged" && p["status"] == "idle")
            || (matches!(method, "item/started" | "item/updated" | "item/completed")
                && (p["item"]["background"] == true
                    || !p["item"]["backgroundStatus"].is_null()
                    || p["item"]["kind"] == "backgroundTerminalCompletion"))
        {
            self.refresh_background();
        }

        let event = match method {
            "view/gap" => return Err(failed("Muse missed events.")),
            "turn/started" => {
                let id = field(p, "turnId")?;
                let turn = self.turn(id);
                if turn.status != TurnStatus::InProgress {
                    return Ok(());
                }
                Event::TurnStarted {
                    turn: TurnState::from(&*turn),
                }
            }
            "turn/completed" => {
                let status = terminal(field(p, "terminal")?)?;

                let turn_id = field(p, "turnId")?;
                let turn = self.turn(turn_id);
                if turn.status != TurnStatus::InProgress {
                    return Ok(());
                }

                if status == TurnStatus::Failed {
                    let item = failure(turn_id, &p["error"]);
                    turn.items.push(item.clone());
                    client.emit(MuseEvent::Session(Box::new(SessionEvent {
                        thread_id: self.task.clone(),
                        kind: Event::ItemChanged {
                            turn_id: turn_id.into(),
                            item,
                            at_ms: chrono::Utc::now().timestamp_millis() as u64,
                        },
                    })));
                }

                let turn = self.turn(turn_id);
                turn.status = status;
                Event::TurnEnded {
                    turn: TurnState::from(&*turn),
                }
            }
            "session/statusChanged" => Event::ActivityChanged {
                status: status(
                    field(p, "status")?,
                    p["needsInputReasons"]
                        .as_array()
                        .is_some_and(|r| r.iter().any(|v| v == "approvalPending")),
                )?,
            },
            "item/started" | "item/completed" | "item/updated" | "item/delta" => {
                let Some(e) = self.fold(method, p)? else {
                    return Ok(());
                };
                e
            }
            "session/contextUsage" => {
                self.read_context(p);

                self.context_event()
            }
            "session/tokenUsage" => Event::UsageReported {
                turn_id: field(p, "turnId")?.into(),
                usage: TokenUsage {
                    total: tokens(&p["cumulative"]),
                    last: tokens(&p["usage"]),
                    model_context_window: None,
                },
            },
            "approval/request" | "approval/updated" => return self.request(client, p),
            "approval/resolved" => return self.resolved(client, p),
            "session/nameChanged" => Event::TitleChanged {
                title: p["name"].as_str().map(String::from),
            },
            _ => return Ok(()),
        };

        client.emit(MuseEvent::Session(Box::new(SessionEvent {
            thread_id: self.task.clone(),
            kind: event,
        })));

        Ok(())
    }

    pub fn fold(&mut self, method: &str, p: &Value) -> Result<Option<Event>> {
        let item = if method == "item/delta" {
            let id = field(p, "itemId")?;
            let item = self
                .items
                .get_mut(id)
                .ok_or_else(|| failed("Missing Muse delta base."))?;
            if item.status != "inProgress" {
                return Ok(None);
            }

            let delta = p["delta"]
                .as_str()
                .ok_or_else(|| failed("Invalid Muse delta."))?;
            match p["field"].as_str().unwrap_or("text") {
                "text" => item.text.push_str(delta),
                "output" => item.visible_output.push_str(delta),
                "args" => item.args.push_str(delta),
                field if field.starts_with("summary.") => {
                    let index = field[8..].parse::<usize>().map_err(failed)?;

                    if index == item.summary.len() {
                        item.summary.push(String::new());
                    }
                    item.summary
                        .get_mut(index)
                        .ok_or_else(|| failed("Missing Muse summary base."))?
                        .push_str(delta);
                }
                _ => return Ok(None),
            }

            item
        } else {
            let item: Item = decode(p["item"].clone())?;
            if item.item_id.is_empty() || item.revision == 0 {
                return Err(failed("Invalid Muse item identity."));
            }

            if self
                .items
                .get(&item.item_id)
                .is_some_and(|i| i.revision >= item.revision)
            {
                return Ok(None);
            }

            let key = item.item_id.clone();
            self.items.insert(key.clone(), item);
            self.items.get_mut(&key).expect("inserted item")
        };

        let Some(turn_id) = item.turn_id.clone() else {
            return Ok(None);
        };

        let Some(item) = item.project()? else {
            return Ok(None);
        };

        let turn = self.turn(&turn_id);
        let at_ms = item
            .observed_at_ms
            .unwrap_or_else(|| chrono::Utc::now().timestamp_millis() as u64);
        if turn.started_at_ms.is_none() && matches!(item.kind, ItemKind::UserMessage { .. }) {
            turn.started_at_ms = item.observed_at_ms;
        }

        if let Some(current) = turn.items.iter_mut().find(|i| i.id == item.id) {
            *current = item.clone()
        } else {
            turn.items.push(item.clone())
        }

        Ok(Some(Event::ItemChanged {
            turn_id,
            item,
            at_ms,
        }))
    }

    pub fn turn(&mut self, id: &str) -> &mut Turn {
        let idx = self
            .turns
            .iter()
            .rposition(|t| t.id == id)
            .unwrap_or_else(|| {
                self.turns.push(Turn {
                    id: id.into(),
                    origin: TurnOrigin::User,
                    status: TurnStatus::InProgress,
                    started_at_ms: None,
                    completed_at_ms: None,
                    items: vec![],
                });

                self.turns.len() - 1
            });
        &mut self.turns[idx]
    }
}

pub(super) fn terminal(state: &str) -> Result<TurnStatus> {
    match state {
        "completed" => Ok(TurnStatus::Completed),
        "cancelled" => Ok(TurnStatus::Interrupted),
        "failed" => Ok(TurnStatus::Failed),
        _ => Err(failed("Unknown Muse turn outcome.")),
    }
}

pub(super) fn status(state: &str, approval: bool) -> Result<ThreadStatus> {
    Ok(match state {
        "notLoaded" => ThreadStatus::NotLoaded,
        "idle" => ThreadStatus::Idle,
        "running" => ThreadStatus::Active {
            active_flags: vec![],
        },
        "needsInput" => ThreadStatus::Active {
            active_flags: vec![if approval {
                ThreadActiveFlag::WaitingOnApproval
            } else {
                ThreadActiveFlag::WaitingOnUserInput
            }],
        },
        _ => return Err(failed("Unknown Muse session state.")),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    item_id: String,
    revision: u64,
    kind: String,
    status: String,
    turn_id: Option<String>,
    recorded_at: Option<String>,
    command_id: Option<String>,
    message_phase: Option<String>,
    tool: Option<String>,
    fallback_text: Option<String>,
    message: Option<String>,
    agent_path: Option<String>,
    failure_reason: Option<String>,
    patch_summary: Option<Value>,
    output_ref: Option<OutputRef>,
    #[serde(default)]
    truncated: bool,
    #[serde(default)]
    attachments: Vec<Value>,
    #[serde(default)]
    text: String,
    #[serde(default)]
    args: String,
    #[serde(default)]
    visible_output: String,
    #[serde(default)]
    summary: Vec<String>,
    duration_ms: Option<u64>,
    command_text: Option<String>,
    exit_code: Option<i64>,
}

impl View {
    pub(super) fn command_output(&self, id: &str) -> Option<OutputRef> {
        let item = self.items.get(id)?;
        if item.status == "inProgress"
            || !(item.kind == "userShell"
                || (item.kind == "toolCall" && item.tool.as_deref() == Some("bash")))
        {
            return None;
        }

        item.output_ref.clone()
    }
}

impl Item {
    fn needs_output(&self, text: &str) -> bool {
        self.status != "inProgress"
            && (self.truncated
                || self
                    .output_ref
                    .as_ref()
                    .is_some_and(|reference| reference.byte_len > text.len() as u64))
    }

    fn project(&self) -> Result<Option<ConversationItem>> {
        let mut id = self.item_id.clone();
        let kind = match self.kind.as_str() {
            "userMessage" => {
                // The acceptance and the native item share the command, even if
                // the daemon has not assigned an item id to a queued input yet.
                if let Some(command) = &self.command_id {
                    id = command.clone()
                }

                let mut text = self.text.clone();
                // MSP returns image metadata only. Do not invent a path or
                // keep a private copy of the submitted bytes.
                for attachment in &self.attachments {
                    if let Some(media) = attachment["mediaType"].as_str() {
                        if !text.is_empty() {
                            text.push('\n');
                        }

                        text.push_str(&format!("[{media}]"));
                    }
                }
                submitted_user_message(&id, &text, &[]).kind
            }
            "agentMessage" => ItemKind::AssistantMessage {
                text: self.text.clone(),
                phase: match self.message_phase.as_deref() {
                    Some("finalAnswer") => Some(MessagePhase::Final),
                    Some("commentary") => Some(MessagePhase::Progress),
                    _ => None,
                },
                suggested_prompts: vec![],
            },
            "reasoning" => ItemKind::Reasoning {
                summary: self.summary.clone(),
                content: if self.text.is_empty() {
                    vec![]
                } else {
                    vec![self.text.clone()]
                },
            },
            "userShell" => ItemKind::CommandExecution(CommandExecution {
                output_truncated: self.needs_output(&self.visible_output),
                command: self.command_text.clone(),
                output: Some(self.visible_output.clone()),
                exit_code: self.exit_code,
                duration_ms: self.duration_ms,
                cwd: None,
                background_task: None,
            }),
            "toolCall" if self.tool.as_deref() == Some("bash") => {
                let args = serde_json::from_str::<Value>(&self.args).unwrap_or_default();

                let out = serde_json::from_str::<Value>(&self.visible_output).unwrap_or_default();
                let output = out["output"].as_str().unwrap_or(&self.visible_output);
                ItemKind::CommandExecution(CommandExecution {
                    output_truncated: self.needs_output(output)
                        || (self.status != "inProgress" && out["truncated"] == true),
                    command: args["command"].as_str().map(str::to_owned),
                    cwd: None,
                    output: Some(output.into()),
                    exit_code: out["exit_code"].as_i64(),
                    duration_ms: self.duration_ms,
                    background_task: None,
                })
            }
            "toolCall"
                if self.patch_summary.is_some()
                    && let Ok(args) = serde_json::from_str::<Value>(&self.args)
                    && let Some(path) =
                        args["path"].as_str().or_else(|| args["file_path"].as_str()) =>
            {
                ItemKind::FileChange {
                    paths: vec![path.into()],
                }
            }
            "subagent" => ItemKind::OtherWork {
                name: self
                    .agent_path
                    .clone()
                    .or_else(|| self.fallback_text.clone())
                    .unwrap_or_else(|| "Muse subagent".into()),
            },
            "toolCall" => ItemKind::ToolCall(ToolCall {
                name: self.tool.clone().unwrap_or_else(|| "Muse".into()),
                server: None,
                input: (!self.args.is_empty()).then(|| {
                    serde_json::from_str(&self.args)
                        .unwrap_or_else(|_| Value::String(self.args.clone()))
                }),
                result: if self.visible_output.is_empty() {
                    self.failure_reason
                        .iter()
                        .cloned()
                        .map(ToolResultPart::Text)
                        .collect()
                } else {
                    vec![ToolResultPart::Text(self.visible_output.clone())]
                },
                duration_ms: self.duration_ms,
                image_path: None,
            }),
            "compaction" => ItemKind::ContextCompaction,
            "reminderChild" => return Ok(None),
            _ => ItemKind::OtherWork {
                name: self
                    .fallback_text
                    .clone()
                    .or_else(|| self.message.clone())
                    .unwrap_or_else(|| self.kind.clone()),
            },
        };

        let status = match self.status.as_str() {
            "inProgress" => ActivityStatus::InProgress,
            "completed" => ActivityStatus::Completed,
            "rejected" => ActivityStatus::Declined,
            "failed" | "cancelled" | "timedOut" => ActivityStatus::Failed,
            _ => ActivityStatus::Failed,
        };

        Ok(Some(ConversationItem {
            id,
            status,
            kind,
            observed_at_ms: self.recorded_at.as_deref().and_then(timestamp),
        }))
    }
}

pub(super) fn timestamp(value: &str) -> Option<u64> {
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()?
        .timestamp_millis()
        .try_into()
        .ok()
}

fn tokens(v: &Value) -> TokenCount {
    let count = |k: &str| v[k].as_u64().unwrap_or(0);
    let input = v["inputTokens"]
        .as_u64()
        .unwrap_or_else(|| count("promptTokens"));
    TokenCount {
        total_tokens: v["totalTokens"]
            .as_u64()
            .unwrap_or_else(|| input.saturating_add(count("outputTokens"))),
        input_tokens: input,
        cached_input_tokens: v["cacheReadTokens"]
            .as_u64()
            .unwrap_or_else(|| count("cachedTokens")),
        cache_write_input_tokens: count("cacheWriteTokens"),
        output_tokens: count("outputTokens"),
        reasoning_output_tokens: count("reasoningTokens"),
    }
}

// A failed turn is a terminal notification, even when the start RPC succeeded.
// Categorize the failure without echoing account data or provider headers.
pub(super) fn failure(turn: &str, error: &Value) -> ConversationItem {
    let message = error["message"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let text = if message.contains("billing_error") || message.contains("402") {
        "Muse billing is not available. Check billing for the signed-in account."
    } else if error["kind"] == "authRequired" || message.contains("401") {
        "Sign in with the Muse CLI on the server."
    } else if !error["quota"].is_null() || message.contains("429") {
        "Muse usage limit reached. Check usage in Settings."
    } else if error["kind"] == "mcpLinkError" {
        "Muse could not reach this Task's tools."
    } else {
        "Muse could not complete this turn. Check the session in Muse Code."
    };
    ConversationItem {
        id: format!("muse-failure:{turn}"),
        observed_at_ms: None,
        status: ActivityStatus::Failed,
        kind: ItemKind::Failure { text: text.into() },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_status_and_a_turn_completion_can_share_a_cursor() {
        let client = MuseClient::uninstalled();
        let mut events = client.subscribe();
        let mut view = View::new("a");

        view.event(
            &client,
            "session/statusChanged",
            &json!({"viewCursor": "v:4", "status": "idle"}),
        )
        .unwrap();

        assert!(matches!(
            events.try_recv().unwrap(),
            MuseEvent::Session(e) if matches!(e.kind,Event::ActivityChanged { status: ThreadStatus::Idle })
        ));

        view.event(
            &client,
            "turn/completed",
            &json!({"viewCursor": "v:4", "turnId": "b", "terminal": "cancelled"}),
        )
        .unwrap();

        assert!(matches!(
            events.try_recv().unwrap(),
            MuseEvent::Session(e) if matches!(e.kind,Event::TurnEnded { .. })
        ));
        assert_eq!(view.turns[0].status, TurnStatus::Interrupted);

        view.event(&client, "turn/started", &json!({"turnId": "b"}))
            .unwrap();

        assert_eq!(view.turns[0].status, TurnStatus::Interrupted);
    }

    #[test]
    fn deltas_append_once_then_the_higher_revision_replaces_the_entire_body() {
        let client = MuseClient::uninstalled();
        let mut v = View::new("a");
        let initial = json!({
            "item": {
                "itemId": "x",
                "turnId": "turn",
                "kind": "agentMessage",
                "status": "inProgress",
                "revision": 1,
                "text": "파일"
            }
        });
        v.event(&client, "item/started", &initial).unwrap();

        let delta = json!({"itemId": "x", "viewCursor": "opaque", "delta": "을 읽었"});
        v.event(&client, "item/delta", &delta).unwrap();
        v.event(&client, "item/delta", &delta).unwrap();

        assert!(matches!(
            &v.turns[0].items[0].kind,
            ItemKind::AssistantMessage{text,..} if text=="파일을 읽었"
        ));

        let final_item = json!({
            "item": {
                "itemId": "x",
                "turnId": "turn",
                "kind": "agentMessage",
                "status": "completed",
                "revision": 3,
                "text": "파일을 읽었습니다."
            }
        });
        v.event(&client, "item/completed", &final_item).unwrap();
        v.event(&client, "item/completed", &final_item).unwrap();
        v.event(&client, "item/updated", &initial).unwrap();
        v.event(
            &client,
            "item/delta",
            &json!({"itemId": "x", "viewCursor": "late", "delta": "!"}),
        )
        .unwrap();

        assert_eq!(v.turns[0].items.len(), 1);
        assert!(matches!(
            &v.turns[0].items[0].kind,
            ItemKind::AssistantMessage{text,..} if text=="파일을 읽었습니다."
        ));
        assert_eq!(v.turns[0].status, TurnStatus::InProgress);
    }

    #[test]
    fn a_summary_part_and_tool_output_have_separate_delta_destinations() {
        let client = MuseClient::uninstalled();
        let mut v = View::new("task");
        v.event(
            &client,
            "item/started",
            &json!({
                "item": {
                    "itemId": "i",
                    "turnId": "t",
                    "kind": "reasoning",
                    "revision": 1,
                    "status": "inProgress"
                }
            }),
        )
        .unwrap();
        v.event(
            &client,
            "item/delta",
            &json!({
                "itemId": "i",
                "viewCursor": "r",
                "field": "summary.0",
                "delta": "research"
            }),
        )
        .unwrap();

        assert!(matches!(
            &v.turns[0].items[0].kind,
            ItemKind::Reasoning{summary,..} if summary==&["research"]
        ));

        v.event(
            &client,
            "item/started",
            &json!({
                "item": {
                    "itemId": "j",
                    "turnId": "t",
                    "kind": "toolCall",
                    "tool": "read",
                    "revision": 1,
                    "status": "inProgress"
                }
            }),
        )
        .unwrap();
        v.event(
            &client,
            "item/delta",
            &json!({"itemId": "j", "viewCursor": "o", "field": "output", "delta": "123"}),
        )
        .unwrap();

        assert!(matches!(
            &v.turns[0].items[1].kind,
            ItemKind::ToolCall(t) if t.result == [ToolResultPart::Text("123".into())]
        ));
    }

    #[test]
    fn only_finished_commands_can_expose_their_stored_output() {
        let mut view = View::new("task");
        let mut item = json!({
            "itemId": "shell", "turnId": "t", "revision": 1,
            "kind": "userShell", "status": "inProgress", "visibleOutput": "한",
            "outputRef": {"id": "storage", "availability": "available", "byteLen": 6}
        });
        view.fold("item/started", &json!({"item": item})).unwrap();

        assert!(view.command_output("shell").is_none());

        item["revision"] = json!(2);
        item["status"] = json!("completed");
        view.fold("item/completed", &json!({"item": item})).unwrap();
        assert_eq!(view.command_output("shell").unwrap().byte_len, 6);
        let ItemKind::CommandExecution(command) = &view.turns[0].items[0].kind else {
            panic!("expected a shell command");
        };

        assert!(command.output_truncated);

        let short = json!({
            "itemId": "short", "turnId": "t", "revision": 1,
            "kind": "userShell", "status": "completed", "visibleOutput": "한",
            "outputRef": {"id": "same-size", "availability": "available", "byteLen": 3}
        });
        view.fold("item/completed", &json!({"item": short}))
            .unwrap();
        let ItemKind::CommandExecution(command) = &view.turns[0].items[1].kind else {
            panic!("expected a shell command");
        };

        assert_eq!(command.output.as_deref(), Some("한"));
        assert!(!command.output_truncated);

        let other = json!({
            "itemId": "other", "turnId": "t", "revision": 1,
            "kind": "toolCall", "tool": "read", "status": "completed",
            "outputRef": {"id": "private", "availability": "available", "byteLen": 3}
        });
        view.fold("item/completed", &json!({"item": other}))
            .unwrap();

        assert!(view.command_output("other").is_none());
    }

    #[test]
    fn optional_extensions_are_ignored_but_a_broken_base_needs_a_snapshot() {
        let client = MuseClient::uninstalled();
        let mut v = View::new("task");
        v.event(&client, "future/extension", &Value::Null).unwrap();

        assert!(v.turns.is_empty());

        assert!(
            v.event(&client, "item/started", &json!({"item": {"id": "x"}}))
                .is_err()
        );

        assert!(
            v.event(
                &client,
                "item/delta",
                &json!({"viewCursor": "1", "itemId": "absent", "delta": "?"})
            )
            .is_err()
        );

        assert!(v.event(&client, "view/gap", &json!({})).is_err());
    }

    #[test]
    fn model_failures_explain_the_next_action_without_echoing_sensitive_details() {
        let fail = failure("first", &json!({"kind": "authRequired"}));
        assert!(matches!(fail.kind,ItemKind::Failure{text} if text.contains("Sign in")));

        let fail = failure(
            "second",
            &json!({"message": "402 billing_error: private account"}),
        );

        assert!(matches!(
            fail.kind,
            ItemKind::Failure{text} if text.contains("billing") && !text.contains("private")
        ));

        let fail = failure("third", &json!({"quota": {}}));
        assert!(matches!(fail.kind,ItemKind::Failure{text} if text.contains("limit")));
    }
}
