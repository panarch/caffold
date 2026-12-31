//! Driver state that can be reconstructed for the same Claude child.

use std::collections::{HashMap, HashSet};

use super::Input;
use caffold_runner::protocol::RecoverySnapshot;
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

use crate::agent::claude::translate::block_so_far;
use crate::agent::claude::{
    BackgroundTasks, BlockNumbers, ClaudeError, ContentBlock, ControlRequestFrame, ReplyText,
    SessionActivity, SessionState, Steered, StreamFrame, ToolCalls, Turn, TurnOrigin, TurnStatus,
    UnownedTurn, place_item, take_up_turn,
};

// Only the unfinished part of this process belongs here. Claude's transcript
// owns history. Never checkpoint raw control payloads, settings or MCP bindings.
#[derive(Default, Clone, Serialize, Deserialize)]
pub(super) struct Progress {
    version: u8,
    session: String,
    pub(super) child: String,
    work: Work,
    controls: HashMap<String, Control>,
    declined: HashSet<String>,
    steered: Vec<Steered>,
    // An init in the gap can follow a previously observed "running" without
    // a new state change when a background task spans both turns.
    activity: Option<SessionActivity>,
    background_work: bool,
    backgrounded: Vec<String>,
    reports: Vec<String>,
}

// A settings command is invisible in the conversation. Background work and
// pending permissions can outlive a turn and therefore stay outside this enum.
#[derive(Default, Clone, Serialize, Deserialize)]
enum Work {
    #[default]
    Idle,
    Settings,
    Unowned(UnownedTurn),
    Active(Box<ActiveTurn>),
    Exited,
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct ActiveTurn {
    id: String,
    user_input: bool,
    compacting: Option<String>,
    blocks: BlockNumbers,
    partial: Vec<PartialBlock>,
    calls: ToolCalls,
    reply: Option<ReplyText>,
}

#[derive(Clone, Serialize, Deserialize)]
enum Control {
    Pending(Option<String>),
    Answered,
}

#[derive(Clone, Deserialize, Serialize)]
struct PartialBlock {
    message: String,
    index: usize,
    thinking: bool,
    text: String,
}

impl Progress {
    pub(super) fn read(snapshot: &RecoverySnapshot) -> Result<Self, ClaudeError> {
        let session = &snapshot.session.session;
        if snapshot.checkpoint.is_empty() && snapshot.acknowledged == 0 {
            return Ok(Self::new(session, &snapshot.incarnation));
        }

        let progress: Self = serde_json::from_str(&snapshot.checkpoint)
            .map_err(|_| ClaudeError::Protocol("invalid Claude checkpoint".into()))?;
        if progress.version != 1
            || &progress.session != session
            || progress.child != snapshot.incarnation
        {
            return Err(ClaudeError::Protocol(
                "inconsistent Claude checkpoint".into(),
            ));
        }
        Ok(progress)
    }

    pub(super) fn new(session: &str, child: &str) -> Self {
        Self {
            version: 1,
            session: session.into(),
            child: child.into(),
            ..Default::default()
        }
    }

    pub(super) fn has_turn(&self) -> bool {
        matches!(self.work, Work::Active(_))
    }

    pub(super) fn exited(&self) -> bool {
        matches!(self.work, Work::Exited)
    }

    pub(super) fn observe_frame(&mut self, frame: &StreamFrame) -> Result<(), ClaudeError> {
        match frame {
            StreamFrame::ControlRequest(request) => self.observe(request)?,
            StreamFrame::Result(_) => self.controls.clear(),
            _ => {}
        }
        Ok(())
    }

    pub(super) fn record_input(&mut self, input: &Input<'_>) -> Result<(), ClaudeError> {
        match input {
            Input::Prompt { id, state, .. } => {
                // A late transcript can identify a Monitor turn while the
                // child is quiet. Use the turn the driver just validated.
                self.capture(state);
                self.prompt(id)
            }
            Input::Settings(_) => self.begin_settings(),
            Input::Request(..) => Ok(()),
            Input::Answer { id, declined, .. } => self.answer(id, *declined),
        }
    }

    fn begin_settings(&mut self) -> Result<(), ClaudeError> {
        if !matches!(self.work, Work::Idle) {
            return Err(ClaudeError::TurnRunning("Claude is still answering".into()));
        }
        self.work = Work::Settings;
        Ok(())
    }

    fn prompt(&mut self, id: &str) -> Result<(), ClaudeError> {
        let message = id.to_owned();
        match &self.work {
            Work::Idle => {
                self.work = Work::Active(Box::new(ActiveTurn {
                    id: message,
                    user_input: true,
                    ..Default::default()
                }));
            }
            Work::Active(turn) => self.steered.push(Steered {
                message,
                turn: turn.id.clone(),
            }),
            _ => {
                return Err(ClaudeError::Runner(
                    "Claude is not ready for a prompt".into(),
                ));
            }
        }
        Ok(())
    }

    pub(super) fn observe(&mut self, request: &ControlRequestFrame) -> Result<(), ClaudeError> {
        let id = &request.request_id;
        let tool = &request.request.tool_use_id;
        if id.is_empty() {
            return Err(ClaudeError::Protocol(
                "missing Claude control identity".into(),
            ));
        }

        match self.controls.get(id) {
            None => {
                self.controls
                    .insert(id.clone(), Control::Pending(tool.clone()));
            }
            Some(Control::Pending(known)) if known != tool => {
                return Err(ClaudeError::Protocol(
                    "inconsistent Claude control identity".into(),
                ));
            }
            Some(_) => {}
        }
        Ok(())
    }

    pub(super) fn answered(&self, id: &str) -> bool {
        matches!(self.controls.get(id), Some(Control::Answered))
    }

    fn answer(&mut self, id: &str, declined: Option<&str>) -> Result<(), ClaudeError> {
        let Some(control @ Control::Pending(_)) = self.controls.get_mut(id) else {
            return Err(ClaudeError::NoSuchApproval(id.into()));
        };
        if let Some(tool) = declined {
            if !matches!(control, Control::Pending(Some(known)) if known == tool) {
                return Err(ClaudeError::Protocol("inconsistent Claude denial".into()));
            }
            self.declined.insert(tool.into());
        }
        *control = Control::Answered;
        Ok(())
    }

    pub(super) fn encode(&self) -> Result<String, ClaudeError> {
        serde_json::to_string(self).map_err(|error| ClaudeError::Protocol(error.to_string()))
    }

    pub(super) fn capture(&mut self, state: &SessionState) {
        if state.ended {
            self.work = Work::Exited;
            self.controls.clear();
            return;
        } else if let Some(id) = &state.active_turn {
            self.work = Work::Active(Box::new(ActiveTurn::capture(state, id)));
        } else if let Some(unowned) = &state.unowned_turn {
            self.work = Work::Unowned(unowned.clone());
        } else if state.quiet_turn.is_some() {
            self.work = Work::Settings;
        } else {
            self.work = Work::Idle;
        }

        self.steered.clone_from(&state.steered);
        self.declined.clone_from(&state.declined);
        self.activity = state.activity;
        self.background_work = state.background_tasks.is_active();
        self.backgrounded.clone_from(&state.backgrounded_tasks);
        self.reports.clone_from(&state.reported_tasks);
    }

    pub(super) fn restore(self, state: &mut SessionState, filed: Option<Turn>) {
        match self.work {
            Work::Idle => {}
            Work::Settings => {
                // Its original waiter is gone. Reserve the slot for its result.
                state.quiet_turn = Some(oneshot::channel().0);
            }
            Work::Unowned(turn) => state.unowned_turn = Some(turn),
            Work::Active(turn) => turn.restore(state, filed),
            Work::Exited => {
                state.ended = true;
                return;
            }
        }

        state.steered = self.steered;
        state.declined = self.declined;
        state.activity = self.activity;

        // The checkpoint knows only presence. Wait for Claude's full list
        // before allowing replacement alongside a surviving command.
        state.background_tasks = if self.background_work {
            BackgroundTasks::Other
        } else {
            BackgroundTasks::None
        };

        state.backgrounded_tasks = self.backgrounded;
        state.reported_tasks = self.reports;
    }
}

impl ActiveTurn {
    fn capture(state: &SessionState, id: &str) -> Self {
        let user_input = state
            .turns
            .iter()
            .rev()
            .find(|turn| turn.id == id)
            .is_some_and(|turn| turn.origin == TurnOrigin::User);
        let partial = state
            .blocks_being_written
            .iter()
            .filter_map(|((message, index), block)| {
                let (thinking, text) = match block {
                    ContentBlock::Text { text } => (false, text),
                    ContentBlock::Thinking { thinking } => (true, thinking),
                    _ => return None,
                };
                Some(PartialBlock {
                    message: message.clone(),
                    index: *index,
                    thinking,
                    text: text.clone(),
                })
            })
            .collect();
        Self {
            id: id.to_owned(),
            user_input,
            compacting: state.compacting.clone(),
            blocks: state.blocks_finished.clone(),
            calls: state.calls.clone(),
            reply: state.reply_text.clone(),
            partial,
        }
    }

    fn restore(self, state: &mut SessionState, filed: Option<Turn>) {
        let id = self.id;
        let turn = filed.filter(|t| t.id == id).unwrap_or_else(|| Turn {
            id: id.clone(),
            origin: if self.user_input {
                TurnOrigin::User
            } else {
                TurnOrigin::Unknown
            },
            status: TurnStatus::InProgress,
            started_at_ms: None,
            completed_at_ms: None,
            items: Vec::new(),
        });
        take_up_turn(state, turn);
        for piece in self.partial {
            let block = if piece.thinking {
                ContentBlock::Thinking {
                    thinking: piece.text,
                }
            } else {
                ContentBlock::Text { text: piece.text }
            };
            if let Some(item) = block_so_far(format!("{}:{}", piece.message, piece.index), &block) {
                place_item(state, &id, item);
            }
            state
                .blocks_being_written
                .insert((piece.message, piece.index), block);
        }
        state.compacting = self.compacting;
        state.blocks_finished = self.blocks;
        state.calls = self.calls;
        state.reply_text = self.reply;
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::agent::claude::{UnownedTurnEvent, move_unowned_turn, open_turn};

    #[test]
    fn an_unfinished_block_belongs_to_the_accepted_input_even_before_it_is_filed() {
        let mut state = SessionState {
            active_turn: Some("current".into()),
            ..Default::default()
        };
        state.blocks_being_written.insert(
            ("m".into(), 0),
            ContentBlock::Text {
                text: "first".into(),
            },
        );
        state.blocks_being_written.insert(
            ("m".into(), 1),
            ContentBlock::Thinking {
                thinking: "second".into(),
            },
        );
        let mut checkpoint = Progress::default();
        checkpoint.capture(&state);
        let encoded = checkpoint.encode().unwrap();
        let mut restored = SessionState::default();
        let mut previous = SessionState::default();
        let unrelated = open_turn(&mut previous, "earlier", vec![]);
        serde_json::from_str::<Progress>(&encoded)
            .unwrap()
            .restore(&mut restored, Some(unrelated));
        assert_eq!(restored.active_turn.as_deref(), Some("current"));
        assert_eq!(restored.turns.len(), 1);
        assert_eq!(restored.turns[0].origin, TurnOrigin::Unknown);
        assert_eq!(restored.turns[0].items.len(), 2);
        assert_eq!(restored.blocks_being_written.len(), 2);
    }

    #[test]
    fn a_background_task_can_span_the_start_of_an_agent_initiated_turn() {
        let state = SessionState {
            activity: Some(SessionActivity::Running),
            background_tasks: BackgroundTasks::LocalCommands,
            reported_tasks: vec!["report".into()],
            ..Default::default()
        };

        let mut checkpoint = Progress::default();
        checkpoint.capture(&state);

        let mut restored = SessionState::default();
        checkpoint.restore(&mut restored, None);

        assert_eq!(restored.background_tasks, BackgroundTasks::Other);
        assert!(move_unowned_turn(&mut restored, UnownedTurnEvent::Began));
        assert_eq!(restored.unowned_turn, Some(UnownedTurn::Naming));
    }

    #[test]
    fn a_recovered_monitor_turn_can_only_be_named_by_its_original_reply() {
        let mut state = SessionState {
            activity: Some(SessionActivity::Running),
            ..Default::default()
        };
        assert!(move_unowned_turn(&mut state, UnownedTurnEvent::Began));
        assert!(move_unowned_turn(
            &mut state,
            UnownedTurnEvent::Replied("reply")
        ));
        let mut progress = Progress::new("held", "child");
        progress.capture(&state);
        assert!(progress.prompt("unrelated").is_err());

        let mut restored = SessionState::default();
        serde_json::from_str::<Progress>(&progress.encode().unwrap())
            .unwrap()
            .restore(&mut restored, None);
        let mut history = SessionState::default();
        let turn = open_turn(&mut history, "monitor", vec![]);
        let named = |reply| UnownedTurnEvent::MonitorNamed {
            reply,
            turn: Box::new(turn.clone()),
        };
        assert!(!move_unowned_turn(&mut restored, named("other")));
        assert!(restored.active_turn.is_none());
        assert!(move_unowned_turn(&mut restored, named("reply")));
        assert_eq!(restored.active_turn.as_deref(), Some("monitor"));
        assert!(restored.unowned_turn.is_none());

        // No new stdout arrived between locating the reply and steering.
        let input = Input::Prompt {
            id: "follow-up",
            frame: json!({}),
            state: &restored,
        };
        progress.record_input(&input).unwrap();
        assert_eq!(progress.steered.len(), 1);
        assert_eq!(progress.steered[0].turn, "monitor");
        assert_eq!(progress.steered[0].message, "follow-up");
    }

    #[test]
    fn the_pending_and_live_copies_must_identify_the_same_call() {
        let mut progress = Progress::default();
        let mut request = serde_json::from_value::<ControlRequestFrame>(json!({
            "request_id":"question", "request":{"tool_use_id":"tool-1"}
        }))
        .unwrap();
        progress.observe(&request).unwrap();
        progress.observe(&request).unwrap();
        assert_eq!(progress.controls.len(), 1);
        request.request.tool_use_id = Some("other".into());
        assert!(progress.observe(&request).is_err());
        request.request_id.clear();
        assert!(progress.observe(&request).is_err());
    }

    #[test]
    fn a_late_copy_cannot_reopen_an_answered_request() {
        let mut progress = Progress::new("held", "child");
        let request = serde_json::from_value(json!({
            "request_id":"request", "request":{"tool_use_id":"tool"}
        }))
        .unwrap();

        assert!(progress.answer("request", Some("tool")).is_err());
        progress.observe(&request).unwrap();
        assert!(progress.answer("request", Some("other")).is_err());
        progress.answer("request", Some("tool")).unwrap();

        let mut restored: Progress = serde_json::from_str(&progress.encode().unwrap()).unwrap();
        restored.observe(&request).unwrap();
        assert!(restored.answered("request"));
        assert!(restored.answer("request", Some("tool")).is_err());
        assert_eq!(restored.declined, HashSet::from(["tool".into()]));
    }

    #[test]
    fn settings_and_an_open_prompt_cannot_claim_the_same_result() {
        let mut progress = Progress::new("held", "child");
        progress.begin_settings().unwrap();
        assert!(progress.prompt("prompt").is_err());
        assert!(matches!(progress.work, Work::Settings));

        progress.capture(&SessionState::default());
        progress.prompt("prompt").unwrap();
        assert!(progress.begin_settings().is_err());
        assert!(progress.has_turn());
    }
}
