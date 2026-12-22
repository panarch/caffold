//! One watched Grok session, and everything Caffold knows about it.
//!
//! The leader owns the session; this is Caffold's view of it while a bridge
//! is up: which native session the Task runs on, the turn being watched, the
//! questions the agent is blocked on, and what the leader last said the
//! session is doing.

use std::collections::{HashMap, HashSet};

use serde_json::Value;
use tokio::sync::Mutex as AsyncMutex;

use super::{
    binding::NativeSession,
    protocol::{PermissionMode, PermissionOption},
    translate,
};
use crate::agent::{
    ActivityStatus, AgentCommand, ConversationItem, ItemKind, MessagePhase, Turn, TurnOrigin,
    TurnStatus,
};

pub(super) struct Session {
    pub(super) thread_id: String,
    /// Where the Task runs now. Changes only when a worktree switch commits.
    pub(super) native: AsyncMutex<NativeSession>,
    pub(super) state: AsyncMutex<SessionState>,
}

#[derive(Default)]
pub(super) struct SessionState {
    /// The bridge generation this session was loaded on; zero when it has to
    /// be loaded before it can be asked anything.
    pub(super) loaded_on: u64,
    /// The turns watched while loaded, oldest first.
    pub(super) turns: Vec<Turn>,
    pub(super) active_turn: Option<String>,
    /// This driver has seen the active turn since it opened, without a gap.
    observing_turn: bool,
    /// A `session/prompt` this process sent has not been answered yet.
    pub(super) prompt_in_flight: Option<String>,
    /// The text item live chunks are appended to.
    open_run: Option<OpenRun>,
    next_item: u64,
    /// Questions the agent is blocked on, by tool call id.
    pub(super) pending_approvals: HashMap<String, PendingApproval>,
    /// Tool calls a person refused; drawn as declined rather than failed.
    pub(super) declined: HashSet<String>,
    pub(super) working: bool,
    pub(super) mode: Option<PermissionMode>,
    /// The choice used at creation or saved on the Task, which may be sent
    /// again on load. A mode first seen on a follow-up prompt is display state.
    pub(super) load_permission_mode: Option<PermissionMode>,
    pub(super) model: Option<String>,
    pub(super) effort: Option<String>,
    pub(super) title: Option<String>,
    pub(super) context_window: Option<u64>,
    pub(super) session_tokens: Option<u64>,
    /// The commands the session offers, as the Composer's menu shows them:
    /// the connection's list until the session sends its own.
    pub(super) commands: Vec<AgentCommand>,
    /// How many times the leader has been asked how full the context is, and
    /// which ask was last reported. A slower answer to an older ask must not
    /// stand over a newer one.
    context_asks: u64,
    pub(super) context_reported: u64,
    /// Caffold asked for this session to end.
    pub(super) closed: bool,
    pub(super) opened_at_ms: u64,
    pub(super) moved_at_ms: u64,
}

struct OpenRun {
    item_id: String,
    run: Run,
    identified: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Run {
    Message,
    Thought,
}

#[derive(Debug, Clone)]
pub(super) struct PendingApproval {
    /// The JSON-RPC id the leader asked on, valid for `generation` only.
    pub(super) request_id: Value,
    pub(super) generation: u64,
    pub(super) options: Vec<PermissionOption>,
}

impl SessionState {
    pub(super) fn new(
        mode: Option<PermissionMode>,
        model: Option<String>,
        effort: Option<String>,
    ) -> Self {
        let now = now_ms();
        Self {
            mode,
            load_permission_mode: mode,
            model,
            effort,
            opened_at_ms: now,
            moved_at_ms: now,
            ..Self::default()
        }
    }

    /// Number one more ask of how full the context is.
    pub(super) fn next_context_ask(&mut self) -> u64 {
        self.context_asks += 1;
        self.context_asks
    }

    pub(super) fn waiting_on_approval(&self) -> bool {
        !self.pending_approvals.is_empty()
    }

    /// Open a turn under the identity Caffold chose, holding the prompt.
    pub(super) fn open_turn(&mut self, prompt_id: &str, prompt: ConversationItem) -> Turn {
        let now = now_ms();
        let turn = Turn {
            id: prompt_id.to_string(),
            origin: TurnOrigin::User,
            status: TurnStatus::InProgress,
            started_at_ms: Some(now),
            completed_at_ms: None,
            items: vec![prompt],
        };
        self.active_turn = Some(prompt_id.to_string());
        self.observing_turn = true;
        self.open_run = None;
        self.moved_at_ms = now;
        self.turns.push(turn.clone());
        turn
    }

    /// Open a turn the leader reports running that Caffold did not start.
    pub(super) fn adopt_turn(&mut self, prompt_id: &str) -> Turn {
        let now = now_ms();
        let turn = Turn {
            id: prompt_id.to_string(),
            origin: TurnOrigin::Unknown,
            status: TurnStatus::InProgress,
            started_at_ms: Some(now),
            completed_at_ms: None,
            items: Vec::new(),
        };
        self.active_turn = Some(prompt_id.to_string());
        self.observing_turn = true;
        self.open_run = None;
        self.moved_at_ms = now;
        self.turns.push(turn.clone());
        turn
    }

    /// Put an item into the active turn, replacing an earlier report of the
    /// same one.
    pub(super) fn place(&mut self, item: ConversationItem) -> Option<String> {
        let turn_id = self.active_turn.clone()?;
        self.open_run = None;
        self.moved_at_ms = now_ms();
        let turn = self.turns.iter_mut().find(|turn| turn.id == turn_id)?;
        replace_item(&mut turn.items, item);
        Some(turn_id)
    }

    /// Append streamed text to the item it continues, or start one.
    pub(super) fn append_text(
        &mut self,
        run: Run,
        text: &str,
        observed_at_ms: Option<u64>,
        prompt_id: Option<&str>,
    ) -> Option<(String, ConversationItem)> {
        let turn_id = self.active_turn.clone()?;
        if prompt_id.is_some_and(|prompt_id| prompt_id != turn_id) {
            return None;
        }
        let identified = prompt_id == Some(turn_id.as_str());
        self.moved_at_ms = now_ms();

        if let Some(open) = &mut self.open_run
            && open.run == run
        {
            open.identified &= identified;
            let item_id = open.item_id.clone();
            let turn = self.turns.iter_mut().find(|turn| turn.id == turn_id)?;
            let item = turn.items.iter_mut().find(|item| item.id == item_id)?;
            match &mut item.kind {
                ItemKind::AssistantMessage { text: existing, .. } => existing.push_str(text),
                ItemKind::Reasoning { content, .. } => match content.first_mut() {
                    Some(existing) => existing.push_str(text),
                    None => content.push(text.to_string()),
                },
                _ => {}
            }
            return Some((turn_id, item.clone()));
        }

        self.next_item += 1;
        let item_id = format!("{turn_id}:{}", self.next_item);
        let item = match run {
            Run::Message => translate::assistant_message_item(
                &item_id,
                text,
                observed_at_ms,
                ActivityStatus::Completed,
            ),
            Run::Thought => {
                translate::reasoning_item(&item_id, text, observed_at_ms, ActivityStatus::Completed)
            }
        };
        self.open_run = Some(OpenRun {
            item_id: item_id.clone(),
            run,
            identified,
        });
        let turn = self.turns.iter_mut().find(|turn| turn.id == turn_id)?;
        turn.items.push(item.clone());
        Some((turn_id, item))
    }

    pub(super) fn item(&self, turn_id: &str, item_id: &str) -> Option<&ConversationItem> {
        self.turns
            .iter()
            .find(|turn| turn.id == turn_id)?
            .items
            .iter()
            .find(|item| item.id == item_id)
    }

    pub(super) fn break_text_run(&mut self) {
        self.open_run = None;
    }

    pub(super) fn lose_turn_observation(&mut self) {
        self.observing_turn = false;
        self.break_text_run();
    }

    /// Close the active turn. Work still running when it ended is reported
    /// as failed, unless the turn completed, in which case whatever the agent
    /// left open finished with it.
    pub(super) fn end_turn(
        &mut self,
        prompt_id: &str,
        status: TurnStatus,
        failure: Option<String>,
        observed_end_turn: bool,
    ) -> Option<(Turn, Vec<ConversationItem>)> {
        if self.active_turn.as_deref() != Some(prompt_id) {
            return None;
        }
        self.active_turn = None;
        let observed_whole_turn = std::mem::take(&mut self.observing_turn);
        let open_run = self.open_run.take();
        self.pending_approvals.clear();
        self.declined.clear();
        let now = now_ms();
        self.moved_at_ms = now;

        let turn = self.turns.iter_mut().find(|turn| turn.id == prompt_id)?;
        let mut changed = Vec::new();
        for item in &mut turn.items {
            if item.status == ActivityStatus::InProgress {
                item.status = match status {
                    TurnStatus::Completed => ActivityStatus::Completed,
                    _ => ActivityStatus::Failed,
                };
                changed.push(item.clone());
            }
        }

        if observed_end_turn
            && observed_whole_turn
            && status == TurnStatus::Completed
            && let Some(open) = open_run.filter(|open| open.run == Run::Message && open.identified)
            && let Some(item) = turn.items.iter_mut().find(|item| item.id == open.item_id)
            && let ItemKind::AssistantMessage { text, phase, .. } = &mut item.kind
            && !text.trim().is_empty()
        {
            *phase = Some(MessagePhase::Final);
            changed.push(item.clone());
        }

        if let Some(text) = failure {
            let item = translate::failure_item(&format!("{prompt_id}:failure"), &text, Some(now));
            turn.items.push(item.clone());
            changed.push(item);
        }

        turn.status = status;
        turn.completed_at_ms = Some(now);
        Some((turn.clone(), changed))
    }
}

/// Put an item in its place, replacing the earlier report of the same one.
pub(super) fn replace_item(items: &mut Vec<ConversationItem>, mut item: ConversationItem) {
    match items.iter_mut().find(|existing| existing.id == item.id) {
        Some(existing) => {
            item.observed_at_ms = match (existing.observed_at_ms, item.observed_at_ms) {
                (Some(existing), Some(incoming)) => Some(existing.min(incoming)),
                (Some(observed), None) | (None, Some(observed)) => Some(observed),
                (None, None) => None,
            };
            *existing = item;
        }
        None => items.push(item),
    }
}

pub(super) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{MessageContent, ToolCall};

    fn prompt(id: &str) -> ConversationItem {
        ConversationItem {
            id: format!("{id}:prompt"),
            observed_at_ms: None,
            status: ActivityStatus::Completed,
            kind: ItemKind::UserMessage {
                text: "hi".to_string(),
                content: vec![MessageContent::Text {
                    text: "hi".to_string(),
                }],
            },
        }
    }

    #[test]
    fn streamed_text_is_one_item_until_something_else_arrives() {
        let mut state = SessionState::new(Some(PermissionMode::Ask), None, None);
        state.open_turn("p1", prompt("p1"));

        let (_, first) = state
            .append_text(Run::Thought, "think", None, Some("p1"))
            .unwrap();
        let (_, again) = state
            .append_text(Run::Thought, "ing", None, Some("p1"))
            .unwrap();
        assert_eq!(first.id, again.id);
        assert_eq!(
            again.kind,
            ItemKind::Reasoning {
                summary: vec![],
                content: vec!["thinking".to_string()]
            }
        );

        let (_, answer) = state
            .append_text(Run::Message, "yes", None, Some("p1"))
            .unwrap();
        assert_ne!(answer.id, first.id);

        state.place(ConversationItem {
            id: "call-1".to_string(),
            observed_at_ms: None,
            status: ActivityStatus::InProgress,
            kind: ItemKind::ToolCall(ToolCall {
                name: "x".to_string(),
                server: None,
                input: None,
                result: Vec::new(),
                duration_ms: None,
                image_path: None,
            }),
        });
        let (_, later) = state
            .append_text(Run::Message, "more", None, Some("p1"))
            .unwrap();
        assert_ne!(later.id, answer.id, "a tool call closes the run");
        assert_eq!(state.turns[0].items.len(), 5);
    }

    #[test]
    fn ending_a_turn_settles_what_was_still_running() {
        let mut state = SessionState::new(Some(PermissionMode::Ask), None, None);
        state.open_turn("p1", prompt("p1"));
        state.place(ConversationItem {
            id: "call-1".to_string(),
            observed_at_ms: None,
            status: ActivityStatus::InProgress,
            kind: ItemKind::ToolCall(ToolCall {
                name: "x".to_string(),
                server: None,
                input: None,
                result: Vec::new(),
                duration_ms: None,
                image_path: None,
            }),
        });
        state.pending_approvals.insert(
            "call-1".to_string(),
            PendingApproval {
                request_id: Value::from(1),
                generation: 1,
                options: Vec::new(),
            },
        );

        assert!(
            state
                .end_turn("other", TurnStatus::Completed, None, true)
                .is_none()
        );

        let (turn, changed) = state
            .end_turn(
                "p1",
                TurnStatus::Interrupted,
                Some("stopped".to_string()),
                false,
            )
            .unwrap();
        assert_eq!(turn.status, TurnStatus::Interrupted);
        assert_eq!(changed.len(), 2, "the running call and the failure note");
        assert_eq!(turn.items[1].status, ActivityStatus::Failed);
        assert!(matches!(turn.items[2].kind, ItemKind::Failure { .. }));
        assert!(state.active_turn.is_none());
        assert!(state.pending_approvals.is_empty());

        let mut state = SessionState::new(Some(PermissionMode::Ask), None, None);
        state.open_turn("p2", prompt("p2"));
        state.place(ConversationItem {
            id: "call-2".to_string(),
            observed_at_ms: None,
            status: ActivityStatus::InProgress,
            kind: ItemKind::ToolCall(ToolCall {
                name: "x".to_string(),
                server: None,
                input: None,
                result: Vec::new(),
                duration_ms: None,
                image_path: None,
            }),
        });
        let (turn, _) = state
            .end_turn("p2", TurnStatus::Completed, None, false)
            .unwrap();
        assert_eq!(turn.items[1].status, ActivityStatus::Completed);
    }

    #[test]
    fn normal_completion_after_a_tool_leaves_the_earlier_message_unmarked() {
        let mut state = SessionState::default();
        state.open_turn("p1", prompt("p1"));
        state
            .append_text(Run::Message, "I will run it.", None, Some("p1"))
            .unwrap();
        state.place(ConversationItem {
            id: "call-1".to_string(),
            observed_at_ms: None,
            status: ActivityStatus::Completed,
            kind: ItemKind::ToolCall(ToolCall {
                name: "x".to_string(),
                server: None,
                input: None,
                result: Vec::new(),
                duration_ms: None,
                image_path: None,
            }),
        });

        let (turn, changed) = state
            .end_turn("p1", TurnStatus::Completed, None, true)
            .unwrap();

        assert!(changed.is_empty());
        assert!(matches!(
            &turn.items[1].kind,
            ItemKind::AssistantMessage { phase: None, .. }
        ));
    }

    #[test]
    fn normal_completion_leaves_a_blank_message_unmarked() {
        let mut state = SessionState::default();
        state.open_turn("p1", prompt("p1"));
        state
            .append_text(Run::Message, " \n\t", None, Some("p1"))
            .unwrap();

        let (_, changed) = state
            .end_turn("p1", TurnStatus::Completed, None, true)
            .unwrap();

        assert!(changed.is_empty());
    }

    #[test]
    fn normal_completion_leaves_a_message_with_unidentified_chunks_unmarked() {
        let mut state = SessionState::default();
        state.open_turn("p1", prompt("p1"));
        state
            .append_text(Run::Message, "Some ", None, None)
            .unwrap();
        state
            .append_text(Run::Message, "answer.", None, Some("p1"))
            .unwrap();

        let (_, changed) = state
            .end_turn("p1", TurnStatus::Completed, None, true)
            .unwrap();

        assert!(changed.is_empty());
    }

    #[test]
    fn a_chunk_from_an_older_turn_never_enters_the_active_answer() {
        let mut state = SessionState::default();
        state.open_turn("p2", prompt("p2"));
        state
            .append_text(Run::Message, "New answer.", None, Some("p2"))
            .unwrap();

        let stale = state.append_text(Run::Message, "Old text.", None, Some("p1"));
        let (_, changed) = state
            .end_turn("p2", TurnStatus::Completed, None, true)
            .unwrap();

        assert!(stale.is_none());
        assert!(matches!(&changed[0].kind, ItemKind::AssistantMessage {
            text, phase: Some(MessagePhase::Final), ..
        } if text == "New answer."));
    }

    #[test]
    fn normal_completion_after_an_observation_gap_leaves_the_answer_unmarked() {
        let mut state = SessionState::default();
        state.open_turn("p1", prompt("p1"));
        state.lose_turn_observation();
        state
            .append_text(Run::Message, "a tail fragment", None, Some("p1"))
            .unwrap();

        let (_, changed) = state
            .end_turn("p1", TurnStatus::Completed, None, true)
            .unwrap();

        assert!(changed.is_empty());
    }
}
