//! What this driver presents to the rest of Caffold, and what it accepts back.
//!
//! Codex's own types describe what app-server says; this module says what
//! Caffold promises above the driver. Keeping both directions here rather than
//! beside each wire type means one file answers what the adapter carries, and
//! the protocol module stays a description of Codex alone.
//!
//! Reading a conversation is the larger half. Codex reports work as one typed
//! item per capability — a command execution, a file change, a web search —
//! and eighteen of those exist today. Caffold renders nine of them with a
//! surface of their own, the two kinds of tool call, web search, and viewing
//! an image as [`ItemKind::ToolCall`], with what the tool was passed and
//! returned, a context compaction as [`ItemKind::ContextCompaction`], and a
//! sleep as [`ItemKind::Wait`]; the rest become [`ItemKind::OtherWork`], named
//! after whatever Codex called them.
//! Nothing is dropped for being unrecognized, so a kind added to app-server
//! arrives as work Caffold can show rather than as a gap in the conversation.
//!
//! Answering an approval is the smaller half and runs the other way. Caffold's
//! approval decisions become Codex's response for the request that asked, and
//! scoped allowances apply the grant Codex itself proposed rather than one
//! Caffold composed.

mod file_citations;
mod mcp_approval;
mod suggested_prompts;

use crate::agent::BackgroundWork;
use std::ops::Range;

use pulldown_cmark::{Event, Options, Parser, Tag};
use serde_json::{Value, json};

use super::protocol::{
    CodexNotification, CodexPermissionMode, CodexThread, CodexTurn, ThreadActiveFlag, ThreadStatus,
    ThreadTokenUsage, TokenUsageBreakdown, TurnItemsView, TurnStatus, TurnsPage, seconds_to_ms,
    seconds_to_ms_value,
};
use super::{
    CodexThreadClient, CodexThreadError, CodexTurnOptions, MessageBeingWritten,
    NORMAL_SERVICE_TIER_ID,
};
use crate::agent::driver::{
    ModelOption, ModelReasoning, NORMAL_SPEED, PermissionModeOption, REVIEWED_PERMISSION_MODE,
    SpeedOption, TurnOptions, TurnRejected, bounded,
};
use crate::agent::mcp_content::tool_result_part;
use crate::agent::{
    self, ActivityStatus, ApprovalDecision, ApprovalDetail, ApprovalRequest, CommandExecution,
    ContextUsage, Conversation, ConversationItem, GeneratedImage, ItemKind, MessageContent,
    MessagePhase, PermissionRow, SessionEvent, SessionEventKind, TokenCount, TokenUsage, ToolCall,
    ToolResultPart, Turn, TurnOrigin, TurnPage, TurnState,
};
use file_citations::link_cited_files;
use suggested_prompts::take_suggested_prompts;

/// Full reads and partial notifications have different contracts, entirely
/// inside the Codex adapter. Never present a summary as a complete shared Turn.
pub(super) fn require_full_turns<'a>(
    turns: impl IntoIterator<Item = &'a CodexTurn>,
) -> Result<(), CodexThreadError> {
    for turn in turns {
        if turn.items_view != TurnItemsView::Full {
            return Err(CodexThreadError::Protocol(format!(
                "Codex returned {:?} items for full history turn {}",
                turn.items_view, turn.id
            )));
        }
    }
    Ok(())
}

impl From<&CodexThread> for Conversation {
    fn from(thread: &CodexThread) -> Self {
        Self {
            id: thread.id.clone(),
            title: thread.name.clone(),
            preview: thread.preview.clone(),
            status: thread.status.clone().into(),
            // Codex reports no work of its own running outside a turn.
            background_work: BackgroundWork::None,
            cwd: thread.cwd.clone(),
            transcript_path: thread.path.clone(),
            // Codex counts in seconds and Caffold in milliseconds. Converting
            // here is what keeps the rest of Caffold from having to know which
            // agent it is talking to in order to read a timestamp.
            created_at_ms: seconds_to_ms(Some(thread.created_at)),
            updated_at_ms: seconds_to_ms(Some(thread.updated_at)),
            recency_at_ms: thread.recency_at.map(seconds_to_ms_value),
            turns: thread.turns.iter().map(Turn::from).collect(),
        }
    }
}

impl From<&TurnsPage> for TurnPage {
    fn from(page: &TurnsPage) -> Self {
        Self {
            turns: page.data.iter().map(Turn::from).collect(),
            next_cursor: page.next_cursor.clone(),
            backwards_cursor: page.backwards_cursor.clone(),
        }
    }
}

impl From<&CodexTurn> for Turn {
    fn from(turn: &CodexTurn) -> Self {
        Self {
            id: turn.id.clone(),
            // Codex's turn record does not say what opened it. Most are user
            // prompts, but that expectation is not evidence carried here.
            origin: TurnOrigin::Unknown,
            status: turn.status.into(),
            started_at_ms: turn.started_at.map(seconds_to_ms_value).filter(is_a_time),
            completed_at_ms: turn.completed_at.map(seconds_to_ms_value).filter(is_a_time),
            items: turn_items(turn, ActivityStatus::Completed),
        }
    }
}

impl From<&CodexTurn> for TurnState {
    fn from(turn: &CodexTurn) -> Self {
        Self {
            id: turn.id.clone(),
            origin: TurnOrigin::Unknown,
            status: turn.status.into(),
            started_at_ms: turn.started_at.map(seconds_to_ms_value).filter(is_a_time),
            completed_at_ms: turn.completed_at.map(seconds_to_ms_value).filter(is_a_time),
        }
    }
}

/// Named items in a native response. On a notification these are individual
/// updates, even when Codex included only its last answer.
fn turn_items(turn: &CodexTurn, fallback: ActivityStatus) -> Vec<ConversationItem> {
    turn.items
        .iter()
        .filter_map(|item| conversation_item(item, fallback))
        .chain(
            turn.error
                .as_ref()
                .filter(|_| turn.status == TurnStatus::Failed)
                .and_then(|error| failure_item(&turn.id, error)),
        )
        .collect()
}

/// A terminal Codex error, under the same turn-derived identity in live reports
/// and history. The provider's message is carried verbatim; neither source
/// supplies an item timestamp.
fn failure_item(turn_id: &str, error: &Value) -> Option<ConversationItem> {
    Some(ConversationItem {
        id: format!("turn:{turn_id}:failure"),
        observed_at_ms: None,
        status: ActivityStatus::Failed,
        kind: ItemKind::Failure {
            text: error.get("message")?.as_str()?.to_string(),
        },
    })
}

/// What one app-server notification means.
///
/// Codex pushes fourteen kinds of notification this adapter consumes;
/// this says what each one is in Caffold's vocabulary, so that the parts of
/// Caffold reacting to it — the conversation, the Task list, Web Push, pending
/// approvals — read one report rather than each interpreting Codex's own.
///
/// An empty result is a notification Caffold does nothing with, including one from a
/// version of app-server that knows more than this does.
///
/// Two kinds need the connection. Which approval a self-resolved request
/// belonged to is a routing question, and routing is the driver's. A piece of a
/// message's text means something only after the pieces before it, which only
/// this connection saw arrive.
pub(crate) async fn session_events(
    notification: &CodexNotification,
    client: &CodexThreadClient,
) -> Vec<SessionEvent> {
    let Some(event) = session_event(notification, client).await else {
        return Vec::new();
    };
    let (thread_id, turn, starting) = match notification {
        CodexNotification::TurnStarted { thread_id, turn } => (thread_id, turn, true),
        CodexNotification::TurnCompleted { thread_id, turn } => (thread_id, turn, false),
        CodexNotification::ThreadTokenUsageUpdated {
            thread_id,
            token_usage,
            ..
        } => {
            let mut events = vec![event];
            events.extend(context_usage(token_usage).map(|context| SessionEvent {
                thread_id: thread_id.clone(),
                kind: SessionEventKind::ContextReported { context },
            }));
            return events;
        }
        _ => return vec![event],
    };

    // Even a summary turn notification can contain a final item or error.
    // Each named item is an update, regardless of how much of the turn Codex
    // included. Only explicit history reads own the turn's item membership.
    let status = if starting {
        ActivityStatus::InProgress
    } else {
        ActivityStatus::Completed
    };
    let items = turn_items(turn, status);
    let mut events = Vec::with_capacity(items.len() + 1);
    if starting {
        events.push(event.clone());
    }
    events.extend(items.into_iter().map(|item| SessionEvent {
        thread_id: thread_id.clone(),
        kind: item_changed(&turn.id, item, 0),
    }));
    if !starting {
        events.push(event);
    }
    events
}

async fn session_event(
    notification: &CodexNotification,
    client: &super::CodexThreadClient,
) -> Option<SessionEvent> {
    let (thread_id, kind) = match notification {
        CodexNotification::ThreadStarted { thread } => (
            thread.id.clone(),
            SessionEventKind::ConversationStarted {
                conversation: Conversation::from(thread),
            },
        ),
        CodexNotification::ThreadStatusChanged { thread_id, status } => (
            thread_id.clone(),
            SessionEventKind::StatusChanged {
                status: status.clone().into(),
            },
        ),
        CodexNotification::ThreadNameUpdated {
            thread_id,
            thread_name,
        } => (
            thread_id.clone(),
            SessionEventKind::TitleChanged {
                title: thread_name.clone(),
            },
        ),
        CodexNotification::ThreadSettingsUpdated {
            thread_id,
            thread_settings,
        } => (
            thread_id.clone(),
            SessionEventKind::SettingsChanged {
                settings: super::driver::read_settings(thread_settings),
            },
        ),
        CodexNotification::ThreadTokenUsageUpdated {
            thread_id,
            turn_id,
            token_usage,
        } => (
            thread_id.clone(),
            SessionEventKind::UsageReported {
                turn_id: turn_id.clone(),
                usage: token_usage.into(),
            },
        ),
        CodexNotification::TurnStarted { thread_id, turn } => (
            thread_id.clone(),
            SessionEventKind::TurnStarted {
                turn: TurnState::from(turn),
            },
        ),
        CodexNotification::TurnCompleted { thread_id, turn } => {
            // Codex sends no end for a message its turn was stopped in; the
            // message stays as its pieces left it.
            client
                .messages_being_written()
                .await
                .retain(|(thread, _), message| thread != thread_id || message.turn_id != turn.id);
            (
                thread_id.clone(),
                SessionEventKind::TurnEnded {
                    turn: TurnState::from(turn),
                },
            )
        }
        CodexNotification::Error {
            thread_id,
            turn_id,
            error,
            will_retry,
        } => {
            if *will_retry {
                return None;
            }
            (
                thread_id.clone(),
                item_changed(turn_id, failure_item(turn_id, error)?, 0),
            )
        }
        // An item is announced when it starts and again when it finishes. Codex
        // reports work status only for the kinds that have work to report, so
        // which announcement this is stands in for the rest.
        CodexNotification::ItemStarted {
            thread_id,
            turn_id,
            item,
            started_at_ms,
        } => {
            let reported = conversation_item(item, ActivityStatus::InProgress)?;
            if matches!(reported.kind, ItemKind::AssistantMessage { .. }) {
                client.messages_being_written().await.insert(
                    (thread_id.clone(), reported.id.clone()),
                    MessageBeingWritten {
                        turn_id: turn_id.clone(),
                        item: item.clone(),
                    },
                );
            }
            (
                thread_id.clone(),
                item_changed(turn_id, reported, *started_at_ms),
            )
        }
        // Between a message's two announcements its text arrives in pieces,
        // each showing the message as written so far.
        CodexNotification::AgentMessageDelta {
            thread_id,
            turn_id,
            item_id,
            delta,
        } => {
            let mut messages = client.messages_being_written().await;
            let message = messages.get_mut(&(thread_id.clone(), item_id.clone()))?;
            match message.item.get_mut("text") {
                Some(Value::String(text)) => text.push_str(delta),
                _ => message.item["text"] = Value::from(delta.as_str()),
            }
            (
                thread_id.clone(),
                item_changed(
                    turn_id,
                    conversation_item(&message.item, ActivityStatus::InProgress)?,
                    0,
                ),
            )
        }
        CodexNotification::ItemCompleted {
            thread_id,
            turn_id,
            item,
            completed_at_ms,
        } => {
            let reported = conversation_item(item, ActivityStatus::Completed)?;
            if matches!(reported.kind, ItemKind::AssistantMessage { .. }) {
                client
                    .messages_being_written()
                    .await
                    .remove(&(thread_id.clone(), reported.id.clone()));
            }
            (
                thread_id.clone(),
                item_changed(turn_id, reported, *completed_at_ms),
            )
        }
        // Codex mirrors some finished items a second time in the shape the
        // model returned them. Both announcements are the same item, so both
        // arrive as the same report — this one without a time of its own.
        CodexNotification::RawResponseItemCompleted {
            thread_id,
            turn_id,
            item,
        } => (
            thread_id.clone(),
            item_changed(turn_id, response_item(item)?, 0),
        ),
        CodexNotification::TurnDiffUpdated { thread_id, .. } => {
            (thread_id.clone(), SessionEventKind::DiffChanged)
        }
        CodexNotification::ServerRequestResolved {
            thread_id,
            request_id,
        } => (
            thread_id.clone(),
            SessionEventKind::ApprovalAnsweredElsewhere {
                approval_id: client.approval_answered_elsewhere(request_id).await?,
            },
        ),
        CodexNotification::Unknown { .. } => return None,
    };
    Some(SessionEvent { thread_id, kind })
}

fn item_changed(turn_id: &str, item: ConversationItem, at_ms: u64) -> SessionEventKind {
    SessionEventKind::ItemChanged {
        turn_id: turn_id.to_string(),
        item,
        at_ms,
    }
}

/// How full the thread's context is after its latest model request.
///
/// `last` counts that one request, so it is what the context holds now;
/// `total` is everything the thread has spent and says nothing about it.
fn context_usage(usage: &ThreadTokenUsage) -> Option<ContextUsage> {
    Some(ContextUsage {
        used_tokens: usage.last.total_tokens,
        window_tokens: usage.model_context_window?,
    })
}

impl From<&ThreadTokenUsage> for TokenUsage {
    fn from(usage: &ThreadTokenUsage) -> Self {
        Self {
            total: (&usage.total).into(),
            last: (&usage.last).into(),
            model_context_window: usage.model_context_window,
        }
    }
}

impl From<&TokenUsageBreakdown> for TokenCount {
    fn from(count: &TokenUsageBreakdown) -> Self {
        Self {
            total_tokens: count.total_tokens,
            input_tokens: count.input_tokens,
            cached_input_tokens: count.cached_input_tokens,
            cache_write_input_tokens: count.cache_write_input_tokens,
            output_tokens: count.output_tokens,
            reasoning_output_tokens: count.reasoning_output_tokens,
        }
    }
}

/// One Codex thread item, as the conversation shows it.
///
/// Codex sends items as open JSON rather than a closed union, so this reads
/// what it recognizes and treats the rest as other work. `None` means the
/// value was not an item at all: without an identity a live update and a later
/// read of the same work cannot be recognized as one entry, and two different
/// items cannot be told apart.
///
/// `reported` is how far along the notification carrying this item says it is.
/// Codex reports work status on the items that have work to do and says nothing
/// for the rest, so a message or a piece of reasoning takes its status from
/// whether Codex announced it as starting or as finished.
pub(crate) fn conversation_item(
    item: &Value,
    reported: ActivityStatus,
) -> Option<ConversationItem> {
    let item_type = item.get("type").and_then(Value::as_str)?;
    let provider_id = text_field(item, "id")?;
    // app-server may project one user message under a live UUID and a
    // history-local `item-N` id. The client id is the identity it preserves
    // across both views; older messages without one retain their provider id.
    let id = if item_type == "userMessage" {
        text_field(item, "clientId").unwrap_or(provider_id)
    } else {
        provider_id
    };
    let status = activity_status(item).unwrap_or(reported);

    let kind = match item_type {
        "userMessage" => ItemKind::UserMessage {
            text: user_message_text(item),
            content: message_content(item),
        },
        "agentMessage" => assistant_message(
            text_field(item, "text").unwrap_or_default(),
            message_phase(item),
        ),
        "reasoning" => ItemKind::Reasoning {
            summary: string_array(item.get("summary")),
            content: string_array(item.get("content")),
        },
        "plan" => ItemKind::Plan {
            text: text_field(item, "text").unwrap_or_default(),
        },
        "commandExecution" => ItemKind::CommandExecution(CommandExecution {
            output_truncated: false,
            command: text_field(item, "command"),
            cwd: text_field(item, "cwd"),
            output: text_field(item, "aggregatedOutput"),
            exit_code: item.get("exitCode").and_then(Value::as_i64),
            duration_ms: item.get("durationMs").and_then(Value::as_u64),
            background_task: None,
        }),
        "fileChange" => ItemKind::FileChange {
            paths: changed_paths(item),
        },
        "imageGeneration" => ItemKind::GeneratedImage(GeneratedImage {
            revised_prompt: text_field(item, "revisedPrompt"),
            saved_path: text_field(item, "savedPath"),
            encoded: text_field(item, "result"),
        }),
        "mcpToolCall" => ItemKind::ToolCall(ToolCall {
            name: text_field(item, "tool").unwrap_or_else(|| item_type.to_string()),
            server: text_field(item, "server"),
            input: tool_input(item),
            result: mcp_tool_result(item),
            duration_ms: item.get("durationMs").and_then(Value::as_u64),
            image_path: None,
        }),
        "dynamicToolCall" => ItemKind::ToolCall(ToolCall {
            name: text_field(item, "tool").unwrap_or_else(|| item_type.to_string()),
            server: None,
            input: tool_input(item),
            result: dynamic_tool_result(item),
            duration_ms: item.get("durationMs").and_then(Value::as_u64),
            image_path: None,
        }),
        "webSearch" => ItemKind::ToolCall(ToolCall {
            name: "web_search".to_string(),
            server: None,
            input: web_search_input(item),
            result: array(item.get("results"))
                .cloned()
                .map(ToolResultPart::Json)
                .collect(),
            duration_ms: None,
            image_path: None,
        }),
        // Codex reports a view only once it has succeeded, and never the
        // picture the agent was given.
        "imageView" if let Some(path) = text_field(item, "path") => ItemKind::ToolCall(ToolCall {
            name: "view_image".to_string(),
            server: None,
            input: Some(json!({ "path": path })),
            result: Vec::new(),
            duration_ms: None,
            image_path: Some(path),
        }),
        "contextCompaction" => ItemKind::ContextCompaction,
        "sleep" if let Some(requested_ms) = item.get("durationMs").and_then(Value::as_u64) => {
            ItemKind::Wait {
                requested_ms,
                waited_ms: waited_ms(item),
            }
        }
        _ => ItemKind::OtherWork {
            name: other_work_name(item, item_type),
        },
    };

    Some(ConversationItem {
        id,
        observed_at_ms: None,
        status,
        kind,
    })
}

/// One item from Codex's raw model-output stream.
///
/// Codex mirrors some items a second time in the shape the model returned them,
/// under the same item id. Recognizing only what maps onto an item Caffold
/// already shows is deliberate: an unrecognized entry here is a second view of
/// work the thread stream already reported, so treating it as other work the
/// way an unknown thread item is treated would draw that work twice.
pub(crate) fn response_item(item: &Value) -> Option<ConversationItem> {
    let id = text_field(item, "id")?;
    let kind = match item.get("type").and_then(Value::as_str)? {
        "message" if item.get("role").and_then(Value::as_str) == Some("assistant") => {
            assistant_message(response_text(item.get("content")), message_phase(item))
        }
        "reasoning" => ItemKind::Reasoning {
            summary: response_summary(item.get("summary")),
            content: response_reasoning(item.get("content")),
        },
        "image_generation_call" => ItemKind::GeneratedImage(GeneratedImage {
            revised_prompt: text_field(item, "revised_prompt"),
            saved_path: text_field(item, "savedPath"),
            encoded: text_field(item, "result"),
        }),
        _ => return None,
    };
    Some(ConversationItem {
        id,
        observed_at_ms: None,
        status: ActivityStatus::Completed,
        kind,
    })
}

/// A pending Codex approval, as the interface asks it.
///
/// The request methods differ in what they carry, and this reads all of
/// them into one shape: whichever specifics the request actually has, plus the
/// answers Codex accepts for that method.
pub(super) fn approval_request(
    approval_id: String,
    kind: ApprovalKind,
    params: &Value,
) -> ApprovalRequest {
    if kind == ApprovalKind::McpToolCall {
        return mcp_approval::request(approval_id, params);
    }
    let command = text_field(params, "command");
    let network_endpoint = network_endpoint(params.get("networkApprovalContext"));
    let mut permissions = permission_rows(params.get("permissions"));
    permissions.extend(permission_rows(params.get("additionalPermissions")));
    ApprovalRequest {
        requires_human: false,
        id: approval_id,
        turn_id: text_field(params, "turnId"),
        item_id: text_field(params, "itemId"),
        title: approval_title(kind, command.is_some(), network_endpoint.is_some()).to_string(),
        reason: text_field(params, "reason"),
        detail: ApprovalDetail {
            command,
            cwd: text_field(params, "cwd"),
            network_endpoint,
            permissions,
            grant_root: text_field(params, "grantRoot"),
            environment: text_field(params, "environmentId"),
            tool: None,
        },
        decisions: kind.decisions(params),
    }
}

/// The response Codex expects for one decision.
///
/// Allowing a permission request returns the profile the request itself
/// carried: Codex asked for exactly that access, and the scope is the whole of
/// what "always" means to it.
pub(super) fn approval_response(
    kind: ApprovalKind,
    params: &Value,
    decision: ApprovalDecision,
) -> Option<Value> {
    match kind {
        ApprovalKind::McpToolCall => mcp_approval::response(params, decision),
        ApprovalKind::Permission => {
            let scope = match decision {
                ApprovalDecision::Allow => "turn",
                ApprovalDecision::AllowForSession => "session",
                ApprovalDecision::Deny => return Some(json!({ "permissions": {} })),
                // Codex's permission response has no way to end the turn.
                ApprovalDecision::DenyAndStop
                | ApprovalDecision::AllowAlways
                | ApprovalDecision::Cancel => return None,
            };
            let permissions = params
                .get("permissions")
                .filter(|value| value.is_object())?;
            Some(json!({ "permissions": permissions, "scope": scope }))
        }
        ApprovalKind::Command | ApprovalKind::FileChange => {
            let wire_decision = match decision {
                ApprovalDecision::Allow => "accept",
                ApprovalDecision::AllowForSession => "acceptForSession",
                ApprovalDecision::Deny => "decline",
                ApprovalDecision::DenyAndStop => "cancel",
                ApprovalDecision::AllowAlways | ApprovalDecision::Cancel => return None,
            };
            kind.decisions(params)
                .contains(&decision)
                .then(|| json!({ "decision": wire_decision }))
        }
    }
}

/// Which Codex approval contract is being answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ApprovalKind {
    Command,
    FileChange,
    Permission,
    McpToolCall,
}

impl ApprovalKind {
    /// The answers this request accepts.
    ///
    /// A command or file change advertises its own list, and Codex is trusted
    /// on that: a request that omits an answer will not accept it. A permission
    /// request carries no list, and Codex's response type has no way to stop a
    /// turn, so refusing it always lets the turn continue.
    fn decisions(self, params: &Value) -> Vec<ApprovalDecision> {
        if self == Self::McpToolCall {
            return mcp_approval::decisions(params);
        }
        if self == Self::Permission {
            return vec![
                ApprovalDecision::Allow,
                ApprovalDecision::AllowForSession,
                ApprovalDecision::Deny,
            ];
        }
        let Some(available) = params.get("availableDecisions").and_then(Value::as_array) else {
            return vec![
                ApprovalDecision::Allow,
                ApprovalDecision::AllowForSession,
                ApprovalDecision::Deny,
                ApprovalDecision::DenyAndStop,
            ];
        };
        available
            .iter()
            .filter_map(Value::as_str)
            .filter_map(|decision| match decision {
                "accept" => Some(ApprovalDecision::Allow),
                "acceptForSession" => Some(ApprovalDecision::AllowForSession),
                "decline" => Some(ApprovalDecision::Deny),
                "cancel" => Some(ApprovalDecision::DenyAndStop),
                // Codex also offers policy amendments, which propose a rule
                // rather than answer the question. Caffold has no surface for
                // composing one, so it does not offer half of it.
                _ => None,
            })
            .collect()
    }
}

fn approval_title(kind: ApprovalKind, has_command: bool, has_network: bool) -> &'static str {
    match kind {
        ApprovalKind::McpToolCall => "Tool approval requested",
        ApprovalKind::Permission => "Permission requested",
        ApprovalKind::FileChange => "File change requested",
        ApprovalKind::Command if has_network && !has_command => "Network access requested",
        ApprovalKind::Command => "Command approval requested",
    }
}

// Codex's status values and Caffold's agree today, because Caffold's vocabulary
// was drawn from the first agent it drove. Converting anyway is the point: what
// the browser is promised stops moving when Codex changes, and a second driver
// maps to Caffold's values rather than to Codex's.

impl From<ThreadStatus> for agent::ThreadStatus {
    fn from(status: ThreadStatus) -> Self {
        match status {
            ThreadStatus::NotLoaded => Self::NotLoaded,
            ThreadStatus::Idle => Self::Idle,
            ThreadStatus::SystemError => Self::SystemError,
            ThreadStatus::Active { active_flags } => Self::Active {
                active_flags: active_flags.into_iter().map(Into::into).collect(),
            },
        }
    }
}

impl From<ThreadActiveFlag> for agent::ThreadActiveFlag {
    fn from(flag: ThreadActiveFlag) -> Self {
        match flag {
            ThreadActiveFlag::WaitingOnApproval => Self::WaitingOnApproval,
            ThreadActiveFlag::WaitingOnUserInput => Self::WaitingOnUserInput,
        }
    }
}

impl From<TurnStatus> for agent::TurnStatus {
    fn from(status: TurnStatus) -> Self {
        match status {
            TurnStatus::Completed => Self::Completed,
            TurnStatus::Interrupted => Self::Interrupted,
            TurnStatus::Failed => Self::Failed,
            TurnStatus::InProgress => Self::InProgress,
        }
    }
}

/// What a tool was called with, unless Codex reports nothing.
fn tool_input(item: &Value) -> Option<Value> {
    item.get("arguments")
        .filter(|arguments| !arguments.is_null())
        .cloned()
}

/// What a web search was asked, and what it did with it: search, open a page,
/// or find text in one. Codex announces a search before it has a query, with
/// the query empty and no action yet.
fn web_search_input(item: &Value) -> Option<Value> {
    let input = ["query", "action"]
        .into_iter()
        .filter_map(|key| {
            let value = item.get(key)?;
            let unset = value.is_null() || value.as_str() == Some("");
            (!unset).then(|| (key.to_string(), value.clone()))
        })
        .collect::<serde_json::Map<_, _>>();
    (!input.is_empty()).then_some(Value::Object(input))
}

/// What an MCP tool returned: its content blocks, then its structured content,
/// or the error Codex reports when the tool returned nothing.
fn mcp_tool_result(item: &Value) -> Vec<ToolResultPart> {
    let Some(result) = item.get("result").filter(|result| !result.is_null()) else {
        return item
            .pointer("/error/message")
            .and_then(Value::as_str)
            .map(|message| vec![ToolResultPart::Text(message.to_string())])
            .unwrap_or_default();
    };
    let mut parts = result
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(tool_result_part)
        .collect::<Vec<_>>();
    if let Some(structured) = result
        .get("structuredContent")
        .filter(|structured| !structured.is_null())
    {
        parts.push(ToolResultPart::Json(structured.clone()));
    }
    parts
}

/// What a dynamic tool returned. A picture or a sound comes as a URL; one that
/// carries the bytes itself is a data URL, which names its kind up front.
fn dynamic_tool_result(item: &Value) -> Vec<ToolResultPart> {
    item.get("contentItems")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|content| {
            let kind = content.get("type").and_then(Value::as_str);
            if kind == Some("inputText")
                && let Some(text) = content.get("text").and_then(Value::as_str)
            {
                return ToolResultPart::Text(text.to_string());
            }
            let url = match kind {
                Some("inputImage") => content.get("imageUrl"),
                Some("inputAudio") => content.get("audioUrl"),
                _ => None,
            };
            match url
                .and_then(Value::as_str)
                .and_then(|url| url.strip_prefix("data:"))
            {
                Some(data) => ToolResultPart::Binary {
                    media_type: data
                        .split_once([';', ','])
                        .map(|(media_type, _)| media_type)
                        .filter(|media_type| !media_type.is_empty())
                        .map(str::to_string),
                },
                None => ToolResultPart::Json(content.clone()),
            }
        })
        .collect()
}

/// How long a sleep lasted, from the start and end times Codex recorded on it.
///
/// Its `durationMs` is the time asked for, which a sleep cut short by new
/// input did not last.
fn waited_ms(item: &Value) -> Option<u64> {
    let started = item.get("startedAtMs").and_then(Value::as_u64)?;
    let completed = item.get("completedAtMs").and_then(Value::as_u64)?;
    completed.checked_sub(started)
}

/// What to call work Caffold does not draw a surface for.
///
/// An item that names its tool is called by it, which is the useful thing to
/// show. The rest are activities rather than tools, and their Codex type name
/// would mean nothing to a reader, so each says what it is.
fn other_work_name(item: &Value, item_type: &str) -> String {
    if let Some(tool) = text_field(item, "tool") {
        return tool;
    }
    match item_type {
        "imageView" => "Viewing an image",
        "sleep" => "Waiting",
        "subAgentActivity" => "Working with a subagent",
        "hookPrompt" => "Running a hook",
        "enteredReviewMode" => "Entering review",
        "exitedReviewMode" => "Leaving review",
        other => other,
    }
    .to_string()
}

/// How Codex says a piece of work is going, when the item is a kind that has
/// work to report on.
///
/// `None` is not "unknown": it is Codex saying nothing, which is what it does
/// for messages, reasoning, and plans. The caller supplies what the notification
/// carrying the item implied instead.
fn activity_status(item: &Value) -> Option<ActivityStatus> {
    match item.get("status").and_then(Value::as_str)? {
        "inProgress" => Some(ActivityStatus::InProgress),
        "failed" => Some(ActivityStatus::Failed),
        "declined" => Some(ActivityStatus::Declined),
        "completed" => Some(ActivityStatus::Completed),
        // A status Codex added since. Reporting the work as finished would
        // claim an outcome; leaving it to the notification says only what
        // Caffold actually observed.
        _ => None,
    }
}

fn message_phase(item: &Value) -> Option<MessagePhase> {
    match item.get("phase").and_then(Value::as_str)? {
        "commentary" => Some(MessagePhase::Progress),
        // `final` predates `final_answer` and still arrives from older models.
        "final_answer" | "final" => Some(MessagePhase::Final),
        _ => None,
    }
}

/// An agent's message, read the same way in either shape Codex reports it.
fn assistant_message(text: String, phase: Option<MessagePhase>) -> ItemKind {
    let (text, suggested_prompts) = take_suggested_prompts(text);
    ItemKind::AssistantMessage {
        text: link_cited_files(text),
        phase,
        suggested_prompts,
    }
}

/// Where code sits in a message. Syntax written inside code is being shown
/// rather than used, so it stays as written.
fn code_ranges(markdown: &str) -> Vec<Range<usize>> {
    Parser::new_ext(markdown, Options::ENABLE_GFM)
        .into_offset_iter()
        .filter_map(|(event, range)| match event {
            Event::Code(_) | Event::Start(Tag::CodeBlock(_)) => Some(range),
            _ => None,
        })
        .collect()
}

/// A prompt's text, which Codex may have split across several entries.
fn user_message_text(item: &Value) -> String {
    content_entries(item)
        .filter_map(|entry| match entry.get("type").and_then(Value::as_str) {
            Some("text" | "input_text") => entry.get("text").and_then(Value::as_str),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// What a prompt carried, keeping only what the conversation can show.
///
/// Codex also accepts audio, skills, and file mentions in a prompt. Caffold
/// renders none of them, and listing them here without a surface would claim a
/// display it does not have.
fn message_content(item: &Value) -> Vec<MessageContent> {
    content_entries(item)
        .filter_map(|entry| {
            let text = |key| entry.get(key).and_then(Value::as_str).map(str::to_string);
            match entry.get("type").and_then(Value::as_str)? {
                "text" | "input_text" => Some(MessageContent::Text {
                    text: text("text")?,
                }),
                "image" => Some(MessageContent::Image { url: text("url")? }),
                "localImage" => Some(MessageContent::LocalImage {
                    path: text("path")?,
                }),
                _ => None,
            }
        })
        .collect()
}

/// Assistant text from the model's own output shape, which labels its parts
/// differently from a thread item's.
fn response_text(content: Option<&Value>) -> String {
    array(content)
        .filter_map(|entry| match entry.get("type").and_then(Value::as_str) {
            Some("output_text") => entry.get("text").and_then(Value::as_str),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn response_summary(summary: Option<&Value>) -> Vec<String> {
    array(summary)
        .filter_map(|entry| match entry.get("type").and_then(Value::as_str) {
            Some("summary_text") => entry.get("text").and_then(Value::as_str),
            _ => None,
        })
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

/// Reasoning bodies, which arrive as bare strings on some models and as
/// objects on others.
fn response_reasoning(content: Option<&Value>) -> Vec<String> {
    array(content)
        .filter_map(|entry| {
            entry.as_str().or_else(|| {
                entry
                    .get("text")
                    .and_then(Value::as_str)
                    .or_else(|| entry.get("content").and_then(Value::as_str))
            })
        })
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

fn content_entries(item: &Value) -> impl Iterator<Item = &Value> {
    item.get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
}

/// The paths a file change touched.
///
/// Codex sends the diff alongside each path. Caffold reviews changes from git,
/// which owns the working tree the agent actually wrote to, so the diff would
/// be a second and staler source of the same thing.
fn changed_paths(item: &Value) -> Vec<String> {
    item.get("changes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|change| {
            change
                .get("path")
                .and_then(Value::as_str)
                .or_else(|| change.as_str())
        })
        .map(str::to_string)
        .collect()
}

fn network_endpoint(context: Option<&Value>) -> Option<String> {
    let context = context?;
    let protocol = text_field(context, "protocol");
    let host = text_field(context, "host");
    match (protocol, host) {
        (Some(protocol), Some(host)) => Some(format!("{protocol}://{host}")),
        (Some(only), None) | (None, Some(only)) => Some(only),
        (None, None) => None,
    }
}

/// A Codex permission profile, written out for someone deciding on it.
fn permission_rows(profile: Option<&Value>) -> Vec<PermissionRow> {
    let Some(profile) = profile.filter(|profile| profile.is_object()) else {
        return Vec::new();
    };
    let mut rows = Vec::new();
    if let Some(network) = profile.get("network").filter(|value| value.is_object()) {
        let enabled = network.get("enabled").and_then(Value::as_bool) != Some(false);
        rows.push(PermissionRow {
            label: "Network".to_string(),
            value: if enabled {
                "Outbound access"
            } else {
                "Disabled"
            }
            .to_string(),
            verbatim: false,
        });
    }

    let Some(file_system) = profile.get("fileSystem").filter(|value| value.is_object()) else {
        return rows;
    };
    for entry in array(file_system.get("entries")) {
        rows.push(PermissionRow {
            label: format!("File system · {}", permission_access(entry.get("access"))),
            value: permission_path(entry.get("path")),
            verbatim: true,
        });
    }
    // Codex still sends flat read and write lists alongside `entries`, and its
    // own schema says they are on the way out. Reading both means a profile
    // stays fully described whichever form it arrives in.
    for (access, key) in [("Read", "read"), ("Write", "write")] {
        for path in array(file_system.get(key)) {
            rows.push(PermissionRow {
                label: format!("File system · {access}"),
                value: path.as_str().unwrap_or_default().to_string(),
                verbatim: true,
            });
        }
    }
    if let Some(depth) = file_system.get("globScanMaxDepth").and_then(Value::as_u64) {
        rows.push(PermissionRow {
            label: "Glob scan depth".to_string(),
            value: depth.to_string(),
            verbatim: false,
        });
    }
    rows
}

fn permission_access(access: Option<&Value>) -> &'static str {
    match access.and_then(Value::as_str) {
        Some("read") => "Read",
        Some("write") => "Write",
        Some("deny") => "Deny",
        _ => "Access",
    }
}

/// One path from a permission profile, however Codex expressed it.
fn permission_path(path: Option<&Value>) -> String {
    let Some(path) = path else {
        return "(path unavailable)".to_string();
    };
    match path.get("type").and_then(Value::as_str) {
        Some("path") => text_field(path, "path").unwrap_or_default(),
        Some("glob_pattern") => text_field(path, "pattern").unwrap_or_default(),
        Some("special") => {
            let value = path.get("value").unwrap_or(&Value::Null);
            let kind = text_field(value, "kind").unwrap_or_else(|| "special".to_string());
            match text_field(value, "subpath").or_else(|| text_field(value, "path")) {
                Some(detail) => format!("{kind}: {detail}"),
                None => kind,
            }
        }
        // A shape Codex added and this has not learned yet. Showing it raw is
        // worse than showing nothing only if it is hidden; a person approving
        // access should see that something is there.
        _ => path.to_string(),
    }
}

fn text_field(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(ToOwned::to_owned)
}

fn string_array(value: Option<&Value>) -> Vec<String> {
    array(value)
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

fn array(value: Option<&Value>) -> impl Iterator<Item = &Value> {
    value.and_then(Value::as_array).into_iter().flatten()
}

fn is_a_time(value: &u64) -> bool {
    *value > 0
}

/// The ways Codex can be allowed to work here, ready to show.
///
/// Two of the three share the workspace profile and differ by who reviews the
/// requests, so this is a composition of two settings rather than the profile
/// list passed on — and the wording is written here, because knowing what a
/// mode does to Codex is knowing Codex.
pub(crate) async fn codex_permission_modes(
    client: &CodexThreadClient,
    cwd: &str,
) -> Result<(String, Vec<PermissionModeOption>), CodexThreadError> {
    let (profiles, default_mode) = tokio::try_join!(
        client.list_permission_profiles(cwd, 100),
        client.default_permission_mode(cwd),
    )?;
    let allowed = |profile_id: &str| {
        profiles
            .iter()
            .find(|profile| profile.id == profile_id)
            .is_some_and(|profile| profile.allowed)
    };
    let workspace = allowed(CodexPermissionMode::AskForApproval.profile_id());
    let full_access = allowed(CodexPermissionMode::FullAccess.profile_id());

    Ok((
        codex_mode_id(default_mode),
        vec![
            codex_option(
                CodexPermissionMode::AskForApproval,
                "Ask for approval",
                "Work in the workspace and ask before crossing its boundary.",
                workspace,
                false,
            ),
            codex_option(
                CodexPermissionMode::ApproveForMe,
                "Approve for me",
                "Keep the workspace boundary and review eligible requests automatically.",
                workspace,
                false,
            ),
            codex_option(
                CodexPermissionMode::FullAccess,
                "Full access",
                "Run without sandbox restrictions or approval prompts.",
                full_access,
                true,
            ),
        ],
    ))
}

/// The models Codex offers, in Caffold's words.
///
/// A model reaches the interface as something to send back, something to show,
/// and what it can do. Codex says all of that and more — modalities,
/// personality, service tiers by name — and the parts that are Codex's own stay
/// with Codex rather than becoming a shape a second agent has to imitate.
pub(crate) async fn codex_models(
    client: &CodexThreadClient,
) -> Result<Vec<ModelOption>, CodexThreadError> {
    Ok(client
        .list_models(100)
        .await?
        .data
        .into_iter()
        .filter(|model| !model.hidden)
        .map(|model| ModelOption {
            model: model.model.clone(),
            display_name: model.display_name.clone(),
            description: (!model.description.is_empty()).then(|| model.description.clone()),
            is_default: model.is_default,
            reasoning: ModelReasoning::known(
                model
                    .supported_reasoning_efforts
                    .iter()
                    .filter_map(codex_reasoning_effort)
                    .map(str::to_string)
                    .collect(),
                codex_reasoning_effort(&model.default_reasoning_effort).map(str::to_string),
            ),
            speeds: model
                .service_tiers
                .iter()
                .map(|tier| SpeedOption {
                    id: tier.id.clone(),
                    name: tier.name.clone(),
                    description: (!tier.description.is_empty()).then(|| tier.description.clone()),
                })
                .collect(),
            // Codex resolves permissions from profiles and a reviewer setting,
            // which no model takes part in.
            supports_auto_mode: false,
        })
        .collect())
}

/// What Codex will accept for a turn.
///
/// Caffold names a model, a depth, and a speed; what each of those means to
/// Codex is worked out here — which model answers to that name, whether it
/// works at that depth, which service tier that speed is — so that choosing an
/// agent stays a question of which agent rather than of what its settings mean.
pub(crate) async fn codex_turn_options(
    client: &CodexThreadClient,
    options: &TurnOptions,
) -> Result<CodexTurnOptions, TurnRejected> {
    let model = bounded(options.model.as_deref(), 128).ok_or(TurnRejected::Model)?;
    let effort = bounded(options.effort.as_deref(), 32).ok_or(TurnRejected::Effort)?;
    let permission_mode = codex_permission_mode(options.permission_mode.as_deref());
    if model.is_none() && effort.is_none() && options.speed == NORMAL_SPEED {
        return Ok(CodexTurnOptions {
            model,
            effort,
            service_tier: Some(NORMAL_SERVICE_TIER_ID.to_string()),
            permission_mode,
        });
    }

    let models = client.list_models(100).await?.data;
    let selected = match model.as_deref() {
        Some(requested) => models
            .iter()
            .find(|candidate| candidate.model == requested || candidate.id == requested),
        None => models
            .iter()
            .find(|candidate| candidate.is_default)
            .or_else(|| models.first()),
    };
    let Some(selected) = selected else {
        return Err(if model.is_some() {
            TurnRejected::Model
        } else {
            TurnRejected::Effort
        });
    };
    if effort.as_deref().is_some_and(|requested| {
        !selected
            .supported_reasoning_efforts
            .iter()
            .filter_map(codex_reasoning_effort)
            .any(|supported| supported == requested)
    }) {
        return Err(TurnRejected::Effort);
    }

    // A speed the model does not offer is answered with its ordinary tier
    // rather than refused, and the caller is told which it got.
    let service_tier = selected
        .service_tiers
        .iter()
        .find(|tier| options.speed != NORMAL_SPEED && tier.id == options.speed)
        .map(|tier| tier.id.clone())
        .or_else(|| selected.default_service_tier.clone())
        .unwrap_or_else(|| NORMAL_SERVICE_TIER_ID.to_string());
    Ok(CodexTurnOptions {
        model,
        effort,
        service_tier: Some(service_tier),
        permission_mode,
    })
}

/// A permission mode Codex offered, read back.
///
/// An unreadable one falls to Codex's own default rather than being refused:
/// the mode came from a list Codex gave out, and a stale choice should not stop
/// a person from working.
pub(super) fn codex_permission_mode(mode: Option<&str>) -> Option<CodexPermissionMode> {
    let mode = mode?;
    if mode == REVIEWED_PERMISSION_MODE {
        // Caffold's reviewed mode is not one of Codex's. What it needs from
        // Codex is the profile that asks about the most, because the reviewer
        // can only answer what the agent actually asks: `ApproveForMe` keeps
        // the same workspace boundary but reviews eligible requests itself.
        return Some(CodexPermissionMode::AskForApproval);
    }
    serde_json::from_value(Value::String(mode.to_string())).ok()
}

fn codex_reasoning_effort(effort: &Value) -> Option<&str> {
    effort
        .as_str()
        .or_else(|| effort.get("value").and_then(Value::as_str))
        .or_else(|| effort.get("reasoningEffort").and_then(Value::as_str))
}

fn codex_option(
    mode: CodexPermissionMode,
    label: &str,
    description: &str,
    allowed: bool,
    dangerous: bool,
) -> PermissionModeOption {
    PermissionModeOption {
        mode: codex_mode_id(mode),
        label: label.to_string(),
        description: description.to_string(),
        allowed,
        unavailable_reason: (!allowed)
            .then(|| "The permission profile this needs is not allowed here.".to_string()),
        dangerous,
    }
}

/// The name a Codex mode travels under, which is the name it already had on the
/// wire before Caffold stopped naming modes for every agent at once.
pub(crate) fn codex_mode_id(mode: CodexPermissionMode) -> String {
    serde_json::to_value(mode)
        .ok()
        .and_then(|value| value.as_str().map(str::to_string))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reviewed_mode_runs_codex_under_the_profile_that_asks_the_most() {
        assert_eq!(
            codex_permission_mode(Some(REVIEWED_PERMISSION_MODE)),
            Some(CodexPermissionMode::AskForApproval)
        );
    }

    #[test]
    fn codexs_own_modes_are_carried_back_unchanged() {
        assert_eq!(
            codex_permission_mode(Some("approveForMe")),
            Some(CodexPermissionMode::ApproveForMe)
        );
        assert_eq!(codex_permission_mode(Some("nonsense")), None);
        assert_eq!(codex_permission_mode(None), None);
    }

    use crate::agent::SuggestedPrompt;
    use crate::agent::codex::protocol;
    use crate::agent::codex::{CodexThreadClient, MockCodexResponse};

    #[tokio::test]
    async fn turn_notifications_deliver_named_items_without_a_shared_items_view() {
        let client = CodexThreadClient::mock(vec![]);
        for view in ["full", "summary"] {
            let notification = protocol::decode_notification("turn/completed", json!({
                "threadId": "thread", "turn": {"id": "turn", "status": "completed", "itemsView": view,
                    "items": [{"id": "answer", "type": "agentMessage", "text": "Final answer", "phase": "final_answer"}]}
            })).unwrap();
            let reports = session_events(&notification, &client).await;
            assert_eq!(reports.len(), 2);
            assert!(
                matches!(&reports[0].kind, SessionEventKind::ItemChanged { turn_id, item, .. }
                if turn_id == "turn" && item.id == "answer" && matches!(&item.kind, ItemKind::AssistantMessage { text, .. } if text == "Final answer"))
            );
            assert!(
                matches!(&reports[1].kind, SessionEventKind::TurnEnded { turn } if turn.id == "turn")
            );
        }

        let notification = protocol::decode_notification("turn/completed", json!({
            "threadId": "thread", "turn": {"id": "turn", "status": "completed", "itemsView": "notLoaded", "items": []}
        })).unwrap();
        let reports = session_events(&notification, &client).await;
        assert_eq!(reports.len(), 1);
        assert!(matches!(
            &reports[0].kind,
            SessionEventKind::TurnEnded { .. }
        ));
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn a_token_count_also_says_how_full_the_context_is_when_codex_names_the_window() {
        let client = CodexThreadClient::mock(vec![]);
        let counted = |window: serde_json::Value| {
            protocol::decode_notification(
                "thread/tokenUsage/updated",
                json!({
                    "threadId": "thread", "turnId": "turn",
                    "tokenUsage": {
                        "total": token_count(2_667_566_652),
                        "last": token_count(50_676),
                        "modelContextWindow": window
                    }
                }),
            )
            .unwrap()
        };

        let reports = session_events(&counted(json!(258_400)), &client).await;
        assert_eq!(reports.len(), 2);
        assert!(matches!(
            &reports[0].kind,
            SessionEventKind::UsageReported { turn_id, .. } if turn_id == "turn"
        ));
        assert_eq!(
            reports[1],
            SessionEvent {
                thread_id: "thread".to_string(),
                kind: SessionEventKind::ContextReported {
                    context: ContextUsage {
                        used_tokens: 50_676,
                        window_tokens: 258_400,
                    },
                },
            }
        );

        let reports = session_events(&counted(json!(null)), &client).await;
        assert_eq!(reports.len(), 1);
        assert!(matches!(
            &reports[0].kind,
            SessionEventKind::UsageReported { .. }
        ));
    }

    #[tokio::test]
    async fn partial_history_is_rejected_at_codex_boundary_without_a_second_read() {
        for view in ["summary", "notLoaded"] {
            let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
                "thread/turns/list",
                json!({
                    "data": [{"id": "turn", "status": "completed", "itemsView": view, "items": []}], "nextCursor": "older"
                }),
            )]);
            let error = client
                .driver()
                .read_turns("thread", None, 8)
                .await
                .unwrap_err();
            assert!(error.to_string().contains("full history turn turn"));
            let requests = client.mock_requests().await;
            assert_eq!(requests.len(), 1);
            assert_eq!(requests[0].1["itemsView"], "full");
        }

        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/turns/list",
            json!({
                "data": [{"id": "turn", "status": "completed", "itemsView": "full", "items": []}]
            }),
        )]);
        assert!(
            client
                .driver()
                .read_turns("thread", None, 8)
                .await
                .unwrap()
                .turns[0]
                .items
                .is_empty()
        );
    }

    fn codex_client(responses: Vec<MockCodexResponse>) -> CodexThreadClient {
        CodexThreadClient::mock(responses)
    }

    /// Two models Codex could report, differing in the depths they work at.
    fn model_list() -> Value {
        json!({
            "data": [
                {
                    "id": "gpt-5.6-sol",
                    "model": "gpt-5.6-sol",
                    "displayName": "GPT-5.6-Sol",
                    "description": "Latest frontier agentic coding model.",
                    "hidden": false,
                    "supportedReasoningEfforts": [
                        { "reasoningEffort": "low", "description": "Fast" },
                        { "reasoningEffort": "xhigh", "description": "Deep" }
                    ],
                    "defaultReasoningEffort": "low",
                    "serviceTiers": [
                        { "id": "priority", "name": "Fast", "description": "Faster" },
                        { "id": "ultrafast", "name": "Ultrafast", "description": "Fastest" }
                    ],
                    "defaultServiceTier": null,
                    "inputModalities": ["text"],
                    "supportsPersonality": false,
                    "isDefault": true
                },
                {
                    "id": "gpt-5.6-luna",
                    "model": "gpt-5.6-luna",
                    "displayName": "GPT-5.6-Luna",
                    "description": "General purpose model.",
                    "hidden": false,
                    "supportedReasoningEfforts": [{ "reasoningEffort": "max", "description": "Deepest" }],
                    "defaultReasoningEffort": "max",
                    "serviceTiers": [],
                    "defaultServiceTier": null,
                    "inputModalities": ["text"],
                    "supportsPersonality": true,
                    "isDefault": false
                }
            ],
            "nextCursor": null
        })
    }

    async fn read_options(
        responses: usize,
        options: TurnOptions,
    ) -> Result<CodexTurnOptions, TurnRejected> {
        let client = codex_client(
            (0..responses)
                .map(|_| MockCodexResponse::ok("model/list", model_list()))
                .collect(),
        );
        codex_turn_options(&client, &options).await
    }

    #[tokio::test]
    async fn a_depth_the_chosen_model_works_at_is_accepted() {
        let read = read_options(
            1,
            TurnOptions {
                model: Some("gpt-5.6-sol".to_string()),
                effort: Some("xhigh".to_string()),
                speed: NORMAL_SPEED.to_string(),
                permission_mode: Some("askForApproval".to_string()),
            },
        )
        .await
        .expect("the agent works at that depth");

        assert_eq!(read.model.as_deref(), Some("gpt-5.6-sol"));
        assert_eq!(read.effort.as_deref(), Some("xhigh"));
        assert_eq!(
            read.permission_mode,
            Some(CodexPermissionMode::AskForApproval)
        );
    }

    #[tokio::test]
    async fn a_depth_the_chosen_model_does_not_work_at_is_refused() {
        // The depths belong to the model, not to the agent, so this cannot be
        // decided without asking which model was chosen.
        let refused = read_options(
            1,
            TurnOptions {
                model: Some("gpt-5.6-luna".to_string()),
                effort: Some("xhigh".to_string()),
                speed: NORMAL_SPEED.to_string(),
                permission_mode: None,
            },
        )
        .await
        .expect_err("that model does not work at that depth");

        assert!(matches!(refused, TurnRejected::Effort));
    }

    #[tokio::test]
    async fn a_model_the_agent_does_not_offer_is_refused() {
        let refused = read_options(
            1,
            TurnOptions {
                model: Some("gpt-imaginary".to_string()),
                effort: None,
                speed: NORMAL_SPEED.to_string(),
                permission_mode: None,
            },
        )
        .await
        .expect_err("no such model");

        assert!(matches!(refused, TurnRejected::Model));
    }

    #[tokio::test]
    async fn a_speed_runs_at_the_tier_of_that_name_or_the_normal_one_when_the_model_has_none() {
        // Asking for a speed a model does not offer is answered with its
        // ordinary tier rather than refused, and the caller is told which it
        // got so the interface can stop offering what did not happen.
        for (model, speed, tier) in [
            ("gpt-5.6-sol", "priority", "priority"),
            ("gpt-5.6-sol", "ultrafast", "ultrafast"),
            ("gpt-5.6-sol", NORMAL_SPEED, "default"),
            ("gpt-5.6-luna", "priority", "default"),
            ("gpt-5.6-sol", "flex", "default"),
        ] {
            let read = read_options(
                1,
                TurnOptions {
                    model: Some(model.to_string()),
                    effort: None,
                    speed: speed.to_string(),
                    permission_mode: None,
                },
            )
            .await
            .expect("a speed never stops a turn");
            assert_eq!(
                read.service_tier.as_deref(),
                Some(tier),
                "{model} at {speed}"
            );
        }
    }

    #[tokio::test]
    async fn nothing_chosen_asks_the_agent_nothing() {
        // Reading the model list costs a round trip in front of the person
        // waiting, and there is nothing to check when they chose nothing.
        let client = codex_client(Vec::new());

        let read = codex_turn_options(&client, &TurnOptions::default())
            .await
            .expect("no choice is a valid choice");

        assert!(client.mock_requests().await.is_empty());
        assert_eq!(read.service_tier.as_deref(), Some("default"));
    }

    #[tokio::test]
    async fn a_choice_that_never_came_from_the_agent_is_refused() {
        // Nothing the agent offered is this long or carries control characters,
        // so it did not come from a list the agent gave out.
        let long = read_options(
            0,
            TurnOptions {
                model: Some("m".repeat(129)),
                effort: None,
                speed: NORMAL_SPEED.to_string(),
                permission_mode: None,
            },
        )
        .await
        .expect_err("no model is named that");
        assert!(matches!(long, TurnRejected::Model));

        let control = read_options(
            0,
            TurnOptions {
                model: None,
                effort: Some("hi\u{7}gh".to_string()),
                speed: NORMAL_SPEED.to_string(),
                permission_mode: None,
            },
        )
        .await
        .expect_err("no depth is named that");
        assert!(matches!(control, TurnRejected::Effort));
    }

    #[tokio::test]
    async fn a_permission_mode_the_agent_no_longer_offers_falls_to_its_default() {
        // The mode came from a list the agent gave out. A stale one should not
        // stop a person from working, so Codex's own default stands in.
        let read = read_options(
            0,
            TurnOptions {
                model: None,
                effort: None,
                speed: NORMAL_SPEED.to_string(),
                permission_mode: Some("acceptEdits".to_string()),
            },
        )
        .await
        .expect("a stale mode still starts a turn");

        assert_eq!(read.permission_mode, None);
    }

    /// Every item type in the Codex v2 schema, so that adding a surface for one
    /// is a deliberate change here rather than a silent reclassification.
    const EVERY_ITEM_TYPE: [&str; 18] = [
        "userMessage",
        "hookPrompt",
        "agentMessage",
        "plan",
        "reasoning",
        "commandExecution",
        "fileChange",
        "mcpToolCall",
        "dynamicToolCall",
        "collabAgentToolCall",
        "subAgentActivity",
        "webSearch",
        "imageView",
        "sleep",
        "imageGeneration",
        "enteredReviewMode",
        "exitedReviewMode",
        "contextCompaction",
    ];

    #[test]
    fn every_codex_item_becomes_something_the_conversation_can_show() {
        // The conversation loses nothing to an item type it has no surface for.
        // That is what lets app-server grow its item union without Caffold
        // silently dropping the work an agent did.
        for item_type in EVERY_ITEM_TYPE {
            let item = json!({ "type": item_type, "id": "item_1" });

            let decoded = conversation_item(&item, ActivityStatus::Completed)
                .unwrap_or_else(|| panic!("{item_type} produced no conversation item"));

            assert_eq!(decoded.id, "item_1");
        }
    }

    #[test]
    fn an_item_type_codex_adds_later_arrives_as_other_work() {
        let item = json!({ "type": "somethingNew", "id": "item_1", "tool": "inspector" });

        let decoded = conversation_item(&item, ActivityStatus::InProgress)
            .expect("an unknown item is still an item");

        assert_eq!(
            decoded.kind,
            ItemKind::OtherWork {
                name: "inspector".to_string()
            }
        );
        // Codex says nothing about this item's own progress, so the item is as
        // far along as the notification that carried it.
        assert_eq!(decoded.status, ActivityStatus::InProgress);
    }

    #[test]
    fn work_that_is_not_a_tool_call_keeps_only_a_name() {
        let item = json!({ "type": "subAgentActivity", "id": "item_1" });

        let decoded = conversation_item(&item, ActivityStatus::Completed).unwrap();

        assert_eq!(
            decoded.kind,
            ItemKind::OtherWork {
                name: "Working with a subagent".to_string()
            }
        );
    }

    #[test]
    fn an_mcp_tool_call_carries_its_server_input_and_result() {
        let item = json!({
            "type": "mcpToolCall",
            "id": "item_1",
            "server": "caffold",
            "tool": "list_notes",
            "status": "completed",
            "arguments": { "directoryId": "d-1" },
            "result": {
                "content": [
                    { "type": "text", "text": "{\"notes\":[]}" },
                    { "type": "image", "data": "iVBOR", "mimeType": "image/png" }
                ],
                "structuredContent": { "notes": [] }
            },
            "durationMs": 42
        });

        let decoded = conversation_item(&item, ActivityStatus::InProgress).unwrap();

        assert_eq!(decoded.status, ActivityStatus::Completed);
        assert_eq!(
            decoded.kind,
            ItemKind::ToolCall(ToolCall {
                name: "list_notes".to_string(),
                server: Some("caffold".to_string()),
                input: Some(json!({ "directoryId": "d-1" })),
                result: vec![
                    ToolResultPart::Text("{\"notes\":[]}".to_string()),
                    ToolResultPart::Binary {
                        media_type: Some("image/png".to_string())
                    },
                    ToolResultPart::Json(json!({ "notes": [] })),
                ],
                duration_ms: Some(42),
                image_path: None,
            })
        );
    }

    #[test]
    fn a_failed_mcp_tool_call_says_why() {
        let item = json!({
            "type": "mcpToolCall",
            "id": "item_1",
            "server": "caffold",
            "tool": "read_note",
            "status": "failed",
            "arguments": {},
            "error": { "message": "No such Note." }
        });

        let ItemKind::ToolCall(call) = conversation_item(&item, ActivityStatus::Completed)
            .unwrap()
            .kind
        else {
            panic!("an MCP call is a tool call");
        };

        assert_eq!(
            call.result,
            vec![ToolResultPart::Text("No such Note.".to_string())]
        );
    }

    #[test]
    fn a_running_mcp_tool_call_has_its_input_and_no_result_yet() {
        let item = json!({
            "type": "mcpToolCall",
            "id": "item_1",
            "server": "caffold",
            "tool": "read_note",
            "status": "inProgress",
            "arguments": { "noteId": "n-1" },
            "result": null
        });

        let ItemKind::ToolCall(call) = conversation_item(&item, ActivityStatus::InProgress)
            .unwrap()
            .kind
        else {
            panic!("an MCP call is a tool call");
        };

        assert_eq!(call.input, Some(json!({ "noteId": "n-1" })));
        assert!(call.result.is_empty());
        assert_eq!(call.duration_ms, None);
    }

    #[test]
    fn a_dynamic_tool_call_keeps_text_and_the_kind_of_what_it_returned() {
        let item = json!({
            "type": "dynamicToolCall",
            "id": "item_1",
            "tool": "rename_current_thread",
            "status": "completed",
            "arguments": { "name": "Fix the build" },
            "contentItems": [
                { "type": "inputText", "text": "Renamed." },
                { "type": "inputImage", "imageUrl": "data:image/png;base64,iVBOR" },
                { "type": "inputImage", "imageUrl": "https://example.com/a.png" }
            ],
            "durationMs": 7
        });

        let ItemKind::ToolCall(call) = conversation_item(&item, ActivityStatus::Completed)
            .unwrap()
            .kind
        else {
            panic!("a dynamic tool call is a tool call");
        };

        assert_eq!(call.name, "rename_current_thread");
        assert_eq!(call.server, None);
        assert_eq!(call.input, Some(json!({ "name": "Fix the build" })));
        assert_eq!(
            call.result,
            vec![
                ToolResultPart::Text("Renamed.".to_string()),
                ToolResultPart::Binary {
                    media_type: Some("image/png".to_string())
                },
                ToolResultPart::Json(
                    json!({ "type": "inputImage", "imageUrl": "https://example.com/a.png" })
                ),
            ]
        );
        assert_eq!(call.duration_ms, Some(7));
    }

    // A web search as codex-cli 0.172.0 announces it, before it has a query.
    const WEB_SEARCH_STARTED: &str = r#"{
        "type": "webSearch",
        "id": "exec-de14400c-3073-429d-a1fe-1b3d6916574c",
        "query": "",
        "action": null,
        "results": null,
        "startedAtMs": 1796966349451,
        "completedAtMs": null
    }"#;

    // The same search finished, as both item/completed and thread/turns/list
    // report it, cut to two of its results.
    const WEB_SEARCH_FINISHED: &str = r##"{
        "type": "webSearch",
        "id": "exec-de14400c-3073-429d-a1fe-1b3d6916574c",
        "query": "Playwright release notes official documentation",
        "action": {
            "type": "search",
            "query": "Playwright release notes official documentation",
            "queries": null
        },
        "results": [
            {
                "type": "text_result",
                "domain": "playwright.dev",
                "ref_id": "turn0search0",
                "snippet": "# Release notes ... This is useful fo",
                "title": "Release notes | Playwright",
                "url": "https://playwright.dev/docs/release-notes"
            },
            {
                "type": "text_result",
                "domain": "www.npmjs.com",
                "ref_id": "turn0search1",
                "snippet": "Playwright is also available for Python, .",
                "title": "playwright - npm",
                "url": "https://www.npmjs.com/package/playwright?activeTab=versions"
            }
        ],
        "startedAtMs": 1796966349451,
        "completedAtMs": 1796966351368
    }"##;

    #[tokio::test]
    async fn a_web_search_is_a_tool_call_with_its_query_and_results_live_and_in_history() {
        let started: Value = serde_json::from_str(WEB_SEARCH_STARTED).unwrap();
        let finished: Value = serde_json::from_str(WEB_SEARCH_FINISHED).unwrap();
        let live = |method: &'static str, item: Value| async move {
            let params = json!({
                "threadId": "thread_1", "turnId": "turn_1",
                "startedAtMs": 1796966349451_u64, "completedAtMs": 1796966351368_u64,
                "item": item,
            });
            match reported(method, params).await.map(|event| event.kind) {
                Some(SessionEventKind::ItemChanged { item, .. }) => item,
                other => panic!("{method} reported {other:?}"),
            }
        };

        let running = live("item/started", started).await;
        assert_eq!(running.status, ActivityStatus::InProgress);
        assert_eq!(
            running.kind,
            ItemKind::ToolCall(ToolCall {
                name: "web_search".to_string(),
                server: None,
                input: None,
                result: Vec::new(),
                duration_ms: None,
                image_path: None,
            })
        );

        let done = live("item/completed", finished.clone()).await;
        assert_eq!(done.id, "exec-de14400c-3073-429d-a1fe-1b3d6916574c");
        assert_eq!(done.status, ActivityStatus::Completed);
        assert_eq!(
            done.kind,
            ItemKind::ToolCall(ToolCall {
                name: "web_search".to_string(),
                server: None,
                input: Some(json!({
                    "query": finished["query"],
                    "action": finished["action"],
                })),
                result: vec![
                    ToolResultPart::Json(finished["results"][0].clone()),
                    ToolResultPart::Json(finished["results"][1].clone()),
                ],
                duration_ms: None,
                image_path: None,
            })
        );

        let wire: CodexTurn = serde_json::from_value(json!({
            "id": "turn_1", "status": "completed", "items": [finished],
        }))
        .unwrap();
        assert_eq!(Turn::from(&wire).items, vec![done]);
    }

    #[test]
    fn a_web_search_keeps_whichever_action_codex_reports() {
        for (item, input) in [
            (
                r#"{
                    "type": "webSearch", "id": "exec-0bcebb0b", "query": "'Cargo'",
                    "action": { "type": "findInPage", "url": null, "pattern": "Cargo" },
                    "results": []
                }"#,
                r#"{
                    "query": "'Cargo'",
                    "action": { "type": "findInPage", "url": null, "pattern": "Cargo" }
                }"#,
            ),
            (
                r#"{
                    "type": "webSearch", "id": "exec-5d1e", "query": "",
                    "action": { "type": "openPage", "url": "https://blog.rust-lang.org/" },
                    "results": null
                }"#,
                r#"{
                    "action": { "type": "openPage", "url": "https://blog.rust-lang.org/" }
                }"#,
            ),
        ] {
            let item: Value = serde_json::from_str(item).unwrap();

            let ItemKind::ToolCall(call) = conversation_item(&item, ActivityStatus::Completed)
                .unwrap()
                .kind
            else {
                panic!("a web search is a tool call");
            };

            assert_eq!(call.input, Some(serde_json::from_str(input).unwrap()));
            assert!(call.result.is_empty());
        }
    }

    #[tokio::test]
    async fn an_image_view_is_a_tool_call_naming_the_image_live_and_in_history() {
        let started: Value = serde_json::from_str(
            r#"{"type":"imageView","id":"exec-04a60da9-213d-4c07-b451-bbda9cadb462","path":"/tmp/caffold-imageview.0tZHri/cwd/red.png","startedAtMs":1797394175632,"completedAtMs":null}"#,
        )
        .unwrap();
        let finished: Value = serde_json::from_str(
            r#"{"type":"imageView","id":"exec-04a60da9-213d-4c07-b451-bbda9cadb462","path":"/tmp/caffold-imageview.0tZHri/cwd/red.png","startedAtMs":1797394175632,"completedAtMs":1797394175634}"#,
        )
        .unwrap();
        let live = |method: &'static str, item: Value| async move {
            let params = json!({
                "threadId": "thread_1", "turnId": "turn_1",
                "startedAtMs": 1797394175632_u64, "completedAtMs": 1797394175634_u64,
                "item": item,
            });
            match reported(method, params).await.map(|event| event.kind) {
                Some(SessionEventKind::ItemChanged { item, .. }) => item,
                other => panic!("{method} reported {other:?}"),
            }
        };
        let viewing = ItemKind::ToolCall(ToolCall {
            name: "view_image".to_string(),
            server: None,
            input: Some(json!({ "path": "/tmp/caffold-imageview.0tZHri/cwd/red.png" })),
            result: Vec::new(),
            duration_ms: None,
            image_path: Some("/tmp/caffold-imageview.0tZHri/cwd/red.png".to_string()),
        });

        let running = live("item/started", started).await;
        assert_eq!(running.status, ActivityStatus::InProgress);
        assert_eq!(running.kind, viewing);

        let done = live("item/completed", finished.clone()).await;
        assert_eq!(done.id, "exec-04a60da9-213d-4c07-b451-bbda9cadb462");
        assert_eq!(done.status, ActivityStatus::Completed);
        assert_eq!(done.kind, viewing);

        let wire: CodexTurn = serde_json::from_value(json!({
            "id": "turn_1", "status": "completed", "items": [finished],
        }))
        .unwrap();
        assert_eq!(Turn::from(&wire).items, vec![done]);
    }

    #[test]
    fn an_image_view_without_a_path_is_other_work() {
        let item = json!({ "type": "imageView", "id": "exec-1" });

        let decoded = conversation_item(&item, ActivityStatus::Completed).unwrap();

        assert_eq!(
            decoded.kind,
            ItemKind::OtherWork {
                name: "Viewing an image".to_string()
            }
        );
    }

    #[test]
    fn a_context_compaction_runs_from_its_start_to_its_end() {
        // Codex says nothing about a compaction but its identity, so the item is
        // as far along as the notification that carried it.
        let item = json!({ "type": "contextCompaction", "id": "item_7" });

        for reported in [ActivityStatus::InProgress, ActivityStatus::Completed] {
            let decoded = conversation_item(&item, reported).unwrap();

            assert_eq!(decoded.id, "item_7");
            assert_eq!(decoded.kind, ItemKind::ContextCompaction);
            assert_eq!(decoded.status, reported);
        }
    }

    #[test]
    fn a_sleep_waits_for_the_time_it_asked_while_it_runs() {
        let item: Value = serde_json::from_str(
            r#"{"type":"sleep","id":"call_03cd86205afb48d59fb9e96001aee979","durationMs":30000,"startedAtMs":1797340372653,"completedAtMs":null}"#,
        )
        .unwrap();

        let decoded = conversation_item(&item, ActivityStatus::InProgress).unwrap();

        assert_eq!(decoded.status, ActivityStatus::InProgress);
        assert_eq!(
            decoded.kind,
            ItemKind::Wait {
                requested_ms: 30_000,
                waited_ms: None,
            }
        );
    }

    #[test]
    fn a_sleep_cut_short_by_new_input_lasts_less_than_it_asked() {
        // Codex keeps the time asked for when new input ends a sleep early. Only
        // the start and end times it recorded say how long the sleep lasted.
        let item: Value = serde_json::from_str(
            r#"{"type":"sleep","id":"call_5ff5bc3855714b78916b3ad68c364db5","durationMs":20000,"startedAtMs":1797167804321,"completedAtMs":1797167820044}"#,
        )
        .unwrap();

        let decoded = conversation_item(&item, ActivityStatus::Completed).unwrap();

        assert_eq!(decoded.status, ActivityStatus::Completed);
        assert_eq!(
            decoded.kind,
            ItemKind::Wait {
                requested_ms: 20_000,
                waited_ms: Some(15_723),
            }
        );
    }

    #[test]
    fn a_sleep_without_usable_times_has_no_measured_wait() {
        // History from before Codex recorded item times, and a recorded end that
        // precedes its start.
        let untimed = r#"{"type":"sleep","id":"call_5ShhA0Qnqp7V6fStktsdtVqV","durationMs":30000}"#;
        let reversed = r#"{"type":"sleep","id":"call_1","durationMs":30000,"startedAtMs":1797167820044,"completedAtMs":1797167804321}"#;

        for item in [untimed, reversed] {
            let item: Value = serde_json::from_str(item).unwrap();

            let decoded = conversation_item(&item, ActivityStatus::Completed).unwrap();

            assert_eq!(
                decoded.kind,
                ItemKind::Wait {
                    requested_ms: 30_000,
                    waited_ms: None,
                }
            );
        }
    }

    #[test]
    fn a_sleep_without_the_time_it_asked_is_other_work() {
        let item = json!({ "type": "sleep", "id": "call_1" });

        let decoded = conversation_item(&item, ActivityStatus::Completed).unwrap();

        assert_eq!(
            decoded.kind,
            ItemKind::OtherWork {
                name: "Waiting".to_string()
            }
        );
    }

    #[test]
    fn an_item_without_an_identity_is_not_an_item() {
        // Every item Caffold shows has to be addressable, because a live update
        // and a later read of the same work merge by that identity.
        let complete = ActivityStatus::Completed;
        assert!(conversation_item(&json!({ "type": "agentMessage" }), complete).is_none());
        assert!(conversation_item(&json!({ "id": "item_1" }), complete).is_none());
        assert!(
            conversation_item(&json!({ "type": "agentMessage", "id": " " }), complete).is_none()
        );
    }

    #[test]
    fn a_declined_command_is_finished_rather_than_running() {
        let item = json!({
            "type": "commandExecution",
            "id": "item_1",
            "command": "rm -rf /",
            "status": "declined",
        });

        let decoded = conversation_item(&item, ActivityStatus::Completed).expect("a command item");

        assert!(matches!(decoded.kind, ItemKind::CommandExecution(_)));
        assert_eq!(decoded.status, ActivityStatus::Declined);
    }

    #[test]
    fn an_answer_reads_the_same_in_both_shapes_it_arrives_in() {
        // Codex reports a finished answer as a thread item and again in the
        // model's own output shape, under one id. Reading only one would flip
        // the answer between the two reports.
        let text = concat!(
            r#"Read :codex-file-citation{path="/abs/path/source.pdf" purpose="source"}."#,
            "\n\n",
            r#"- :codex-followup[Compare]{prompt="Compare it with the earlier report."}"#,
        );
        let thread_item = json!({ "id": "item_1", "type": "agentMessage", "text": text });
        let model_output = json!({
            "id": "item_1",
            "type": "message",
            "role": "assistant",
            "content": [{ "type": "output_text", "text": text }]
        });
        let read = ItemKind::AssistantMessage {
            text: "Read [source.pdf](/abs/path/source.pdf).".to_string(),
            phase: None,
            suggested_prompts: vec![SuggestedPrompt {
                label: "Compare".to_string(),
                prompt: "Compare it with the earlier report.".to_string(),
            }],
        };

        let thread_item = conversation_item(&thread_item, ActivityStatus::Completed).unwrap();
        assert_eq!(thread_item.kind, read);
        assert_eq!(response_item(&model_output).unwrap().kind, read);
    }

    #[test]
    fn a_prompt_keeps_its_text_and_its_images_separately() {
        let item = json!({
            "type": "userMessage",
            "id": "item_1",
            "content": [
                { "type": "text", "text": "look at this" },
                { "type": "image", "url": "data:image/png;base64,AAA" },
                { "type": "localImage", "path": "/tmp/shot.png" },
                { "type": "mention", "name": "notes", "path": "/notes.md" },
            ],
        });

        let ItemKind::UserMessage { text, content } =
            conversation_item(&item, ActivityStatus::Completed)
                .expect("a user message")
                .kind
        else {
            panic!("a user message item is a user message");
        };
        assert_eq!(text, "look at this");
        assert_eq!(
            content,
            vec![
                MessageContent::Text {
                    text: "look at this".to_string()
                },
                MessageContent::Image {
                    url: "data:image/png;base64,AAA".to_string()
                },
                MessageContent::LocalImage {
                    path: "/tmp/shot.png".to_string()
                },
            ]
        );
    }

    #[test]
    fn a_prompt_keeps_its_client_identity_across_item_projections() {
        let live = conversation_item(
            &json!({
                "type": "userMessage",
                "id": "01a03716-fcdb-7170-858b-f22699bc5a4f",
                "clientId": "message_1",
                "content": [{ "type": "text", "text": "Inspect this" }],
            }),
            ActivityStatus::Completed,
        )
        .expect("the live prompt is an item");
        let history = conversation_item(
            &json!({
                "type": "userMessage",
                "id": "item-256",
                "clientId": "message_1",
                "content": [{ "type": "text", "text": "Inspect this" }],
            }),
            ActivityStatus::Completed,
        )
        .expect("the historical prompt is an item");

        assert_eq!(live.id, "message_1");
        assert_eq!(history.id, live.id);
    }

    #[test]
    fn a_prompt_without_a_client_identity_keeps_its_provider_identity() {
        let live = conversation_item(
            &json!({
                "type": "userMessage",
                "id": "01a03716-fcdb-7170-858b-f22699bc5a4f",
                "clientId": null,
            }),
            ActivityStatus::Completed,
        )
        .expect("a legacy live prompt");
        let history = conversation_item(
            &json!({ "type": "userMessage", "id": "item-256" }),
            ActivityStatus::Completed,
        )
        .expect("a legacy historical prompt");

        assert_eq!(live.id, "01a03716-fcdb-7170-858b-f22699bc5a4f");
        assert_eq!(history.id, "item-256");
    }

    #[test]
    fn a_file_change_carries_paths_without_their_diffs() {
        let item = json!({
            "type": "fileChange",
            "id": "item_1",
            "status": "completed",
            "changes": [
                { "path": "src/main.rs", "kind": { "type": "update" }, "diff": "@@ -1 +1 @@" },
                { "path": "README.md", "kind": { "type": "add" }, "diff": "@@ -0,0 +1 @@" },
            ],
        });

        let ItemKind::FileChange { paths } = conversation_item(&item, ActivityStatus::Completed)
            .expect("a file change")
            .kind
        else {
            panic!("a file change item is a file change");
        };
        assert_eq!(paths, vec!["src/main.rs", "README.md"]);
    }

    #[test]
    fn a_permission_profile_becomes_rows_a_person_can_check() {
        let params = json!({
            "turnId": "turn_1",
            "itemId": "item_1",
            "permissions": {
                "network": { "enabled": false },
                "fileSystem": {
                    "entries": [
                        { "access": "write", "path": { "type": "path", "path": "/work" } },
                        { "access": "read", "path": { "type": "glob_pattern", "pattern": "**/*.rs" } },
                        { "access": "deny", "path": { "type": "special", "value": { "kind": "home", "subpath": ".ssh" } } },
                    ],
                    "read": ["/etc/hosts"],
                    "globScanMaxDepth": 4,
                },
            },
        });

        let request = approval_request("approval_1".to_string(), ApprovalKind::Permission, &params);

        let rows = request
            .detail
            .permissions
            .iter()
            .map(|row| (row.label.as_str(), row.value.as_str()))
            .collect::<Vec<_>>();
        assert_eq!(
            rows,
            vec![
                ("Network", "Disabled"),
                ("File system · Write", "/work"),
                ("File system · Read", "**/*.rs"),
                ("File system · Deny", "home: .ssh"),
                ("File system · Read", "/etc/hosts"),
                ("Glob scan depth", "4"),
            ]
        );
    }

    #[test]
    fn a_command_request_offers_only_what_codex_accepts() {
        let params = json!({
            "turnId": "turn_1",
            "command": "cargo test",
            "availableDecisions": ["accept", "decline"],
        });

        let request = approval_request("approval_1".to_string(), ApprovalKind::Command, &params);

        assert_eq!(
            request.decisions,
            vec![ApprovalDecision::Allow, ApprovalDecision::Deny]
        );
        assert_eq!(request.title, "Command approval requested");
    }

    #[test]
    fn a_network_request_without_a_command_says_so() {
        let params = json!({
            "turnId": "turn_1",
            "networkApprovalContext": { "protocol": "https", "host": "example.com" },
        });

        let request = approval_request("approval_1".to_string(), ApprovalKind::Command, &params);

        assert_eq!(request.title, "Network access requested");
        assert_eq!(
            request.detail.network_endpoint.as_deref(),
            Some("https://example.com")
        );
    }

    #[test]
    fn allowing_a_permission_returns_the_profile_codex_asked_for() {
        // Caffold never composes a grant. Saying yes always means yes to what
        // was requested, so the agent's own permission model stays intact.
        let permissions = json!({ "fileSystem": { "read": ["/work"] } });
        let params = json!({ "permissions": permissions });

        let once = approval_response(ApprovalKind::Permission, &params, ApprovalDecision::Allow);
        let session = approval_response(
            ApprovalKind::Permission,
            &params,
            ApprovalDecision::AllowForSession,
        );

        assert_eq!(
            once,
            Some(json!({ "permissions": permissions, "scope": "turn" }))
        );
        assert_eq!(
            session,
            Some(json!({ "permissions": permissions, "scope": "session" }))
        );
    }

    #[test]
    fn every_decision_reaches_codex_as_one_of_its_own() {
        let params = json!({});
        let expected = [
            (ApprovalDecision::Allow, "accept"),
            (ApprovalDecision::AllowForSession, "acceptForSession"),
            (ApprovalDecision::Deny, "decline"),
            (ApprovalDecision::DenyAndStop, "cancel"),
        ];

        for (decision, codex_decision) in expected {
            let response = approval_response(ApprovalKind::Command, &params, decision);

            assert_eq!(response, Some(json!({ "decision": codex_decision })));
        }
    }

    /// Every Codex status, so a variant added to one side without the other
    /// fails here rather than reaching a browser that cannot read it.
    fn every_thread_status() -> [ThreadStatus; 6] {
        [
            ThreadStatus::NotLoaded,
            ThreadStatus::Idle,
            ThreadStatus::SystemError,
            ThreadStatus::Active {
                active_flags: Vec::new(),
            },
            ThreadStatus::Active {
                active_flags: vec![ThreadActiveFlag::WaitingOnApproval],
            },
            ThreadStatus::Active {
                active_flags: vec![ThreadActiveFlag::WaitingOnUserInput],
            },
        ]
    }

    const EVERY_TURN_STATUS: [TurnStatus; 4] = [
        TurnStatus::Completed,
        TurnStatus::Interrupted,
        TurnStatus::Failed,
        TurnStatus::InProgress,
    ];

    #[test]
    fn a_converted_thread_status_reaches_the_browser_unchanged() {
        // The browser reads this value, so moving ownership of the type must not
        // move the value. Comparing the serialized forms is the check, since
        // that is what actually crosses.
        for status in every_thread_status() {
            let expected = serde_json::to_value(&status).expect("encode Codex status");
            let converted =
                serde_json::to_value(agent::ThreadStatus::from(status.clone())).expect("encode");

            assert_eq!(converted, expected, "{status:?} changed on the wire");
        }
    }

    #[test]
    fn a_codex_thread_reports_no_background_work() {
        let thread: CodexThread = serde_json::from_value(json!({
            "id": "thread_1",
            "preview": "",
            "cwd": "/tmp",
            "status": { "type": "idle" },
            "turns": []
        }))
        .expect("the fixture decodes as a Codex thread");

        assert!(!Conversation::from(&thread).background_work.is_active());
    }

    #[test]
    fn a_converted_turn_status_reaches_the_browser_unchanged() {
        for status in EVERY_TURN_STATUS {
            let expected = serde_json::to_value(status).expect("encode Codex status");
            let converted = serde_json::to_value(agent::TurnStatus::from(status)).expect("encode");

            assert_eq!(converted, expected, "{status:?} changed on the wire");
        }
    }

    /// Every notification app-server pushes while a thread is subscribed.
    ///
    /// Adding a surface for one is then a deliberate change here rather than a
    /// notification quietly going unread. A piece of a message's text says
    /// something only after that message's start, so the tests of pieces below
    /// start one first.
    fn every_notification() -> [(&'static str, serde_json::Value); 13] {
        let turn = json!({ "id": "turn_1", "status": "completed", "completedAt": 2.0 });
        let item = json!({ "id": "item_1", "type": "agentMessage", "text": "Done." });
        [
            (
                "thread/started",
                json!({ "thread": {
                    "id": "thread_1",
                    "preview": "Task",
                    "status": { "type": "idle" },
                    "cwd": "/Users/example/project",
                    "createdAt": 1.0,
                    "updatedAt": 2.0,
                    "turns": []
                } }),
            ),
            (
                "thread/status/changed",
                json!({ "threadId": "thread_1", "status": { "type": "idle" } }),
            ),
            (
                "thread/name/updated",
                json!({ "threadId": "thread_1", "threadName": "Named" }),
            ),
            (
                "thread/settings/updated",
                json!({ "threadId": "thread_1", "threadSettings": { "model": "gpt-5.3-spark" } }),
            ),
            (
                "thread/tokenUsage/updated",
                json!({
                    "threadId": "thread_1",
                    "turnId": "turn_1",
                    "tokenUsage": {
                        "total": token_count(1234),
                        "last": token_count(345),
                        "modelContextWindow": 128_000
                    }
                }),
            ),
            (
                "turn/started",
                json!({ "threadId": "thread_1", "turn": turn }),
            ),
            (
                "turn/completed",
                json!({ "threadId": "thread_1", "turn": turn }),
            ),
            (
                "error",
                json!({
                    "threadId": "thread_1", "turnId": "turn_1", "willRetry": false,
                    "error": { "message": "Selected model is at capacity. Please try a different model." },
                }),
            ),
            (
                "item/started",
                json!({
                    "threadId": "thread_1",
                    "turnId": "turn_1",
                    "startedAtMs": 10,
                    "item": item
                }),
            ),
            (
                "item/completed",
                json!({
                    "threadId": "thread_1",
                    "turnId": "turn_1",
                    "completedAtMs": 20,
                    "item": item
                }),
            ),
            (
                "rawResponseItem/completed",
                json!({
                    "threadId": "thread_1",
                    "turnId": "turn_1",
                    "item": {
                        "id": "item_1",
                        "type": "message",
                        "role": "assistant",
                        "content": [{ "type": "output_text", "text": "Done." }]
                    }
                }),
            ),
            (
                "turn/diff/updated",
                json!({ "threadId": "thread_1", "turnId": "turn_1" }),
            ),
            (
                "serverRequest/resolved",
                json!({ "threadId": "thread_1", "requestId": 45 }),
            ),
        ]
    }

    fn token_count(total: u64) -> serde_json::Value {
        json!({
            "totalTokens": total,
            "inputTokens": total,
            "cachedInputTokens": 0,
            "cacheWriteInputTokens": 0,
            "outputTokens": 0,
            "reasoningOutputTokens": 0
        })
    }

    async fn register_command_approval(client: &CodexThreadClient) {
        let request = protocol::decode_server_request(
            json!(45),
            "item/commandExecution/requestApproval",
            json!({"threadId":"thread_1","approvalId":"approval-45"}),
        )
        .unwrap();
        client
            .handle_server_request(request)
            .await
            .unwrap()
            .unwrap()
            .register(client)
            .await;
    }

    /// One notification, translated the way a subscribed thread translates it.
    async fn reported(method: &str, params: serde_json::Value) -> Option<SessionEvent> {
        let client = CodexThreadClient::mock(Vec::new());
        register_command_approval(&client).await;
        let notification = protocol::decode_notification(method, params).expect("Codex sends this");
        session_event(&notification, &client).await
    }

    #[tokio::test]
    async fn a_codex_terminal_error_uses_the_same_failure_item_live_and_in_history() {
        let message = "Error running remote compact task: Selected model is at capacity. Please try a different model.";
        let error = json!({
            "message": message, "codexErrorInfo": "serverOverloaded", "additionalDetails": null,
        });
        let params = json!({
            "threadId": "thread_1", "turnId": "turn_1", "error": error, "willRetry": false,
        });
        let live = reported("error", params.clone()).await.unwrap();
        assert_eq!(live.thread_id, "thread_1");
        let SessionEventKind::ItemChanged {
            turn_id,
            item,
            at_ms,
        } = &live.kind
        else {
            panic!("a terminal error is an ordinary failure item report");
        };
        assert_eq!(turn_id, "turn_1");
        assert_eq!(*at_ms, 0);
        assert_eq!(item.id, "turn:turn_1:failure");
        assert_eq!(item.observed_at_ms, None);
        assert_eq!(item.status, ActivityStatus::Failed);
        assert_eq!(
            item.kind,
            ItemKind::Failure {
                text: message.to_string()
            }
        );
        assert_eq!(reported("error", params).await, Some(live.clone()));

        let raw = json!({
            "id": "turn_1", "status": "failed", "error": error,
            "startedAt": 1788618338, "completedAt": 1788618590,
            "items": [{ "id": "prompt", "type": "userMessage", "content": [
                { "type": "text", "text": "Continue the implementation." },
            ] }],
        });
        let wire: CodexTurn = serde_json::from_value(raw.clone()).unwrap();
        let history = Turn::from(&wire);
        assert_eq!(history.status, agent::TurnStatus::Failed);
        assert_eq!(history.items.len(), 2);
        assert!(matches!(
            history.items[0].kind,
            ItemKind::UserMessage { .. }
        ));
        assert_eq!(&history.items[1], item);

        let ended = reported(
            "turn/completed",
            json!({ "threadId": "thread_1", "turn": raw }),
        )
        .await
        .unwrap();
        assert_eq!(
            ended.kind,
            SessionEventKind::TurnEnded {
                turn: TurnState::from(&history)
            }
        );

        let other = reported(
            "error",
            json!({
                "threadId": "thread_1", "turnId": "turn_2", "error": error, "willRetry": false,
            }),
        )
        .await
        .unwrap();
        let SessionEventKind::ItemChanged { item: other, .. } = other.kind else {
            panic!("the other turn also reports its error as an item");
        };
        assert_ne!(other.id, item.id);
    }

    #[tokio::test]
    async fn a_codex_error_keeps_its_message_without_classifying_the_code() {
        for message in ["  API failure <details>\nSecond line.  ", "", " \n\t"] {
            let error = json!({ "message": message, "codexErrorInfo": { "futureCode": {} } });
            let live = reported(
                "error",
                json!({
                    "threadId": "thread_1", "turnId": "turn_1", "error": error, "willRetry": false,
                }),
            )
            .await
            .unwrap();
            let SessionEventKind::ItemChanged { item, .. } = live.kind else {
                panic!("failure item");
            };
            assert_eq!(
                item.kind,
                ItemKind::Failure {
                    text: message.to_string()
                }
            );
            let turn: CodexTurn = serde_json::from_value(json!({
                "id": "turn_1", "status": "failed", "error": error,
            }))
            .unwrap();
            assert_eq!(Turn::from(&turn).items, vec![item]);
        }
    }

    #[tokio::test]
    async fn a_codex_retry_notification_does_not_report_a_terminal_failure() {
        assert!(reported("error", json!({
            "threadId": "thread_1", "turnId": "turn_1", "willRetry": true,
            "error": { "message": "Selected model is at capacity. Please try a different model." },
        })).await.is_none());
    }

    #[tokio::test]
    async fn a_codex_error_without_a_message_does_not_invent_one() {
        for error in [Value::Null, json!({}), json!({ "message": 42 })] {
            assert!(reported("error", json!({
                "threadId": "thread_1", "turnId": "turn_1", "error": error, "willRetry": false,
            })).await.is_none());
            let turn: CodexTurn = serde_json::from_value(json!({
                "id": "turn_1", "status": "failed", "error": error,
            }))
            .unwrap();
            let history = Turn::from(&turn);
            assert_eq!(history.status, agent::TurnStatus::Failed);
            assert!(history.items.is_empty());
        }
    }

    #[test]
    fn a_codex_command_failure_does_not_change_the_turn_outcome() {
        for status in [
            TurnStatus::Completed,
            TurnStatus::Interrupted,
            TurnStatus::InProgress,
        ] {
            let wire: CodexTurn = serde_json::from_value(json!({
                "id": "turn_1", "status": status,
                "items": [{ "id": "command", "type": "commandExecution",
                    "command": "false", "status": "failed", "exitCode": 1 }],
            }))
            .unwrap();
            let turn = Turn::from(&wire);
            assert_eq!(turn.status, status.into());
            assert_eq!(turn.items.len(), 1);
            assert!(matches!(turn.items[0].kind, ItemKind::CommandExecution(_)));
        }
    }

    #[tokio::test]
    async fn every_notification_codex_sends_arrives_in_caffolds_words() {
        for (method, params) in every_notification() {
            let event = reported(method, params)
                .await
                .unwrap_or_else(|| panic!("{method} said nothing Caffold could act on"));

            assert_eq!(event.thread_id, "thread_1", "{method} lost its thread");
        }
    }

    #[tokio::test]
    async fn a_notification_a_newer_app_server_adds_says_nothing() {
        // An app-server that knows more than this Caffold does is not an error;
        // it is a notification with nothing in it for us.
        let notification =
            protocol::decode_notification("thread/somethingNew", json!({ "threadId": "thread_1" }))
                .expect("an unknown method still decodes");

        assert!(
            session_event(&notification, &CodexThreadClient::mock(Vec::new()))
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn an_item_is_as_far_along_as_the_notification_that_carried_it() {
        let message = json!({ "id": "item_1", "type": "agentMessage", "text": "Working." });

        let SessionEventKind::ItemChanged { item, at_ms, .. } = reported(
            "item/started",
            json!({
                "threadId": "thread_1",
                "turnId": "turn_1",
                "startedAtMs": 10,
                "item": message
            }),
        )
        .await
        .expect("a started item")
        .kind
        else {
            panic!("a started item is an item change");
        };
        assert_eq!(item.status, ActivityStatus::InProgress);
        assert_eq!(at_ms, 10);

        let SessionEventKind::ItemChanged { item, at_ms, .. } = reported(
            "item/completed",
            json!({
                "threadId": "thread_1",
                "turnId": "turn_1",
                "completedAtMs": 20,
                "item": message
            }),
        )
        .await
        .expect("a completed item")
        .kind
        else {
            panic!("a completed item is an item change");
        };
        assert_eq!(item.status, ActivityStatus::Completed);
        assert_eq!(at_ms, 20);
    }

    #[tokio::test]
    async fn a_reply_grows_with_each_piece_codex_writes() {
        let client = CodexThreadClient::mock(Vec::new());
        reported_on(&client, "item/started", started("turn_1", "msg_1")).await;

        let mut shown = Vec::new();
        for delta in ["Hel", "lo"] {
            let event = reported_on(&client, "item/agentMessage/delta", piece("msg_1", delta))
                .await
                .expect("a piece of a message this connection saw start");
            shown.push(event.kind);
        }
        let finished = json!({
            "threadId": "thread_1", "turnId": "turn_1", "completedAtMs": 20,
            "item": { "id": "msg_1", "type": "agentMessage", "text": "Hello", "phase": "final_answer" },
        });
        shown.push(
            reported_on(&client, "item/completed", finished)
                .await
                .unwrap()
                .kind,
        );

        let answer = |text: &str, status, at_ms| SessionEventKind::ItemChanged {
            turn_id: "turn_1".to_string(),
            item: ConversationItem {
                id: "msg_1".to_string(),
                observed_at_ms: None,
                status,
                kind: ItemKind::AssistantMessage {
                    text: text.to_string(),
                    phase: Some(MessagePhase::Final),
                    suggested_prompts: Vec::new(),
                },
            },
            at_ms,
        };
        assert_eq!(
            shown,
            vec![
                answer("Hel", ActivityStatus::InProgress, 0),
                answer("Hello", ActivityStatus::InProgress, 0),
                answer("Hello", ActivityStatus::Completed, 20),
            ]
        );
    }

    #[tokio::test]
    async fn pieces_of_a_reply_this_connection_did_not_see_start_are_not_shown() {
        let client = CodexThreadClient::mock(Vec::new());
        assert_eq!(
            reported_on(&client, "item/agentMessage/delta", piece("msg_1", "mid-")).await,
            None
        );

        reported_on(&client, "item/started", started("turn_1", "msg_1")).await;
        let replacement = CodexThreadClient::mock(Vec::new());
        assert_eq!(
            reported_on(
                &replacement,
                "item/agentMessage/delta",
                piece("msg_1", "sentence")
            )
            .await,
            None,
            "a new connection did not see the message start"
        );
        assert!(
            reported_on(&client, "item/agentMessage/delta", piece("msg_1", "Hello"))
                .await
                .is_some()
        );
    }

    #[tokio::test]
    async fn a_finished_reply_takes_no_more_pieces() {
        let client = CodexThreadClient::mock(Vec::new());
        reported_on(&client, "item/started", started("turn_1", "msg_1")).await;
        let finished = json!({
            "threadId": "thread_1", "turnId": "turn_1", "completedAtMs": 20,
            "item": { "id": "msg_1", "type": "agentMessage", "text": "Hello" },
        });
        reported_on(&client, "item/completed", finished).await;
        assert_eq!(
            reported_on(&client, "item/agentMessage/delta", piece("msg_1", "!")).await,
            None
        );

        reported_on(&client, "item/started", started("turn_2", "msg_2")).await;
        let ended = json!({
            "threadId": "thread_1",
            "turn": { "id": "turn_2", "status": "completed", "completedAt": 2.0, "items": [] },
        });
        reported_on(&client, "turn/completed", ended).await;
        let late =
            json!({ "threadId": "thread_1", "turnId": "turn_2", "itemId": "msg_2", "delta": "!" });
        assert_eq!(
            reported_on(&client, "item/agentMessage/delta", late).await,
            None
        );
    }

    #[tokio::test]
    async fn an_interrupted_reply_stays_as_codex_last_reported_it() {
        let client = CodexThreadClient::mock(Vec::new());
        reported_on(&client, "item/started", started("turn_1", "msg_1")).await;
        reported_on(
            &client,
            "item/agentMessage/delta",
            piece("msg_1", "Bridges have"),
        )
        .await;

        // Codex ends a stopped turn without finishing the message it was
        // writing, and leaves the message out of the turn.
        let stopped = protocol::decode_notification(
            "turn/completed",
            json!({
                "threadId": "thread_1",
                "turn": { "id": "turn_1", "status": "interrupted", "completedAt": 2.0, "items": [] },
            }),
        )
        .unwrap();
        let reports = session_events(&stopped, &client).await;
        assert_eq!(reports.len(), 1, "only the turn ended: {reports:?}");
        let SessionEventKind::TurnEnded { turn } = &reports[0].kind else {
            panic!("the turn ended");
        };
        assert_eq!(turn.status, agent::TurnStatus::Interrupted);
        assert_eq!(
            reported_on(
                &client,
                "item/agentMessage/delta",
                piece("msg_1", " always")
            )
            .await,
            None
        );
    }

    /// The pieces Codex really sends grow one message to exactly the text it
    /// finishes with.
    #[tokio::test]
    #[ignore = "requires an authenticated Codex CLI and spends model usage"]
    async fn live_codex_reply_grows_as_it_is_written() {
        use crate::agent::codex::{
            CodexDaemonInfo, CodexRuntimeEvent, inspect_codex_installation,
            reconnect_spike::SocketAppServer,
        };
        use anyhow::{Context, bail, ensure};
        use std::time::Duration;

        let installation = inspect_codex_installation().await.unwrap();
        let temp = tempfile::tempdir().unwrap();
        let mut server = SocketAppServer::start().await.unwrap();

        let result: anyhow::Result<()> = async {
            let client = CodexThreadClient::start_with_proxy(
                &installation.path,
                Some(&server.socket_path),
                CodexDaemonInfo {
                    status: "isolatedTestRuntime".into(),
                    backend: None,
                    pid: None,
                    managed_codex_path: None,
                    managed_codex_version: None,
                    socket_path: Some(server.socket_path.display().to_string()),
                    cli_version: None,
                    app_server_version: None,
                },
                None,
            )
            .await?;

            let mut events = client.subscribe();
            let thread = client
                .request_value(
                    "thread/start",
                    json!({
                        "cwd": temp.path(), "ephemeral": true, "model": "gpt-6-luna",
                        "approvalPolicy": "never", "sandbox": "read-only",
                    }),
                )
                .await?;
            let thread_id = thread["thread"]["id"].as_str().context("thread id")?;
            client
                .request_value(
                    "turn/start",
                    json!({
                        "threadId": thread_id, "effort": "low",
                        "input": [{ "type": "text", "text_elements": [], "text":
                            "Reply with three short sentences about rivers. Do not use any tools." }],
                    }),
                )
                .await?;

            let mut written = Vec::new();
            let mut finished = None;
            tokio::time::timeout(Duration::from_secs(180), async {
                loop {
                    let notification = match events.recv().await? {
                        CodexRuntimeEvent::Notification(notification) => notification,
                        CodexRuntimeEvent::Error { message } => bail!("{message}"),
                        _ => continue,
                    };
                    for event in session_events(&notification, &client).await {
                        if let SessionEventKind::ItemChanged { item, .. } = event.kind
                            && let ItemKind::AssistantMessage { text, .. } = item.kind
                        {
                            match item.status {
                                ActivityStatus::InProgress if !text.is_empty() => {
                                    written.push(text)
                                }
                                ActivityStatus::Completed => finished = Some(text),
                                _ => {}
                            }
                        }
                    }
                    if matches!(notification, CodexNotification::TurnCompleted { .. }) {
                        return Ok(());
                    }
                }
            })
            .await
            .context("the turn did not finish in time")??;

            eprintln!("Codex wrote the message in {} pieces", written.len());
            let finished = finished.context("Codex finished no message")?;
            ensure!(written.len() >= 2, "the message did not grow: {written:?}");
            ensure!(
                written
                    .windows(2)
                    .all(|pair| pair[1].len() > pair[0].len() && pair[1].starts_with(&pair[0])),
                "a piece rewrote what was already shown: {written:?}"
            );
            ensure!(
                written.last() == Some(&finished),
                "the pieces left {:?}, Codex finished with {finished:?}",
                written.last()
            );
            Ok(())
        }
        .await;

        server.stop().await;
        result.unwrap();
    }

    /// One notification, translated on a connection that may have seen others.
    async fn reported_on(
        client: &CodexThreadClient,
        method: &str,
        params: serde_json::Value,
    ) -> Option<SessionEvent> {
        let notification = protocol::decode_notification(method, params).expect("Codex sends this");
        session_event(&notification, client).await
    }

    /// An agent message starting, as Codex announces it: with no text yet.
    fn started(turn_id: &str, item_id: &str) -> serde_json::Value {
        json!({
            "threadId": "thread_1", "turnId": turn_id, "startedAtMs": 10,
            "item": { "id": item_id, "type": "agentMessage", "text": "", "phase": "final_answer" },
        })
    }

    fn piece(item_id: &str, delta: &str) -> serde_json::Value {
        json!({ "threadId": "thread_1", "turnId": "turn_1", "itemId": item_id, "delta": delta })
    }

    #[tokio::test]
    async fn only_the_first_resolution_names_the_approval_it_answered() {
        let client = CodexThreadClient::mock(Vec::new());
        register_command_approval(&client).await;
        let resolved = protocol::decode_notification(
            "serverRequest/resolved",
            json!({ "threadId": "thread_1", "requestId": 45 }),
        )
        .expect("Codex sends this");

        let Some(SessionEventKind::ApprovalAnsweredElsewhere { approval_id }) =
            session_event(&resolved, &client)
                .await
                .map(|event| event.kind)
        else {
            panic!("the resolution names the approval it answered");
        };
        assert_eq!(approval_id, "approval-45");

        // Nothing is left on that request, so a repeat says nothing and the
        // approval is not withdrawn twice.
        assert!(session_event(&resolved, &client).await.is_none());
    }

    #[tokio::test]
    async fn a_resolution_for_something_else_leaves_the_approval_alone() {
        let client = CodexThreadClient::mock(Vec::new());
        register_command_approval(&client).await;
        let other = protocol::decode_notification(
            "serverRequest/resolved",
            json!({ "threadId": "thread_1", "requestId": 46 }),
        )
        .expect("Codex sends this");

        assert!(session_event(&other, &client).await.is_none());
    }
}
