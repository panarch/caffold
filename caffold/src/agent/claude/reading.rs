//! Reading what the agent said, as it says it.
//!
//! One reader per session pumps every frame the agent writes: the
//! conversation stream opens and closes turns, control requests surface as
//! approvals, and the stream ending is the difference
//! between an agent that exited and a runner that went away mid-sentence.

use crate::agent::BackgroundWork;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use serde_json::{Value, json};
use tokio::sync::oneshot;

use crate::agent::{AgentCommand, CAFFOLD_CLARIFICATION_FEEDBACK, ContextUsage, MessagePhase};

use super::commands;
use super::protocol::{
    BlockDelta, ContentBlock, MessageContent, StartedBlock, StreamEvent, StreamEventFrame,
};
use super::runner::SessionEvents;
use super::translate::{answers_tool_calls, block_so_far, message_items};
use super::{
    ActivityStatus, Answers, ApprovalDecision, ApprovalDetail, ApprovalRequest, BackgroundTasks,
    ClaudeClient, ClaudeRuntimeEvent, ControlRequestFrame, ConversationItem, Input, Introduction,
    ItemKind, MINIMUM_SUPPORTED_CLAUDE_CLI_VERSION, MessageFrame, PendingApproval, Reading,
    ReplyText, ResultFrame, Session, SessionActivity, SessionEventKind, StreamFrame, SystemFrame,
    ThreadStatus, TokenCount, TokenUsage, TurnStatus, UnownedTurn, UnownedTurnEvent,
    compaction_item, end_active_turn, move_unowned_turn, now_ms, parse_timestamp_ms, place_item,
    protocol, status_of, take_up_turn, transcript, turn_status_of,
};
use crate::agent::http_mcp::redact_mcp_capabilities;

impl ClaudeClient {
    /// Read one session for as long as it says anything.
    pub(super) fn spawn_reader(
        &self,
        session: Arc<Session>,
        mut events: SessionEvents,
        unanswered: Vec<ControlRequestFrame>,
    ) -> oneshot::Receiver<()> {
        let (ready, waiting) = oneshot::channel();
        let client = self.clone();
        tokio::spawn(async move {
            for question in unanswered {
                client.handle_control_request(&session, question).await;
            }
            let _ = ready.send(());
            let mut said_goodbye = false;
            while let Some(event) = events.next().await {
                match client.receive(&session, event).await {
                    Ok(false) => {}
                    Ok(true) => {
                        said_goodbye = true;
                        if let Err(error) = client.retire_exited(&session).await {
                            client.publish(ClaudeRuntimeEvent::Diagnostic {
                                message: error.to_string(),
                            });
                        }
                        break;
                    }
                    Err(error) => {
                        client.publish(ClaudeRuntimeEvent::Diagnostic {
                            message: redact_mcp_capabilities(&error.to_string()),
                        });
                        if !session.closing.load(Ordering::Relaxed)
                            && let Some(delivery) = session.frames.lock().await.delivery()
                        {
                            delivery.writer.abandon();
                        }
                        break;
                    }
                }
            }

            // A session that stops speaking is no longer one Caffold can drive,
            // whether it exited or the connection went away.
            if !said_goodbye {
                let gone_at_ms = now_ms();
                let ended = {
                    let mut state = session.state.lock().await;
                    state.ended = true;
                    move_unowned_turn(&mut state, UnownedTurnEvent::Ended);
                    if session.closing.load(Ordering::Relaxed) {
                        // Caffold asked for this end, and the runner left
                        // before saying so. The turn is over all the same.
                        end_active_turn(&mut state, TurnStatus::Interrupted, gone_at_ms)
                    } else {
                        state.active_turn = None;
                        None
                    }
                };
                session.unowned_turn_settled.notify_waiters();
                if let Some(ended) = ended {
                    client.report_turn_ended(&session.id, ended, gone_at_ms);
                }
            }

            session.pending.lock().await.clear();
            session.mcp.lock().await.take();
            let was_held = {
                // By identity, not by name: a conversation closed and opened
                // again in the meantime is a session this reader never read.
                let mut sessions = client.inner.sessions.lock().await;
                let ours = sessions
                    .get(&session.id)
                    .is_some_and(|held| Arc::ptr_eq(held, &session));
                if ours {
                    sessions.remove(&session.id);
                }
                ours
            };

            if said_goodbye || session.closing.load(Ordering::Relaxed) {
                if was_held {
                    client.publish(ClaudeRuntimeEvent::Closed {
                        conversation_id: session.id.clone(),
                    });
                }
            } else if was_held {
                // Nothing said it was ending, so the runner went away under it.
                // Said out loud rather than dropped: everything Caffold last
                // heard would otherwise stand as the current state of a
                // conversation nothing can reach, and the way back to it is to
                // open it again — which nobody does for a Task that looks like
                // it is already being watched.
                client.publish(ClaudeRuntimeEvent::Unreachable {
                    conversation_id: session.id.clone(),
                    message: "the Claude runner went away".to_string(),
                });
            }
        });
        waiting
    }

    #[cfg(test)]
    pub(super) async fn handle_line(&self, session: &Arc<Session>, line: &str) {
        let frame = match serde_json::from_str::<StreamFrame>(line) {
            Ok(frame) => frame,
            Err(error) => {
                self.publish(ClaudeRuntimeEvent::Diagnostic {
                    message: format!(
                        "unreadable Claude frame on {} at column {}",
                        session.id,
                        error.column()
                    ),
                });
                return;
            }
        };
        self.apply_frame(session, frame).await;
    }

    pub(super) async fn apply_frame(&self, session: &Arc<Session>, frame: StreamFrame) {
        match frame {
            StreamFrame::System(system) => self.handle_system(session, system).await,
            StreamFrame::Assistant(message) => self.handle_message(session, message, false).await,
            StreamFrame::User(message) => self.handle_message(session, message, true).await,
            StreamFrame::Result(result) => self.handle_result(session, result).await,
            StreamFrame::ControlRequest(request) => {
                if self.reading == Reading::Live
                    || (self.reading == Reading::Greeting
                        && request.request.subtype.as_deref() != Some("can_use_tool"))
                {
                    self.handle_control_request(session, request).await;
                }
            }
            StreamFrame::ControlResponse(response) => {
                let body = response.response;
                let request_id = body.request_id.clone();
                if let Some(waiting) = session.pending.lock().await.remove(&request_id) {
                    let _ = waiting.send(
                        body.into_result()
                            .map_err(|message| redact_mcp_capabilities(&message)),
                    );
                } else if request_id == protocol::NEW_TASK_HELLO_ID {
                    // Nothing waits on a new Task's hello. Its answer can come
                    // before the Task is registered, which then reads the
                    // commands from the session, or after, when this report
                    // carries them.
                    if let Some(commands) = self.remember_commands(session, &body.response).await {
                        self.report(&session.id, SessionEventKind::CommandsReported { commands });
                    }
                }
            }
            StreamFrame::StreamEvent(piece) => self.handle_piece(session, piece).await,
            StreamFrame::Other => {}
        }
    }

    async fn handle_system(&self, session: &Arc<Session>, system: SystemFrame) {
        match system.subtype.as_deref() {
            Some("init") => {
                self.handle_introduction(session, system).await;
                self.notice_a_turn_beginning(session).await;
            }
            Some("session_state_changed") => self.handle_session_activity(session, system).await,
            Some("status") => self.handle_status(session, system).await,
            Some("task_started") => {
                if system.is_backgrounded
                    && let Some(task_id) = system.task_id
                {
                    session.state.lock().await.backgrounded_tasks.push(task_id);
                }
            }
            Some("task_notification") => {
                if let Some(task_id) = system.task_id {
                    session.state.lock().await.reported_tasks.push(task_id);
                }
            }
            Some("background_tasks_changed") => self.handle_background_tasks(session, system).await,
            // Claude reports the rest of its background work, hooks, and other
            // optional process details on system frames too. None of them is
            // session activity or conversation history.
            _ => {}
        }
    }

    /// Note a turn the agent began on its own, and name it if it can be.
    ///
    /// The agent says `init` as every turn begins. A turn Caffold opened is on
    /// the ledger before that, and a depth change is one Caffold is waiting
    /// on, so a turn begun with neither — while the agent says it is working —
    /// is the agent's own.
    async fn notice_a_turn_beginning(&self, session: &Arc<Session>) {
        let began = move_unowned_turn(&mut *session.state.lock().await, UnownedTurnEvent::Began);
        if began {
            self.name_unowned_turn(session, false).await;
        }
    }

    /// Take up the turn the agent began on its own, once it has filed the
    /// prompt that turn answers.
    ///
    /// That prompt is a background task's result, as its report or a
    /// subagent's hand-back, filed under the task's id, or messages added to a
    /// turn that ended before the agent took them in, filed under the uuid the
    /// last of them went out with. Those ids tie the prompt to the stream.
    /// Once the agent speaks, only a Monitor prompt named by the reply itself
    /// can still identify an unnamed turn.
    pub(super) async fn name_unowned_turn(&self, session: &Arc<Session>, spoke: bool) {
        let (reported, backgrounded, steered) = {
            let state = session.state.lock().await;
            if state.unowned_turn != Some(UnownedTurn::Naming) {
                return;
            }
            (
                state.reported_tasks.clone(),
                state.backgrounded_tasks.clone(),
                state.steered.clone(),
            )
        };

        let cwd = session.cwd.lock().await.clone();
        let filed = self
            .filed_own_turn(
                &cwd,
                session.config_dir.as_deref(),
                &session.id,
                &reported,
                &backgrounded,
                &steered,
            )
            .await;

        let opened = {
            let mut state = session.state.lock().await;
            match filed {
                Some((turn, answers)) => {
                    let retold = match &answers {
                        Answers::Report { .. } | Answers::HandBack { .. } => None,
                        Answers::LateMessages { sent_into, .. } => Some(sent_into.clone()),
                    };
                    let event = UnownedTurnEvent::Named {
                        turn: Box::new(turn),
                        answers,
                    };
                    move_unowned_turn(&mut state, event)
                        .then(|| state.turns.last().cloned().map(|turn| (turn, retold)))
                        .flatten()
                }
                None => {
                    if spoke {
                        move_unowned_turn(&mut state, UnownedTurnEvent::SpokeUnfiled);
                    }
                    None
                }
            }
        };

        if let Some((turn, retold)) = opened {
            self.report_turn_opened(&session.id, turn);
            if let Some(turn_id) = retold {
                self.publish(ClaudeRuntimeEvent::TurnRetold {
                    conversation_id: session.id.clone(),
                    turn_id,
                });
            }
        }
        session.unowned_turn_settled.notify_waiters();
    }

    /// Take up a Monitor turn once the live reply and its filed parent agree.
    /// A prompt can try again if the reply had reached the stream before the
    /// file. The transition checks that the same reply still owns the attempt.
    pub(super) async fn name_monitor_turn(&self, session: &Session) {
        let reply = {
            let state = session.state.lock().await;
            let Some(UnownedTurn::Replied(reply)) = &state.unowned_turn else {
                return;
            };
            reply.clone()
        };

        let cwd = session.cwd.lock().await.clone();
        let Some(path) = self
            .projects(session.config_dir.as_deref())
            .and_then(|projects| transcript::locate(&projects, &cwd, &session.id))
        else {
            return;
        };
        let id = session.id.clone();
        let Ok((reply, Ok(Some((turn, calls))))) = tokio::task::spawn_blocking(move || {
            let filed = transcript::monitor_turn_for_reply(&path, &id, &reply);
            (reply, filed)
        })
        .await
        else {
            return;
        };

        let mut state = session.state.lock().await;
        if session.closing.load(Ordering::Relaxed)
            || !move_unowned_turn(
                &mut state,
                UnownedTurnEvent::MonitorNamed {
                    reply: &reply,
                    turn: Box::new(turn),
                },
            )
        {
            return;
        }
        // If the file lagged, the reader may have missed the start of a call
        // in the unnamed turn. Its result still belongs to that call.
        state.calls = calls;
        let opened = state.turns.last().expect("the transition opened a turn");
        // A result may be arriving while a prompt names the turn. Publish the
        // start before releasing the state to that reader.
        self.report_turn_opened(&session.id, opened.clone());
        session.unowned_turn_settled.notify_waiters();
    }

    async fn handle_introduction(&self, session: &Arc<Session>, system: SystemFrame) {
        let introduction = Introduction {
            session_id: system.session_id,
            permission_mode: system.permission_mode,
            fast_mode: system.fast_mode_state.as_deref() == Some("on"),
            fast_mode_blocked: system.fast_mode_disabled_reason,
            cwd: system.cwd,
            version: system.claude_code_version,
            capabilities: system.capabilities,
        };
        {
            let mut state = session.state.lock().await;
            state.introduction = Some(introduction.clone());
        }
        for message in introduction_complaints(&session.id, &introduction) {
            self.publish(ClaudeRuntimeEvent::Diagnostic { message });
        }
        let settings = self.settings_of_session(session).await;
        self.report(
            &session.id,
            SessionEventKind::SettingsChanged {
                settings: super::driver::read_settings(&settings),
            },
        );
    }

    /// Keep the commands a hello answer lists, for the Composer's menu, and
    /// return them when they differ from the ones kept before.
    pub(super) async fn remember_commands(
        &self,
        session: &Session,
        hello: &Value,
    ) -> Option<Vec<AgentCommand>> {
        let commands = commands::offered(hello)?;
        let mut state = session.state.lock().await;
        if state.commands == commands {
            return None;
        }
        state.commands = commands.clone();
        Some(commands)
    }

    /// Record Claude's session-scoped account of whether it is working.
    ///
    /// The report carries no turn identity, so it changes only activity. A
    /// prompt or steering message Caffold sent, a transcript entry, or a
    /// terminal result remains the authority for the turn ledger.
    async fn handle_session_activity(&self, session: &Arc<Session>, system: SystemFrame) {
        let Some(value) = system.state.as_deref() else {
            self.publish(ClaudeRuntimeEvent::Diagnostic {
                message: format!(
                    "claude {} reported a session state without its state",
                    session.id
                ),
            });
            return;
        };
        let Some(activity) = SessionActivity::read(value) else {
            self.publish(ClaudeRuntimeEvent::Diagnostic {
                message: format!(
                    "claude {} reported a session state this release cannot read: {value:?}",
                    session.id
                ),
            });
            return;
        };
        {
            let mut state = session.state.lock().await;
            if activity != SessionActivity::Idle {
                state.result_observed = false;
            }
            state.activity = Some(activity);
            state.activity_stream_observed = true;
            // Idle is the agent done with what it was asked, every report and
            // every added message answered. A backgrounded command can outlive
            // it, and its report, coming later, is noted when it comes.
            if activity == SessionActivity::Idle {
                state.reported_tasks.clear();
                state.backgrounded_tasks.clear();
                state.steered.clear();
            }
        }
        session.unowned_turn_settled.notify_waiters();
        self.report_activity(session).await;
    }

    /// Note whether Claude has work running in the background, from the
    /// whole set it sends whenever that set changes.
    ///
    /// The set is not paired with the task frames that start and end each
    /// task: a missed end would otherwise leave the work showing as running.
    async fn handle_background_tasks(&self, session: &Arc<Session>, system: SystemFrame) {
        let Some(tasks) = system.tasks.as_ref().and_then(Value::as_array) else {
            // Keep the last known presence, but a partial report cannot
            // establish that only local commands are still running.
            {
                let mut state = session.state.lock().await;
                if state.background_tasks.is_active() {
                    state.background_tasks = BackgroundTasks::Other;
                }
            }

            self.publish(ClaudeRuntimeEvent::Diagnostic {
                message: format!(
                    "claude {} reported its background tasks without listing them",
                    session.id
                ),
            });
            return;
        };

        let background = match tasks.as_slice() {
            [] => BackgroundTasks::None,
            tasks if tasks.iter().all(|task| task["task_type"] == "local_bash") => {
                BackgroundTasks::LocalCommands
            }
            _ => BackgroundTasks::Other,
        };

        // A command can outlive a subagent. Keep the new classification
        // even when the Task's background indicator stays on.
        {
            let mut state = session.state.lock().await;
            let previous = state.background_tasks;
            state.background_tasks = background;

            if previous.is_active() == background.is_active() {
                return;
            }
        }

        self.report(
            &session.id,
            SessionEventKind::BackgroundWorkChanged {
                background_work: BackgroundWork::detached(background.is_active()),
            },
        );
    }

    /// Draw the compaction the agent says it is running, and finish it when
    /// the agent says it has stopped.
    ///
    /// Only the stream says so. The transcript keeps the summary a compaction
    /// leaves but nothing of the wait, and no identity ties the two, so the
    /// item stays with the live turn and a reading of the transcript does not
    /// bring it back.
    async fn handle_status(&self, session: &Arc<Session>, system: SystemFrame) {
        let started = match system.status.as_deref() {
            Some("compacting") => {
                let Some(id) = system.uuid else {
                    self.publish(ClaudeRuntimeEvent::Diagnostic {
                        message: format!(
                            "claude {} reported compacting without naming it",
                            session.id
                        ),
                    });
                    return;
                };
                Some(id)
            }
            None => None,
            // Other work the agent names here is not drawn.
            Some(_) => return,
        };

        let at_ms = now_ms();
        let (turn_id, item) = {
            let mut state = session.state.lock().await;
            let Some(turn_id) = state.active_turn.clone() else {
                return;
            };
            let mut item = match started {
                Some(id) => {
                    // The turn read at hello may be the one before, until the
                    // agent's first word confirms it.
                    if state.turn_read_at_hello || state.compacting.is_some() {
                        return;
                    }
                    state.compacting = Some(id.clone());
                    compaction_item(id, ActivityStatus::InProgress)
                }
                None => {
                    let Some(id) = state.compacting.take() else {
                        return;
                    };
                    let status = match system.compact_result.as_deref() {
                        Some("failed") => ActivityStatus::Failed,
                        _ => ActivityStatus::Completed,
                    };
                    compaction_item(id, status)
                }
            };
            item.observed_at_ms = Some(at_ms);
            place_item(&mut state, &turn_id, item.clone());
            (turn_id, item)
        };
        self.report(
            &session.id,
            SessionEventKind::ItemChanged {
                turn_id,
                item,
                at_ms,
            },
        );
    }

    async fn handle_message(
        &self,
        session: &Arc<Session>,
        frame: MessageFrame,
        spoken_by_user: bool,
    ) {
        // A subagent's messages belong to the tool call that started it, which
        // the conversation already shows. Folding them in would interleave two
        // conversations under one turn.
        if frame.parent_tool_use_id.is_some() {
            return;
        }
        // The agent talking to itself: the note it writes beside a large
        // image, the caveat before a command — and, on a session an earlier
        // Caffold started with `--replay-user-messages`, Caffold's own prompt
        // handed back. The transcript reader draws a user row only for the
        // tool results it carries, and this is the same row read live.
        if spoken_by_user && !answers_tool_calls(&frame.message) {
            return;
        }

        if !spoken_by_user {
            // Every response fills the context further, and the agent says
            // how full it is only when asked.
            self.ask_how_full_the_context_is(session);
        }
        self.take_up_the_turn_the_file_names(session).await;
        self.name_unowned_turn(session, true).await;
        if !spoken_by_user
            && !frame.is_api_error_message
            && let Some(reply) = frame.uuid.as_deref().filter(|reply| !reply.is_empty())
        {
            let observed = move_unowned_turn(
                &mut *session.state.lock().await,
                UnownedTurnEvent::Replied(reply),
            );
            if observed {
                self.name_monitor_turn(session).await;
            }
        }

        let at_ms = frame
            .timestamp
            .as_deref()
            .and_then(parse_timestamp_ms)
            .unwrap_or_else(now_ms);

        let (turn_id, items) = {
            let mut guard = session.state.lock().await;
            let state = &mut *guard;
            // One assistant message arrives as several frames — thinking in
            // one, its answer in the next — each holding its own block. Its
            // pieces number those blocks across the whole message, and so does
            // the transcript, so a block is named by its message and its place
            // there: the same name while it is written, once it is finished,
            // and when it is read back. A frame naming no message is named by
            // the frame.
            let (anchor, first_block) =
                match frame.message.id.as_deref().filter(|_| !spoken_by_user) {
                    Some(message_id) => {
                        // The block being written is the one this frame
                        // finishes, and its pieces said where it stands.
                        let written_from = state
                            .blocks_being_written
                            .keys()
                            .filter(|(message, _)| message == message_id)
                            .map(|(_, block)| *block)
                            .min();
                        let blocks =
                            state
                                .blocks_finished
                                .next(message_id, &frame.message, written_from);
                        for block in blocks.clone() {
                            state
                                .blocks_being_written
                                .remove(&(message_id.to_string(), block));
                        }
                        (message_id.to_string(), blocks.start)
                    }
                    None => (
                        frame
                            .uuid
                            .clone()
                            .unwrap_or_else(|| format!("{}:{}", session.id, now_ms())),
                        0,
                    ),
                };

            let Some(turn_id) = state.active_turn.clone() else {
                // This frame alone does not say what opened the work. Its
                // terminal result asks the application to reconcile Claude's
                // canonical transcript, where that relationship is recorded.
                return;
            };

            if !spoken_by_user
                && !frame.is_api_error_message
                && state.quiet_turn.is_none()
                && let Some(message_id) = &frame.message.id
                && !state.reply_text.as_ref().is_some_and(|reply| {
                    reply.turn_id == turn_id && &reply.message_id == message_id
                })
                && let MessageContent::Blocks(blocks) = &frame.message.content
                && let Some(index) = blocks.iter().position(
                    |block| matches!(block, ContentBlock::Text { text } if !text.trim().is_empty()),
                )
            {
                state.reply_text = Some(ReplyText {
                    turn_id: turn_id.clone(),
                    message_id: message_id.clone(),
                    item_id: format!("{anchor}:{}", first_block + index),
                    ended_normally: false,
                });
            }

            let mut items = message_items(
                &frame.message,
                &anchor,
                first_block,
                &mut state.calls,
                frame.is_api_error_message,
            );
            for item in &mut items {
                item.observed_at_ms = Some(at_ms);
                if state.declined.remove(&item.id) {
                    item.status = ActivityStatus::Declined;
                }
            }
            (turn_id, items)
        };

        for item in items {
            self.record_item(session, &turn_id, item.clone()).await;
            self.report(
                &session.id,
                SessionEventKind::ItemChanged {
                    turn_id: turn_id.clone(),
                    item: item.clone(),
                    at_ms,
                },
            );
            if matches!(item.kind, ItemKind::FileChange { .. }) {
                self.report(&session.id, SessionEventKind::DiffChanged);
            }
        }
    }

    /// A piece of a block the agent is still writing, shown as far as it has
    /// got under the name its finished frame will have.
    ///
    /// Every piece is kept, because its block number names the finished frame.
    /// It is shown only where the finished frame would be, in a turn this
    /// session is already sure of. A turn read at hello and a turn the agent
    /// began on its own are settled by their first finished frame, so their
    /// first block shows when it is finished.
    async fn handle_piece(&self, session: &Arc<Session>, piece: StreamEventFrame) {
        if piece.parent_tool_use_id.is_some() {
            return;
        }
        let Some(message_id) = piece.api_message_id else {
            return;
        };
        let (turn_id, item) = {
            let mut state = session.state.lock().await;
            match piece.event {
                StreamEvent::MessageStart => {
                    state.reply_text = None;
                    return;
                }
                StreamEvent::ContentBlockStart {
                    index,
                    content_block,
                } => {
                    let block = match content_block {
                        StartedBlock::Text => ContentBlock::Text {
                            text: String::new(),
                        },
                        StartedBlock::Thinking => ContentBlock::Thinking {
                            thinking: String::new(),
                        },
                        StartedBlock::Other => return,
                    };
                    state
                        .blocks_being_written
                        .insert((message_id, index), block);
                    return;
                }
                StreamEvent::ContentBlockDelta { index, delta } => {
                    let Some(block) = state
                        .blocks_being_written
                        .get_mut(&(message_id.clone(), index))
                    else {
                        return;
                    };
                    match (&mut *block, delta) {
                        (ContentBlock::Text { text }, BlockDelta::TextDelta { text: more }) => {
                            text.push_str(&more)
                        }
                        (
                            ContentBlock::Thinking { thinking },
                            BlockDelta::ThinkingDelta { thinking: more },
                        ) => thinking.push_str(&more),
                        _ => return,
                    }

                    let block = block.clone();
                    let Some(turn_id) = state
                        .active_turn
                        .clone()
                        .filter(|_| !state.turn_read_at_hello)
                    else {
                        return;
                    };
                    let Some(item) = block_so_far(format!("{message_id}:{index}"), &block) else {
                        return;
                    };
                    (turn_id, item)
                }
                StreamEvent::MessageDelta { delta } => {
                    if let Some(reply) = &mut state.reply_text {
                        reply.ended_normally = reply.message_id == message_id
                            && delta.stop_reason.as_deref() == Some("end_turn");
                    }
                    return;
                }
                StreamEvent::Other => return,
            }
        };

        let at_ms = now_ms();
        let item = ConversationItem {
            observed_at_ms: Some(at_ms),
            ..item
        };
        self.record_item(session, &turn_id, item.clone()).await;
        self.report(
            &session.id,
            SessionEventKind::ItemChanged {
                turn_id,
                item,
                at_ms,
            },
        );
    }

    async fn handle_result(&self, session: &Arc<Session>, result: ResultFrame) {
        let status = if result.was_interrupted() {
            TurnStatus::Interrupted
        } else if result.is_error {
            TurnStatus::Failed
        } else {
            TurnStatus::Completed
        };
        let completed_at_ms = now_ms();
        // Whatever turn this was, it changed what the context holds.
        self.ask_how_full_the_context_is(session);

        let quiet = {
            let mut state = session.state.lock().await;
            if state.quiet_turn.is_some() {
                state.result_observed = true;
            }
            state.quiet_turn.take()
        };
        if let Some(waiting) = quiet {
            // Something Caffold asked for on its own account, answered.
            let answer = if status == TurnStatus::Completed {
                Ok(())
            } else {
                Err(super::ClaudeError::Agent(
                    "Claude did not complete the local command".into(),
                ))
            };
            let _ = waiting.send(answer);
            return;
        }

        self.take_up_the_turn_the_file_names(session).await;
        let completed = {
            let mut state = session.state.lock().await;
            state.result_observed = true;
            // The agent answers one thing at a time, so a turn it began on its
            // own and never named ends here too.
            move_unowned_turn(&mut state, UnownedTurnEvent::Ended);
            // Whatever the agent left open, it will not answer now.
            let reply = state.reply_text.take();
            let mut ended = end_active_turn(&mut state, status, completed_at_ms);

            if status == TurnStatus::Completed
                && result
                    .result
                    .as_str()
                    .is_some_and(|text| !text.trim().is_empty())
                && let Some(reply) = reply.filter(|reply| reply.ended_normally)
                && let Some(ended) = &mut ended
                && ended.turn.id == reply.turn_id
                && let Some(item) = ended
                    .turn
                    .items
                    .iter_mut()
                    .find(|item| item.id == reply.item_id)
                && let ItemKind::AssistantMessage { phase, .. } = &mut item.kind
            {
                *phase = Some(MessagePhase::Final);
                ended.changed.push(item.clone());
                place_item(&mut state, &reply.turn_id, item.clone());
            }
            ended
        };
        session.unowned_turn_settled.notify_waiters();
        let Some(ended) = completed else {
            // A result is the protocol's concrete boundary for work that has
            // finished. With no Caffold-owned turn open, the stream gives us
            // no evidence for what opened it; Claude's transcript does. Ask
            // the application to reconcile that source instead of assigning
            // the frames by timing or position.
            self.publish(ClaudeRuntimeEvent::TranscriptChanged {
                conversation_id: session.id.clone(),
            });
            return;
        };

        if let Some(usage) = token_usage(&result) {
            self.report(
                &session.id,
                SessionEventKind::UsageReported {
                    turn_id: ended.turn.id.clone(),
                    usage,
                },
            );
        }
        self.report_turn_ended(&session.id, ended, completed_at_ms);
        self.report_status(session).await;
    }

    /// Ask the agent how full this session's context is, and report the
    /// answer when it comes.
    ///
    /// Asked off the reader: the answer arrives through the reader, so
    /// waiting for it here would wait forever. An agent that cannot answer
    /// leaves the last report standing.
    pub(super) fn ask_how_full_the_context_is(&self, session: &Arc<Session>) {
        if self.reading != Reading::Live {
            return;
        }
        let ask = session.context_asks.fetch_add(1, Ordering::Relaxed) + 1;
        let client = self.clone();
        let session = session.clone();
        tokio::spawn(async move {
            if let Ok(answer) = session.control(protocol::context_usage_request()).await {
                client
                    .report_context_answer(&session, ask, answer.payload)
                    .await;
            }
        });
    }

    /// Report one answer about the context, unless a later ask has already
    /// been answered. A session with no response yet has no count to give.
    async fn report_context_answer(&self, session: &Session, ask: u64, answer: Value) {
        let Ok(answer) = serde_json::from_value::<protocol::ContextUsageAnswer>(answer) else {
            return;
        };
        let Some(usage) = answer.api_usage else {
            return;
        };
        let mut reported = session.context_reported.lock().await;
        if ask < *reported {
            return;
        }
        *reported = ask;
        self.report(
            &session.id,
            SessionEventKind::ContextReported {
                context: ContextUsage {
                    used_tokens: usage.context_tokens(),
                    window_tokens: answer.max_tokens,
                },
            },
        );
    }

    /// Ask the file again for the turn a taken-up session is in, now that the
    /// agent has said something.
    ///
    /// The agent answers hello before it has necessarily written the prompt
    /// it is answering, so what the file named then can be the turn before;
    /// what it names now is the turn. Asked once: the agent writes a prompt
    /// down before it asks the model anything, so a file that names nothing
    /// at its first word will not name it at the next.
    async fn take_up_the_turn_the_file_names(&self, session: &Arc<Session>) {
        let named_at_hello = {
            let mut state = session.state.lock().await;
            if !std::mem::take(&mut state.turn_read_at_hello) {
                return;
            }
            state.active_turn.clone()
        };

        let cwd = session.cwd.lock().await.clone();
        let Some(filed) = self
            .newest_filed_turn(&cwd, session.config_dir.as_deref(), &session.id)
            .await
        else {
            return;
        };

        let mut state = session.state.lock().await;
        // A turn opened while the file was being read is this session's own,
        // and nothing read from the file outranks it.
        if state.active_turn != named_at_hello || named_at_hello.as_deref() == Some(&filed.id) {
            return;
        }
        // What hello named was the turn before this one. It ended before
        // this backend was here, at the time the file gives.
        let ended_at_ms = state
            .turns
            .iter()
            .find(|turn| Some(&turn.id) == named_at_hello.as_ref())
            .and_then(|turn| turn.completed_at_ms)
            .unwrap_or_else(now_ms);
        if let Some(ended) = end_active_turn(&mut state, TurnStatus::Completed, ended_at_ms) {
            self.report_turn_ended(&session.id, ended, ended_at_ms);
        }
        take_up_turn(&mut state, filed);
        if let Some(opened) = state.turns.last().cloned() {
            self.report_turn_opened(&session.id, opened);
        }
    }

    pub(super) async fn handle_control_request(
        &self,
        session: &Arc<Session>,
        frame: ControlRequestFrame,
    ) {
        // The same pending control can arrive through hello and live output.
        let answered = session
            .frames
            .lock()
            .await
            .delivery()
            .is_some_and(|d| d.answered(&frame.request_id));
        if answered
            || session
                .state
                .lock()
                .await
                .pending_approvals
                .contains_key(&frame.request_id)
        {
            return;
        }
        match frame.request.subtype.as_deref() {
            Some("can_use_tool")
                if frame.request.tool_name.as_deref() == Some("AskUserQuestion") =>
            {
                let response = Input::Answer {
                    id: &frame.request_id,
                    body: json!({ "behavior": "deny", "message": CAFFOLD_CLARIFICATION_FEEDBACK }),
                    declined: None,
                };
                if let Err(error) = session.send(response).await {
                    self.publish(ClaudeRuntimeEvent::Diagnostic {
                        message: format!(
                            "Failed to redirect Claude clarification on {} to chat: {error}",
                            session.id,
                        ),
                    });
                }
                return;
            }
            Some("can_use_tool") => {}
            _ => {
                // Hooks are asked for over this channel too. Caffold registers
                // none, so anything unrecognized is answered empty rather than
                // left to block the turn forever.
                let _ = session
                    .send(Input::Answer {
                        id: &frame.request_id,
                        body: json!({}),
                        declined: None,
                    })
                    .await;
                return;
            }
        }

        let turn_id = {
            let mut state = session.state.lock().await;
            state.pending_approvals.insert(
                frame.request_id.clone(),
                PendingApproval {
                    suggestions: frame.request.permission_suggestions.clone(),
                    item_id: frame.request.tool_use_id.clone(),
                },
            );
            state.active_turn.clone()
        };
        let request = approval_request(&frame, turn_id);
        self.publish(ClaudeRuntimeEvent::Approval {
            conversation_id: session.id.clone(),
            request: Box::new(request),
        });
        self.report_status(session).await;
    }

    pub(super) async fn handle_exit(&self, session: &Arc<Session>, code: Option<i32>) {
        let exited_at_ms = now_ms();
        let (ended, had_background_work) = {
            let mut state = session.state.lock().await;
            state.ended = true;
            move_unowned_turn(&mut state, UnownedTurnEvent::Ended);
            // Whatever the agent left open, it will not answer now. An exit
            // Caffold asked for is a person stopping the work; any other is
            // the agent failing it.
            let status = if session.closing.load(Ordering::Relaxed) {
                TurnStatus::Interrupted
            } else {
                TurnStatus::Failed
            };
            (
                end_active_turn(&mut state, status, exited_at_ms),
                state.background_tasks.is_active(),
            )
        };

        session.unowned_turn_settled.notify_waiters();
        self.publish(ClaudeRuntimeEvent::Diagnostic {
            message: match code {
                Some(code) => format!("claude {} exited with status {code}", session.id),
                None => format!("claude {} exited", session.id),
            },
        });
        if let Some(ended) = ended {
            self.report_turn_ended(&session.id, ended, exited_at_ms);
        }
        self.report(
            &session.id,
            SessionEventKind::StatusChanged {
                status: ThreadStatus::Idle,
            },
        );
        if had_background_work {
            self.report(
                &session.id,
                SessionEventKind::BackgroundWorkChanged {
                    background_work: BackgroundWork::None,
                },
            );
        }
    }

    pub(super) async fn record_item(
        &self,
        session: &Arc<Session>,
        turn_id: &str,
        item: ConversationItem,
    ) {
        let mut state = session.state.lock().await;
        place_item(&mut state, turn_id, item);
    }

    pub(super) async fn report_status(&self, session: &Arc<Session>) {
        let (status, activity_stream_observed) = {
            let state = session.state.lock().await;
            let observed = state.activity_stream_observed;
            let status = if observed {
                status_of(&state)
            } else {
                turn_status_of(&state)
            };
            (status, observed)
        };
        let kind = if activity_stream_observed {
            SessionEventKind::ActivityChanged { status }
        } else {
            SessionEventKind::StatusChanged { status }
        };
        self.report(&session.id, kind);
    }

    async fn report_activity(&self, session: &Arc<Session>) {
        let status = status_of(&*session.state.lock().await);
        self.report(&session.id, SessionEventKind::ActivityChanged { status });
    }
}

/// What is wrong with the agent that just introduced itself.
///
/// Both of these are the kind of failure that otherwise shows up much later as
/// behaviour nobody can explain — an approval that never arrives because the
/// installed CLI predates the flag, or a Task quietly writing to a conversation
/// that is not its own. Saying so at the moment the agent speaks is what makes
/// them findable.
fn introduction_complaints(expected_id: &str, introduction: &Introduction) -> Vec<String> {
    let mut complaints = Vec::new();
    if let Some(reported) = introduction.session_id.as_deref()
        && reported != expected_id
    {
        complaints.push(format!(
            "claude answered for session {reported} when Caffold asked for {expected_id}; \
             this conversation belongs to another Task"
        ));
    }
    if let Some(version) = introduction.version.as_deref()
        && is_below_minimum(version)
    {
        complaints.push(format!(
            "claude {version} is below the {MINIMUM_SUPPORTED_CLAUDE_CLI_VERSION} Caffold \
             drives; approvals, the model list, and turn identity may be missing"
        ));
    }
    complaints
}

/// Whether an installed CLI is older than the one Caffold was built against.
///
/// A version that cannot be read is not treated as too old: refusing to drive
/// an installation over an unparseable string would be worse than the risk it
/// guards against.
fn is_below_minimum(version: &str) -> bool {
    let Ok(installed) = semver::Version::parse(version) else {
        return false;
    };
    let Ok(minimum) = semver::Version::parse(MINIMUM_SUPPORTED_CLAUDE_CLI_VERSION) else {
        return false;
    };
    installed < minimum
}

/// What the agent counted for a turn.
fn token_usage(result: &ResultFrame) -> Option<TokenUsage> {
    let usage = result.usage.as_ref()?;
    let context_window = result
        .model_usage
        .values()
        .find_map(|model| model.context_window);
    let last = TokenCount {
        total_tokens: usage.input_tokens + usage.output_tokens,
        input_tokens: usage.input_tokens,
        cached_input_tokens: usage.cache_read_input_tokens,
        cache_write_input_tokens: usage.cache_creation_input_tokens,
        output_tokens: usage.output_tokens,
        // The agent reports thinking tokens inside its output count rather than
        // beside it, so counting them again here would double them.
        reasoning_output_tokens: 0,
    };
    Some(TokenUsage {
        total: last.clone(),
        last,
        model_context_window: context_window,
    })
}

/// One question the agent is blocked on, written for a person to read.
fn approval_request(frame: &ControlRequestFrame, turn_id: Option<String>) -> ApprovalRequest {
    let tool = frame.request.tool_name.clone().unwrap_or_default();
    let command = frame
        .request
        .input
        .get("command")
        .and_then(Value::as_str)
        .map(str::to_string);
    let path = frame
        .request
        .input
        .get("file_path")
        .and_then(Value::as_str)
        .map(str::to_string);
    let title = match (&command, &path) {
        (Some(_), _) => "Command approval requested".to_string(),
        (None, Some(path)) => format!("Edit {path}"),
        (None, None) if tool.is_empty() => "Run a tool".to_string(),
        (None, None) => format!("Use {tool}"),
    };
    ApprovalRequest {
        requires_human: false,
        id: frame.request_id.clone(),
        turn_id,
        item_id: frame.request.tool_use_id.clone(),
        title,
        reason: frame
            .request
            .decision_reason
            .get("reason")
            .and_then(Value::as_str)
            .map(str::to_string),
        detail: ApprovalDetail {
            command,
            cwd: None,
            network_endpoint: None,
            permissions: Vec::new(),
            grant_root: path,
            environment: None,
            tool: None,
        },
        decisions: vec![
            ApprovalDecision::Allow,
            ApprovalDecision::AllowAlways,
            ApprovalDecision::Deny,
            ApprovalDecision::DenyAndStop,
        ],
    }
}

#[cfg(test)]
mod tests {
    use super::super::protocol::MINIMUM_SUPPORTED_CLAUDE_CLI_VERSION;
    use super::super::runner::MockRunnerHandle;
    use super::super::{
        BackgroundTasks, ClaudeClient, ClaudeError, ClaudeRuntimeEvent, ClaudeTurnOptions,
        SessionState, UnownedTurn, status_of, transcript,
    };
    use crate::agent::BackgroundWork;
    use crate::agent::{
        ActivityStatus, ApprovalDecision, CAFFOLD_CLARIFICATION_FEEDBACK, ContextUsage, ItemKind,
        MessageContent, MessagePhase, SessionEventKind, ThreadStatus, TurnOrigin, TurnStatus,
    };
    use std::sync::atomic::Ordering;
    use std::time::Duration;
    use tokio::sync::broadcast::Receiver;

    use serde_json::{Value, json};

    use super::super::test_support::*;

    #[tokio::test]
    async fn clarification_is_redirected_without_recording_a_user_denial() {
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "Which option should we use?").await;
        let session = client.session(SESSION).await.unwrap();

        client.handle_line(&session, &json!({
            "type":"control_request", "request_id":"clarification-1",
            "request":{
                "subtype":"can_use_tool", "tool_name":"AskUserQuestion", "tool_use_id":"question-1",
                "input":{"questions":[{"question":"Which option?","options":[]}]}
            }
        }).to_string()).await;
        let response = wrote(&runner, |frame| {
            frame["response"]["request_id"] == "clarification-1"
        })
        .await;
        assert_eq!(
            response["response"]["response"],
            json!({
                "behavior":"deny", "message":CAFFOLD_CLARIFICATION_FEEDBACK
            })
        );
        let state = session.state.lock().await;
        assert!(state.pending_approvals.is_empty());
        assert!(state.declined.is_empty());
        drop(state);
        while let Ok(event) = events.try_recv() {
            assert!(!matches!(event, ClaudeRuntimeEvent::Approval { .. }));
        }

        for tool_name in ["Bash", "mcp__external__AskUserQuestion"] {
            client
                .handle_line(
                    &session,
                    &json!({
                        "type":"control_request", "request_id":tool_name,
                        "request":{"subtype":"can_use_tool","tool_name":tool_name,"input":{}}
                    })
                    .to_string(),
                )
                .await;
            let approval = next_approval(&mut events).await;
            assert_eq!(approval.id, tool_name);
        }
    }

    #[tokio::test]
    async fn clarification_send_failure_reports_a_diagnostic_without_claiming_a_user_decision() {
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "Which option should we use?").await;
        let session = client.session(SESSION).await.unwrap();
        runner
            .reject_next_send(SESSION, "runner disconnected")
            .await;

        client
            .handle_line(
                &session,
                &json!({
                    "type":"control_request", "request_id":"clarification-1",
                    "request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{}}
                })
                .to_string(),
            )
            .await;
        let mut diagnostic = None;
        while let Ok(event) = events.try_recv() {
            match event {
                ClaudeRuntimeEvent::Diagnostic { message } => diagnostic = Some(message),
                ClaudeRuntimeEvent::Approval { .. } => panic!("send failure created an approval"),
                _ => {}
            }
        }
        assert!(diagnostic.unwrap().contains("runner disconnected"));
        let state = session.state.lock().await;
        assert!(state.pending_approvals.is_empty());
        assert!(state.declined.is_empty());
    }

    #[tokio::test]
    async fn session_activity_changes_without_naming_or_ending_a_turn() {
        let (client, runner, mut events) = watching().await;

        runner.say(SESSION, session_state_frame("running")).await;

        let SessionEventKind::ActivityChanged { status } =
            next_session_event(&mut events, "activity change").await
        else {
            unreachable!("asked for an activity change");
        };
        assert_eq!(
            status,
            ThreadStatus::Active {
                active_flags: Vec::new(),
            }
        );
        assert!(
            client
                .session(SESSION)
                .await
                .expect("the session")
                .state
                .lock()
                .await
                .active_turn
                .is_none(),
            "activity carries no turn identity"
        );

        runner
            .say(SESSION, session_state_frame("requires_action"))
            .await;
        let SessionEventKind::ActivityChanged { status } =
            next_session_event(&mut events, "activity change").await
        else {
            unreachable!("asked for an activity change");
        };
        assert_eq!(
            status,
            ThreadStatus::Active {
                active_flags: Vec::new(),
            },
            "requires_action names no approval unless Caffold holds its request"
        );

        running_turn(&client, &mut events, "run it").await;
        runner.say(SESSION, session_state_frame("idle")).await;

        let SessionEventKind::ActivityChanged { status } =
            next_session_event(&mut events, "activity change").await
        else {
            unreachable!("asked for an activity change");
        };
        assert_eq!(status, ThreadStatus::Idle);

        let session = client.session(SESSION).await.expect("the session");
        client.report_status(&session).await;
        let SessionEventKind::ActivityChanged { status } =
            next_session_event(&mut events, "activity change").await
        else {
            unreachable!("activity remains independent after the stream is observed");
        };
        assert_eq!(status, ThreadStatus::Idle);
        assert!(
            session.state.lock().await.active_turn.is_some(),
            "idle activity is not a terminal turn report"
        );
    }

    #[tokio::test]
    async fn a_new_prompt_reads_as_working_before_the_agent_says_so() {
        // The agent's last word about itself was "idle", said when the turn
        // before ended. A prompt sent since is a turn open now, and a Task
        // that read as idle until the agent got round to saying "running"
        // would blink between the two.
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "run it").await;
        runner.say(SESSION, session_state_frame("running")).await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        runner.say(SESSION, session_state_frame("idle")).await;
        let idle = loop {
            if let SessionEventKind::ActivityChanged { status } =
                next_session_event(&mut events, "activity change").await
                && status == ThreadStatus::Idle
            {
                break status;
            }
        };
        assert_eq!(idle, ThreadStatus::Idle);

        client
            .start_turn(SESSION, "and again", &[], &options("opus"))
            .await
            .expect("the second turn starts");

        let watched = client
            .watched_conversation(SESSION)
            .await
            .expect("the conversation is still watched");
        assert_eq!(
            watched.status,
            ThreadStatus::Active {
                active_flags: Vec::new()
            },
            "the prompt is in flight, whatever the agent last said"
        );
        let SessionEventKind::StatusChanged { status } =
            next_session_event(&mut events, "status change").await
        else {
            unreachable!("asked for a status change");
        };
        assert_eq!(
            status,
            ThreadStatus::Active {
                active_flags: Vec::new()
            }
        );

        let session = client.session(SESSION).await.expect("the session");
        client.report_status(&session).await;
        let SessionEventKind::ActivityChanged { status } =
            next_session_event(&mut events, "activity change").await
        else {
            unreachable!("asked for an activity change");
        };
        assert_eq!(
            status,
            ThreadStatus::Active {
                active_flags: Vec::new()
            },
            "and nothing reads the old idle back over the open turn"
        );
    }

    #[tokio::test]
    async fn a_turn_sent_while_a_backgrounded_subagent_works_leaves_the_conversation_working() {
        // The subagent outlives the turn that launched it: that turn's result
        // comes without `idle`, and a turn sent meanwhile is answered without
        // Claude saying `running` again.
        let (client, runner, mut events) = watching().await;
        backgrounded_a_subagent(&client, &runner, &mut events).await;

        running_turn(&client, &mut events, "and meanwhile this").await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        next_session_event(&mut events, "turn end").await;

        let session = client.session(SESSION).await.expect("the session");
        assert_eq!(
            status_of(&*session.state.lock().await),
            ThreadStatus::Active {
                active_flags: Vec::new(),
            },
            "Claude has not said it stopped working"
        );
    }

    #[tokio::test]
    async fn a_turn_the_agent_begins_to_answer_a_report_is_taken_up_under_the_report_it_filed() {
        // As Claude Code 2.1.274 does it: the report comes, the turn begins,
        // the report is filed as that turn's prompt a moment later, and only
        // then does the agent speak.
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let launch = backgrounded_a_subagent(&client, &runner, &mut events).await;
        client.write_test_transcript(CWD, SESSION, &filed_launch(&launch));

        runner.say(SESSION, report_frame("agent-task-1")).await;
        runner.say(SESSION, init_frame(SESSION)).await;
        client.write_test_transcript(CWD, SESSION, &filed_report(&launch, "agent-task-1"));
        runner
            .say(
                SESSION,
                assistant_frame("answer", json!([{ "type": "text", "text": "slept" }])),
            )
            .await;

        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(turn.id, "report-1");
        assert!(
            matches!(turn.origin, TurnOrigin::BackgroundTask(_)),
            "{:?}",
            turn.origin
        );
        let SessionEventKind::ItemChanged { turn_id, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(
            turn_id, "report-1",
            "what the agent says next belongs to that turn"
        );
    }

    #[tokio::test]
    async fn a_turn_asked_for_while_the_agent_files_its_report_waits_and_is_refused_as_running() {
        // The prompt belongs in the agent's turn, not beside it: refused as
        // running once that turn is named, it is steered there instead.
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let launch = backgrounded_a_subagent(&client, &runner, &mut events).await;
        client.write_test_transcript(CWD, SESSION, &filed_launch(&launch));
        runner.say(SESSION, report_frame("agent-task-1")).await;
        runner.say(SESSION, init_frame(SESSION)).await;
        until_state(&client, "the agent's own turn is noticed", |state| {
            state.unowned_turn.is_some()
        })
        .await;

        let mut asking = tokio::spawn({
            let client = client.clone();
            async move {
                client
                    .start_turn(SESSION, "meanwhile", &[], &options("opus"))
                    .await
            }
        });
        tokio::time::timeout(Duration::from_millis(20), &mut asking)
            .await
            .expect_err("held while the report is not on disk");
        client.write_test_transcript(CWD, SESSION, &filed_report(&launch, "agent-task-1"));

        let refused = asking.await.expect("the start task finishes");
        assert!(
            matches!(refused, Err(ClaudeError::TurnRunning(ref message)) if message.contains("report-1")),
            "{refused:?}"
        );
        assert!(
            !spoken(&runner).await.contains(&"meanwhile".to_string()),
            "nothing is sent beside the agent's turn"
        );
    }

    #[tokio::test]
    async fn a_turn_the_agent_begins_with_no_report_pending_refuses_a_new_one_until_it_ends() {
        let (client, runner, _events) = watching().await;
        runner.say(SESSION, session_state_frame("running")).await;
        runner.say(SESSION, init_frame(SESSION)).await;
        until_state(&client, "the agent's own turn is noticed", |state| {
            state.unowned_turn == Some(UnownedTurn::Unnamed)
        })
        .await;

        let refused = client
            .start_turn(SESSION, "meanwhile", &[], &options("opus"))
            .await;
        assert!(
            matches!(refused, Err(ClaudeError::TurnRunning(ref message)) if message.contains("on its own")),
            "{refused:?}"
        );

        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        until_state(&client, "the agent's own turn ends", |state| {
            state.unowned_turn.is_none()
        })
        .await;
        client
            .start_turn(SESSION, "now", &[], &options("opus"))
            .await
            .expect("the turn starts once the agent's own has ended");
    }

    #[tokio::test]
    async fn a_report_not_filed_by_the_agents_first_word_leaves_its_turn_unnamed() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let launch = backgrounded_a_subagent(&client, &runner, &mut events).await;
        client.write_test_transcript(CWD, SESSION, &filed_launch(&launch));
        runner.say(SESSION, report_frame("agent-task-1")).await;
        runner.say(SESSION, init_frame(SESSION)).await;
        runner
            .say(
                SESSION,
                assistant_frame("answer", json!([{ "type": "text", "text": "slept" }])),
            )
            .await;
        until_state(&client, "the turn is left unnamed", |state| {
            matches!(state.unowned_turn, Some(UnownedTurn::Replied(_)))
        })
        .await;

        let refused = client
            .start_turn(SESSION, "meanwhile", &[], &options("opus"))
            .await;

        assert!(
            matches!(refused, Err(ClaudeError::TurnRunning(_))),
            "{refused:?}"
        );
        assert!(
            std::iter::from_fn(|| events.try_recv().ok()).all(|event| !matches!(
                event,
                ClaudeRuntimeEvent::Session(event)
                    if matches!(event.kind, SessionEventKind::TurnStarted { .. })
            )),
            "no turn is made up for it"
        );
    }

    #[tokio::test]
    async fn a_monitor_event_without_a_completion_frame_opens_a_steerable_turn() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let session = client.session(SESSION).await.unwrap();
        let reply = assistant_frame(
            "message-1",
            json!([{ "type": "text", "text": "Checking CI." }]),
        );
        client.write_test_transcript(CWD, SESSION, &filed_monitor_event(&reply, "monitor-event"));

        client
            .handle_line(&session, &session_state_frame("running").to_string())
            .await;
        client
            .handle_line(&session, &init_frame(SESSION).to_string())
            .await;
        client.handle_line(&session, &reply.to_string()).await;

        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for the Monitor turn");
        };
        assert_eq!(turn.id, "monitor-event");
        assert!(matches!(turn.origin, TurnOrigin::BackgroundTask(_)));

        client
            .steer_turn(SESSION, &turn.id, "Check the first failure.", &[])
            .await
            .expect("the Monitor turn takes the steering message");
        assert_eq!(spoken(&runner).await, ["Check the first failure."]);
    }

    #[tokio::test]
    async fn a_prompt_rechecks_the_live_monitor_reply_when_the_record_arrives_late() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let session = client.session(SESSION).await.unwrap();
        let reply = assistant_frame(
            "message-1",
            json!([{ "type": "tool_use", "id": "bash-1", "name": "Bash", "input": { "command": "true" } }]),
        );
        client
            .handle_line(&session, &session_state_frame("running").to_string())
            .await;
        client
            .handle_line(&session, &init_frame(SESSION).to_string())
            .await;
        client.handle_line(&session, &reply.to_string()).await;

        let first = client
            .start_turn(SESSION, "Before filing", &[], &options("opus"))
            .await;
        assert!(
            matches!(first, Err(ClaudeError::TurnRunning(ref message)) if message.contains("on its own")),
            "{first:?}"
        );
        assert!(spoken(&runner).await.is_empty());

        client.write_test_transcript(CWD, SESSION, &filed_monitor_event(&reply, "monitor-event"));
        let after_filing = client
            .start_turn(SESSION, "Check the first failure.", &[], &options("opus"))
            .await;
        assert!(
            matches!(after_filing, Err(ClaudeError::TurnRunning(ref message)) if message.contains("monitor-event")),
            "{after_filing:?}"
        );
        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for the Monitor turn");
        };
        assert_eq!(turn.id, "monitor-event");
        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for the tool call read from the file");
        };
        assert_eq!(item.id, "bash-1");

        let result = json!({ "type": "user", "uuid": "tool-result", "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "bash-1", "content": "done" }] } });
        client.handle_line(&session, &result.to_string()).await;
        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for the tool result");
        };
        assert_eq!(item.id, "bash-1");
        assert_eq!(item.status, ActivityStatus::Completed);

        client
            .steer_turn(SESSION, &turn.id, "Check the first failure.", &[])
            .await
            .expect("the retry can now steer");
        assert_eq!(spoken(&runner).await, ["Check the first failure."]);
    }

    #[tokio::test]
    async fn a_monitor_turn_cannot_claim_a_reply_linked_to_another_parent() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, _events) = watching_writing_to(projects.path().to_path_buf()).await;
        let session = client.session(SESSION).await.unwrap();
        let reply = assistant_frame(
            "message-1",
            json!([{ "type": "text", "text": "Other work." }]),
        );
        client.write_test_transcript(
            CWD,
            SESSION,
            &filed_monitor_event(&reply, "different-prompt"),
        );
        client
            .handle_line(&session, &session_state_frame("running").to_string())
            .await;
        client
            .handle_line(&session, &init_frame(SESSION).to_string())
            .await;
        client.handle_line(&session, &reply.to_string()).await;

        let refused = client
            .start_turn(SESSION, "Do not send", &[], &options("opus"))
            .await;
        assert!(
            matches!(refused, Err(ClaudeError::TurnRunning(ref message)) if message.contains("on its own")),
            "{refused:?}"
        );
        assert!(spoken(&runner).await.is_empty());
        assert!(session.state.lock().await.active_turn.is_none());
    }

    #[tokio::test]
    async fn a_monitor_reply_written_after_its_result_cannot_name_a_later_turn() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let session = client.session(SESSION).await.unwrap();
        let reply = assistant_frame(
            "message-1",
            json!([{ "type": "text", "text": "Checking CI." }]),
        );
        client
            .handle_line(&session, &session_state_frame("running").to_string())
            .await;
        client
            .handle_line(&session, &init_frame(SESSION).to_string())
            .await;
        client.handle_line(&session, &reply.to_string()).await;
        client
            .handle_line(&session, &result_frame(Some("end_turn")).to_string())
            .await;

        client.write_test_transcript(CWD, SESSION, &filed_monitor_event(&reply, "monitor-event"));
        client
            .handle_line(&session, &init_frame(SESSION).to_string())
            .await;
        let mut other_reply = assistant_frame(
            "message-2",
            json!([{ "type": "text", "text": "Other work." }]),
        );
        other_reply["uuid"] = json!("other-reply");
        client.handle_line(&session, &other_reply.to_string()).await;

        let refused = client
            .start_turn(SESSION, "Do not send", &[], &options("opus"))
            .await;
        assert!(
            matches!(refused, Err(ClaudeError::TurnRunning(ref message)) if message.contains("on its own")),
            "{refused:?}"
        );
        assert!(spoken(&runner).await.is_empty());
        assert!(session.state.lock().await.active_turn.is_none());
        assert!(std::iter::from_fn(|| events.try_recv().ok()).all(|event| !matches!(
            event,
            ClaudeRuntimeEvent::Session(event) if matches!(event.kind, SessionEventKind::TurnStarted { .. })
        )));
    }

    fn filed_monitor_event(reply: &Value, parent: &str) -> String {
        let prompt = json!({
            "type": "user", "uuid": "monitor-event", "sessionId": SESSION,
            "promptSource": "system", "origin": { "kind": "task-notification", "producer": "session-task" },
            "message": { "role": "user", "content": "<task-notification>\n<task-id>monitor-1</task-id>\n<summary>Monitor event: \"CI checks\"</summary>\n<event>A job failed</event>\n</task-notification>" },
        });
        let mut reply = reply.clone();
        reply["parentUuid"] = json!(parent);
        reply["sessionId"] = json!(SESSION);
        format!("{prompt}\n{reply}\n")
    }

    #[tokio::test]
    async fn a_command_a_subagent_ran_finishing_begins_no_turn() {
        // `task_notification` also reports the commands a subagent runs, and
        // no turn follows those.
        let (client, runner, mut events) = watching().await;
        backgrounded_a_subagent(&client, &runner, &mut events).await;
        runner
            .say(SESSION, report_frame("command-in-subagent"))
            .await;
        until_state(&client, "the report is noted", |state| {
            !state.reported_tasks.is_empty()
        })
        .await;

        client
            .start_turn(SESSION, "meanwhile", &[], &options("opus"))
            .await
            .expect("nothing the agent began is in the way");
    }

    #[tokio::test]
    async fn a_depth_change_is_not_a_turn_the_agent_began_on_its_own() {
        let (client, runner, _events) = watching().await;
        runner.say(SESSION, session_state_frame("running")).await;
        let starting = tokio::spawn({
            let client = client.clone();
            async move {
                client
                    .start_turn(
                        SESSION,
                        "run it",
                        &[],
                        &ClaudeTurnOptions {
                            effort: Some("high".to_string()),
                            ..options("opus")
                        },
                    )
                    .await
            }
        });
        wrote(&runner, |frame| {
            frame["message"]["content"][0]["text"] == "/effort high"
        })
        .await;
        runner.say(SESSION, init_frame(SESSION)).await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;

        starting
            .await
            .expect("the start task finishes")
            .expect("the person's turn starts once the depth is set");
    }

    #[tokio::test(start_paused = true)]
    async fn a_turn_asked_for_while_a_report_is_never_filed_gives_up() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let launch = backgrounded_a_subagent(&client, &runner, &mut events).await;
        client.write_test_transcript(CWD, SESSION, &filed_launch(&launch));
        runner.say(SESSION, report_frame("agent-task-1")).await;
        runner.say(SESSION, init_frame(SESSION)).await;
        until_state(&client, "the agent's own turn is noticed", |state| {
            state.unowned_turn == Some(UnownedTurn::Naming)
        })
        .await;

        let refused = client
            .start_turn(SESSION, "meanwhile", &[], &options("opus"))
            .await;

        assert!(
            matches!(refused, Err(ClaudeError::Protocol(ref message)) if message.contains("did not file the prompt")),
            "{refused:?}"
        );
    }

    #[tokio::test]
    async fn a_report_without_its_task_id_names_nothing() {
        let (client, runner, mut events) = watching().await;
        backgrounded_a_subagent(&client, &runner, &mut events).await;
        runner
            .say(
                SESSION,
                json!({ "type": "system", "subtype": "task_notification", "status": "completed", "session_id": SESSION }),
            )
            .await;
        runner.say(SESSION, init_frame(SESSION)).await;
        until_state(&client, "the agent's own turn is noticed", |state| {
            state.unowned_turn.is_some()
        })
        .await;

        let session = client.session(SESSION).await.expect("the session");
        let state = session.state.lock().await;
        assert!(state.reported_tasks.is_empty());
        assert_eq!(
            state.unowned_turn,
            Some(UnownedTurn::Unnamed),
            "no report is pending to name the turn"
        );
    }

    #[tokio::test]
    async fn a_message_that_misses_its_turn_is_answered_in_a_turn_taken_up_under_its_id() {
        // As Claude Code 2.1.274 does it: a message written while a turn runs
        // joins that turn only at a tool call. The turn ends first, and Claude
        // answers the message as a turn of its own, filed under the uuid the
        // message went out with a moment after that turn begins.
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let (story, late) =
            steered_too_late(&client, &runner, &mut events, &["also say pong"]).await;

        runner.say(SESSION, init_frame(SESSION)).await;
        client.write_test_transcript(CWD, SESSION, &filed_late(&story, &late, &["also say pong"]));
        runner
            .say(
                SESSION,
                assistant_frame("pong", json!([{ "type": "text", "text": "pong" }])),
            )
            .await;

        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(turn.id, late);
        let SessionEventKind::ItemChanged { turn_id, item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(
            (turn_id, item.id),
            (late.clone(), format!("{late}:prompt")),
            "the message opens the turn that answers it"
        );
        let retold = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if let ClaudeRuntimeEvent::TurnRetold { turn_id, .. } =
                    events.recv().await.expect("the report channel stays open")
                {
                    return turn_id;
                }
            }
        })
        .await
        .expect("the turn the message missed is handed to the transcript");
        assert_eq!(retold, story);
    }

    #[tokio::test]
    async fn a_turn_asked_for_while_a_late_message_is_filed_waits_and_is_refused_as_running() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let (story, late) =
            steered_too_late(&client, &runner, &mut events, &["also say pong"]).await;
        runner.say(SESSION, init_frame(SESSION)).await;
        until_state(&client, "the agent's own turn is noticed", |state| {
            state.unowned_turn.is_some()
        })
        .await;

        let mut asking = tokio::spawn({
            let client = client.clone();
            async move {
                client
                    .start_turn(SESSION, "meanwhile", &[], &options("opus"))
                    .await
            }
        });
        tokio::time::timeout(Duration::from_millis(20), &mut asking)
            .await
            .expect_err("held while the message is not on disk");
        client.write_test_transcript(CWD, SESSION, &filed_late(&story, &late, &["also say pong"]));

        let refused = asking.await.expect("the start task finishes");
        assert!(
            matches!(refused, Err(ClaudeError::TurnRunning(ref message)) if message.contains(&late)),
            "{refused:?}"
        );
        assert!(
            !spoken(&runner).await.contains(&"meanwhile".to_string()),
            "nothing is sent beside the agent's turn"
        );
    }

    #[tokio::test]
    async fn messages_that_miss_their_turn_together_are_answered_in_one_turn_under_the_last() {
        // Claude takes every waiting message in at once, filed as one prompt
        // under the last one's uuid.
        let messages = ["also say pong", "and then ping"];
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let (story, late) = steered_too_late(&client, &runner, &mut events, &messages).await;

        runner.say(SESSION, init_frame(SESSION)).await;
        client.write_test_transcript(CWD, SESSION, &filed_late(&story, &late, &messages));
        runner
            .say(
                SESSION,
                assistant_frame("pong", json!([{ "type": "text", "text": "pong ping" }])),
            )
            .await;

        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(turn.id, late);
    }

    #[tokio::test]
    async fn a_late_message_names_its_turn_even_without_the_turn_it_missed_on_disk_beside_it() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let (story, late) =
            steered_too_late(&client, &runner, &mut events, &["also say pong"]).await;

        runner.say(SESSION, init_frame(SESSION)).await;
        let answered = json!({ "type": "user", "uuid": late, "timestamp": "2026-09-19T12:27:58.643Z", "promptSource": "sdk", "message": { "role": "user", "content": [{ "type": "text", "text": "also say pong" }] } });
        client.write_test_transcript(CWD, SESSION, &format!("{answered}\n"));
        runner
            .say(
                SESSION,
                assistant_frame("pong", json!([{ "type": "text", "text": "pong" }])),
            )
            .await;

        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(turn.id, late);
        let session = client.session(SESSION).await.expect("the session");
        let state = session.state.lock().await;
        let shown = state
            .turns
            .iter()
            .find(|turn| turn.id == story)
            .expect("the turn the message was sent into")
            .items
            .iter()
            .map(|item| item.id.clone())
            .collect::<Vec<_>>();
        assert!(
            !shown.contains(&format!("{late}:steer")),
            "the message heading the new turn leaves the one it missed: {shown:?}"
        );
    }

    #[tokio::test]
    async fn a_message_that_joined_its_turn_leaves_a_later_report_named_by_the_report() {
        // A message Claude takes into the turn it was sent to is filed there as
        // a queued command and never heads a turn of its own, so it names
        // nothing that comes later.
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let launch = running_turn(&client, &mut events, "launch the subagent").await;
        runner.say(SESSION, session_state_frame("running")).await;
        client
            .steer_turn(SESSION, &launch.id, "and say when it is done", &[])
            .await
            .expect("the message is sent");
        let joined = wrote(&runner, |frame| {
            frame["message"]["content"][0]["text"] == "and say when it is done"
        })
        .await["uuid"]
            .clone();
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        next_session_event(&mut events, "turn end").await;
        let queued = json!({ "type": "attachment", "uuid": "queued-1", "timestamp": "2026-09-19T02:58:33.000Z", "attachment": { "type": "queued_command", "commandMode": "prompt", "prompt": [{ "type": "text", "text": "and say when it is done" }], "source_uuid": joined } });
        let launched = format!("{}{queued}\n", filed_launch(&launch.id));
        client.write_test_transcript(CWD, SESSION, &launched);

        runner.say(SESSION, report_frame("agent-task-1")).await;
        runner.say(SESSION, init_frame(SESSION)).await;
        client.write_test_transcript(CWD, SESSION, &filed_report_after(&launched, "agent-task-1"));
        runner
            .say(
                SESSION,
                assistant_frame("answer", json!([{ "type": "text", "text": "slept" }])),
            )
            .await;

        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(turn.id, "report-1");
    }

    #[tokio::test]
    async fn a_turn_the_agent_begins_for_a_subagents_hand_back_is_taken_up_under_it() {
        // As Claude Code 2.1.274 does it in a Caffold session: the subagent's
        // result comes back as a message from it, filed as the prompt of a
        // turn the agent begins, before the agent reports the task finished.
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let launch =
            backgrounded_a_subagent_as(&client, &runner, &mut events, "a9e595a27f526c90a").await;

        runner.say(SESSION, init_frame(SESSION)).await;
        client.write_test_transcript(CWD, SESSION, &filed_hand_back(&launch, "a9e595a27f526c90a"));
        runner
            .say(
                SESSION,
                assistant_frame("answer", json!([{ "type": "text", "text": "all passed" }])),
            )
            .await;

        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(turn.id, "handback-1");
    }

    #[tokio::test]
    async fn a_turn_asked_for_while_a_hand_back_is_filed_waits_and_is_refused_as_running() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let launch =
            backgrounded_a_subagent_as(&client, &runner, &mut events, "a9e595a27f526c90a").await;
        runner.say(SESSION, init_frame(SESSION)).await;
        until_state(&client, "the agent's own turn is noticed", |state| {
            state.unowned_turn.is_some()
        })
        .await;

        let mut asking = tokio::spawn({
            let client = client.clone();
            async move {
                client
                    .start_turn(SESSION, "meanwhile", &[], &options("opus"))
                    .await
            }
        });
        tokio::time::timeout(Duration::from_millis(20), &mut asking)
            .await
            .expect_err("held while the hand-back is not on disk");
        client.write_test_transcript(CWD, SESSION, &filed_hand_back(&launch, "a9e595a27f526c90a"));

        let refused = asking.await.expect("the start task finishes");
        assert!(
            matches!(refused, Err(ClaudeError::TurnRunning(ref message)) if message.contains("handback-1")),
            "{refused:?}"
        );
    }

    #[tokio::test]
    async fn a_report_queued_behind_a_hand_back_turn_is_taken_up_as_its_own_turn() {
        // As Claude Code 2.1.274 does it: the subagent's report comes while
        // the turn taking its hand-back is working and not yet named, and
        // waits in the queue. A turn that only writes text takes nothing in
        // from the queue, so when it ends the report opens a turn of its own
        // at once.
        let task = "a16342ac2fadef370";
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let launch = backgrounded_a_subagent_as(&client, &runner, &mut events, task).await;
        runner.say(SESSION, init_frame(SESSION)).await;
        until_state(&client, "the hand-back turn is noticed", |state| {
            state.unowned_turn.is_some()
        })
        .await;
        runner.say(SESSION, report_frame(task)).await;
        until_state(&client, "the report is noted", |state| {
            state.reported_tasks.contains(&task.to_string())
        })
        .await;
        client.write_test_transcript(CWD, SESSION, &filed_hand_back(&launch, task));
        runner
            .say(
                SESSION,
                assistant_frame("answer", json!([{ "type": "text", "text": "all passed" }])),
            )
            .await;
        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(turn.id, "handback-1");
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        next_session_event(&mut events, "turn end").await;

        runner.say(SESSION, init_frame(SESSION)).await;
        until_state(&client, "the report's turn is noticed", |state| {
            state.unowned_turn.is_some()
        })
        .await;
        client.write_test_transcript(
            CWD,
            SESSION,
            &filed_report_after(&filed_hand_back(&launch, task), task),
        );
        runner
            .say(
                SESSION,
                assistant_frame("noted", json!([{ "type": "text", "text": "noted" }])),
            )
            .await;

        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(turn.id, "report-1");
    }

    #[tokio::test]
    async fn a_report_noted_after_its_hand_back_turn_was_named_is_taken_up_as_its_own_turn() {
        // The prompt of a turn the agent begins lands on disk a moment after
        // the turn does. Until then the newest turn there is the one before,
        // and here that one took the same subagent's hand-back.
        let task = "a16342ac2fadef370";
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let launch = backgrounded_a_subagent_as(&client, &runner, &mut events, task).await;
        client.write_test_transcript(CWD, SESSION, &filed_hand_back(&launch, task));
        runner.say(SESSION, init_frame(SESSION)).await;
        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(turn.id, "handback-1");
        runner.say(SESSION, report_frame(task)).await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        next_session_event(&mut events, "turn end").await;

        runner.say(SESSION, init_frame(SESSION)).await;
        until_state(&client, "the report's turn is noticed", |state| {
            state.unowned_turn.is_some() || state.active_turn.is_some()
        })
        .await;
        client.write_test_transcript(
            CWD,
            SESSION,
            &filed_report_after(&filed_hand_back(&launch, task), task),
        );
        runner
            .say(
                SESSION,
                assistant_frame("noted", json!([{ "type": "text", "text": "noted" }])),
            )
            .await;

        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(turn.id, "report-1");
    }

    #[tokio::test]
    async fn a_hand_back_turn_left_off_the_ledger_is_never_taken_for_the_reports_turn() {
        // As after Caffold is replaced while a subagent works in the
        // background: the frame saying it went there reached the backend
        // before, so the turn taking its hand-back has nothing to name it by.
        // Until the report's own prompt lands on disk, that hand-back is the
        // newest turn there.
        let task = "a16342ac2fadef370";
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = watching_writing_to(projects.path().to_path_buf()).await;
        let launch = backgrounded_a_subagent(&client, &runner, &mut events).await;
        client.write_test_transcript(CWD, SESSION, &filed_hand_back(&launch, task));
        runner.say(SESSION, init_frame(SESSION)).await;
        until_state(&client, "the hand-back turn is left unnamed", |state| {
            state.unowned_turn == Some(UnownedTurn::Unnamed)
        })
        .await;
        runner.say(SESSION, report_frame(task)).await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        until_state(&client, "the hand-back turn ends", |state| {
            state.unowned_turn.is_none()
        })
        .await;

        runner.say(SESSION, init_frame(SESSION)).await;
        until_state(&client, "the report's turn is noticed", |state| {
            state.unowned_turn.is_some() || state.active_turn.is_some()
        })
        .await;
        client.write_test_transcript(
            CWD,
            SESSION,
            &filed_report_after(&filed_hand_back(&launch, task), task),
        );
        runner
            .say(
                SESSION,
                assistant_frame("noted", json!([{ "type": "text", "text": "noted" }])),
            )
            .await;

        let SessionEventKind::TurnStarted { turn } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(turn.id, "report-1");
    }

    #[tokio::test]
    async fn a_command_started_in_the_foreground_leaves_nothing_to_name_a_turn_by() {
        // `task_started` also names the commands a subagent runs in the
        // foreground, and nothing is handed back from those.
        let (client, runner, _events) = watching().await;
        runner.say(SESSION, session_state_frame("running")).await;
        runner
            .say(
                SESSION,
                json!({ "type": "system", "subtype": "task_started", "task_id": "b8vbam2pa", "tool_use_id": "toolu_bash", "task_type": "local_bash", "is_backgrounded": false, "session_id": SESSION }),
            )
            .await;
        runner.say(SESSION, init_frame(SESSION)).await;

        until_state(&client, "the agent's own turn is noticed", |state| {
            state.unowned_turn.is_some()
        })
        .await;
        let session = client.session(SESSION).await.expect("the session");
        assert_eq!(
            session.state.lock().await.unowned_turn,
            Some(UnownedTurn::Unnamed)
        );
    }

    #[tokio::test]
    async fn the_background_tasks_claude_lists_are_the_conversations_background_work() {
        // As Claude Code 2.1.292 says it: the whole set, each time it changes.
        let (client, runner, mut events) = watching().await;

        runner
            .say(
                SESSION,
                background_tasks_frame(json!([background_command()])),
            )
            .await;

        assert_eq!(
            next_session_event(&mut events, "background work change").await,
            SessionEventKind::BackgroundWorkChanged {
                background_work: BackgroundWork::Detached
            }
        );
        let conversation = client.watched_conversation(SESSION).await.expect("watched");
        assert!(conversation.background_work.is_active());

        runner.say(SESSION, background_tasks_frame(json!([]))).await;

        assert_eq!(
            next_session_event(&mut events, "background work change").await,
            SessionEventKind::BackgroundWorkChanged {
                background_work: BackgroundWork::None
            }
        );
        let conversation = client.watched_conversation(SESSION).await.expect("watched");
        assert!(!conversation.background_work.is_active());
    }

    #[tokio::test]
    async fn background_work_is_reported_only_when_it_starts_and_when_the_last_of_it_ends() {
        let (_client, runner, mut events) = watching().await;
        runner
            .say(
                SESSION,
                background_tasks_frame(json!([background_subagent(), background_command()])),
            )
            .await;
        assert_eq!(
            next_session_event(&mut events, "background work change").await,
            SessionEventKind::BackgroundWorkChanged {
                background_work: BackgroundWork::Detached
            }
        );

        // As when a stop ends the subagent and leaves the command running,
        // then a command runs in the foreground, which Claude starts as a
        // task but does not list.
        runner
            .say(
                SESSION,
                background_tasks_frame(json!([background_command()])),
            )
            .await;
        runner
            .say(
                SESSION,
                json!({ "type": "system", "subtype": "task_started", "task_id": "btvuawb21", "tool_use_id": "toolu_01DxhgMwJJnYJVTWHpKmUtyb", "task_type": "local_bash", "is_backgrounded": false, "session_id": SESSION }),
            )
            .await;
        runner.say(SESSION, background_tasks_frame(json!([]))).await;

        assert_eq!(
            next_session_event(&mut events, "background work change").await,
            SessionEventKind::BackgroundWorkChanged {
                background_work: BackgroundWork::None
            },
            "nothing in between was a change"
        );
    }

    #[tokio::test]
    async fn the_agent_going_idle_leaves_its_background_work_running() {
        // The command Claude backgrounded outlives the turn that started it.
        let (client, runner, mut events) = watching().await;
        runner
            .say(
                SESSION,
                background_tasks_frame(json!([background_command()])),
            )
            .await;
        next_session_event(&mut events, "background work change").await;

        runner.say(SESSION, session_state_frame("idle")).await;
        next_session_event(&mut events, "activity change").await;

        let conversation = client.watched_conversation(SESSION).await.expect("watched");
        assert_eq!(conversation.status, ThreadStatus::Idle);
        assert!(conversation.background_work.is_active());
    }

    #[tokio::test]
    async fn an_agent_that_exits_leaves_no_background_work() {
        // The set is the process's own.
        let (_client, runner, mut events) = watching().await;
        runner
            .say(
                SESSION,
                background_tasks_frame(json!([background_command()])),
            )
            .await;
        next_session_event(&mut events, "background work change").await;

        runner.exit(SESSION, Some(0)).await;

        assert_eq!(
            next_session_event(&mut events, "background work change").await,
            SessionEventKind::BackgroundWorkChanged {
                background_work: BackgroundWork::None
            }
        );
    }

    #[tokio::test]
    async fn a_session_taken_up_learns_its_background_work_right_after_hello() {
        // Claude answers an `initialize` sent to a process already running by
        // sending its set right behind the answer, which is how a backend that
        // replaced another learns of work started before it.
        let (client, runner) = ClaudeClient::mock();
        let mut events = client.subscribe();
        runner
            .greet_next_session_with(vec![
                init_frame(SESSION),
                background_tasks_frame(json!([background_command()])),
            ])
            .await;

        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");

        assert_eq!(
            next_session_event(&mut events, "background work change").await,
            SessionEventKind::BackgroundWorkChanged {
                background_work: BackgroundWork::Detached
            }
        );
    }

    #[tokio::test]
    async fn a_set_sent_without_its_tasks_does_not_invent_background_work() {
        let (client, runner, mut events) = watching().await;

        runner
            .say(
                SESSION,
                json!({ "type": "system", "subtype": "background_tasks_changed", "session_id": SESSION }),
            )
            .await;

        let message = next_diagnostic(&mut events).await;
        assert!(message.contains("without listing them"), "{message}");
        let conversation = client.watched_conversation(SESSION).await.expect("watched");
        assert!(!conversation.background_work.is_active());
    }

    #[tokio::test]
    async fn an_incomplete_list_preserves_presence_but_no_longer_identifies_the_commands() {
        let (client, runner, mut events) = watching().await;
        let session = client.require_session(SESSION).await.unwrap();

        runner
            .say(
                SESSION,
                background_tasks_frame(json!([background_command()])),
            )
            .await;
        next_session_event(&mut events, "background work change").await;

        assert_eq!(
            session.state.lock().await.background_tasks,
            BackgroundTasks::LocalCommands
        );

        runner
            .say(SESSION, background_tasks_frame(json!(null)))
            .await;
        next_diagnostic(&mut events).await;

        assert_eq!(
            session.state.lock().await.background_tasks,
            BackgroundTasks::Other
        );
    }

    /// A command Claude runs in the background, as its set lists it.
    fn background_command() -> Value {
        json!({ "task_id": "b4muz4nik", "run_id": "0mvvsf0vu-a6e2e1c3", "task_type": "local_bash", "description": "sleep 8; echo bg-done" })
    }

    /// A subagent Claude runs in the background, as its set lists it.
    fn background_subagent() -> Value {
        json!({ "task_id": "a003d84dd2ce0c700", "run_id": "0mvvsf1en-628b362b", "task_type": "local_agent", "description": "Run sleep and echo command" })
    }

    /// What the agent has filed once the subagent handed its result back: the
    /// launching prompt, and the hand-back as the prompt of a turn of its own.
    fn filed_hand_back(launch: &str, task_id: &str) -> String {
        let hand_back = json!({ "type": "user", "uuid": "handback-1", "timestamp": "2026-09-19T14:30:47.000Z", "promptSource": "sdk", "origin": { "kind": "peer", "from": task_id, "senderTaskId": task_id, "body": "[Subagent hand-back] all passed", "handback": true }, "message": { "role": "user", "content": format!("Another Claude session sent a message:\n<agent-message from=\"{task_id}\">\n[Subagent hand-back] all passed\n</agent-message>") } });
        format!("{}{hand_back}\n", filed_launch(launch))
    }

    /// A turn Caffold opened, `messages` sent into it, and the turn ending
    /// before Claude took any of them in. Answers the turn's id and the uuid
    /// the last message went out under.
    async fn steered_too_late(
        client: &ClaudeClient,
        runner: &MockRunnerHandle,
        events: &mut Receiver<ClaudeRuntimeEvent>,
        messages: &[&str],
    ) -> (String, String) {
        let story = running_turn(client, events, "tell a story").await;
        runner.say(SESSION, session_state_frame("running")).await;
        for message in messages {
            client
                .steer_turn(SESSION, &story.id, message, &[])
                .await
                .expect("the message is sent");
        }
        let last = messages.last().expect("a message to send");
        let late = wrote(runner, |frame| {
            frame["message"]["content"][0]["text"] == *last
        })
        .await["uuid"]
            .as_str()
            .expect("the message goes out under a uuid")
            .to_string();
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        next_session_event(events, "turn end").await;
        (story.id, late)
    }

    /// What the agent has filed once it took the late `messages` in: the turn
    /// they were sent into, and the messages as one prompt of a turn of its
    /// own under the last one's uuid, each message a block of its own.
    fn filed_late(story: &str, late: &str, messages: &[&str]) -> String {
        let told = json!({ "type": "user", "uuid": story, "timestamp": "2026-09-19T12:27:40.000Z", "promptSource": "sdk", "message": { "role": "user", "content": [{ "type": "text", "text": "tell a story" }] } });
        let blocks = messages
            .iter()
            .map(|message| json!({ "type": "text", "text": message }))
            .collect::<Vec<_>>();
        let answered = json!({ "type": "user", "uuid": late, "timestamp": "2026-09-19T12:27:58.643Z", "promptSource": "sdk", "message": { "role": "user", "content": blocks } });
        format!("{told}\n{answered}\n")
    }

    /// A turn that backgrounds a subagent and ends while it works: its result
    /// comes, and Claude goes on saying it is running.
    async fn backgrounded_a_subagent(
        client: &ClaudeClient,
        runner: &MockRunnerHandle,
        events: &mut Receiver<ClaudeRuntimeEvent>,
    ) -> String {
        let launch = running_turn(client, events, "launch the subagent").await;
        runner.say(SESSION, session_state_frame("running")).await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        next_session_event(events, "turn end").await;
        launch.id
    }

    /// The same, with Claude saying the subagent started in the background as
    /// task `task_id`.
    async fn backgrounded_a_subagent_as(
        client: &ClaudeClient,
        runner: &MockRunnerHandle,
        events: &mut Receiver<ClaudeRuntimeEvent>,
        task_id: &str,
    ) -> String {
        let launch = running_turn(client, events, "launch the subagent").await;
        runner.say(SESSION, session_state_frame("running")).await;
        runner
            .say(
                SESSION,
                json!({ "type": "system", "subtype": "task_started", "task_id": task_id, "tool_use_id": "toolu_agent", "description": "Run the tests", "task_type": "local_agent", "is_backgrounded": true, "session_id": SESSION }),
            )
            .await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        next_session_event(events, "turn end").await;
        launch.id
    }

    /// What the agent has filed of the turn that launched the subagent.
    fn filed_launch(launch: &str) -> String {
        format!(
            "{}\n",
            json!({ "type": "user", "uuid": launch, "timestamp": "2026-09-19T02:58:32.562Z", "promptSource": "sdk", "message": { "role": "user", "content": [{ "type": "text", "text": "launch the subagent" }] } })
        )
    }

    /// The same, once the agent has filed the report on `task_id` as the
    /// prompt of a turn it began on its own.
    fn filed_report(launch: &str, task_id: &str) -> String {
        filed_report_after(&filed_launch(launch), task_id)
    }

    /// Wait until the session's state reads the way `settled` says.
    async fn until_state(
        client: &ClaudeClient,
        what: &str,
        settled: impl Fn(&SessionState) -> bool,
    ) {
        let session = client.session(SESSION).await.expect("the session");
        tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if settled(&*session.state.lock().await) {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("{what}"));
    }

    #[tokio::test]
    async fn a_turn_caffold_asks_for_on_its_own_account_is_not_the_conversation_working() {
        // A depth change runs as a turn of the agent's, reported as working
        // and then idle like any other. Projected onto the Task, that would
        // show the conversation working, then not, before the person's own
        // turn had begun.
        let (client, runner, mut events) = watching().await;
        runner.say(SESSION, session_state_frame("idle")).await;
        next_session_event(&mut events, "activity change").await;

        let starting = tokio::spawn({
            let client = client.clone();
            async move {
                client
                    .start_turn(
                        SESSION,
                        "run it",
                        &[],
                        &ClaudeTurnOptions {
                            effort: Some("high".to_string()),
                            ..options("opus")
                        },
                    )
                    .await
            }
        });
        wrote(&runner, |frame| {
            frame["message"]["content"][0]["text"] == "/effort high"
        })
        .await;
        runner.say(SESSION, session_state_frame("running")).await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        runner.say(SESSION, session_state_frame("idle")).await;
        starting
            .await
            .expect("the start task finishes")
            .expect("the turn starts once the depth is set");

        let mut reported = Vec::new();
        loop {
            let event = tokio::time::timeout(REPORT_TIMEOUT, events.recv())
                .await
                .expect("the person's turn is reported")
                .expect("the report channel stays open");
            let ClaudeRuntimeEvent::Session(event) = event else {
                continue;
            };
            match event.kind {
                SessionEventKind::ActivityChanged { status } => reported.push(status),
                SessionEventKind::StatusChanged { status } => {
                    reported.push(status);
                    break;
                }
                _ => {}
            }
        }
        assert!(
            reported.iter().all(|status| *status == ThreadStatus::Idle)
                || reported.last()
                    == Some(&ThreadStatus::Active {
                        active_flags: Vec::new()
                    }),
            "{reported:?}"
        );
        assert!(
            !reported[..reported.len() - 1]
                .iter()
                .any(|status| matches!(status, ThreadStatus::Active { .. })),
            "nothing reads as working before the person's turn: {reported:?}"
        );
    }

    #[tokio::test]
    async fn an_unknown_session_activity_leaves_the_last_observation_standing() {
        let (client, runner, mut events) = watching().await;
        runner.say(SESSION, session_state_frame("running")).await;
        next_session_event(&mut events, "activity change").await;

        runner
            .say(SESSION, session_state_frame("mulling_it_over"))
            .await;

        let complaint = next_diagnostic(&mut events).await;
        assert!(complaint.contains("mulling_it_over"), "{complaint}");
        let session = client.session(SESSION).await.expect("the session");
        assert_eq!(
            status_of(&*session.state.lock().await),
            ThreadStatus::Active {
                active_flags: Vec::new(),
            },
        );
    }

    #[tokio::test]
    async fn a_session_activity_without_state_is_diagnostic_only() {
        let (client, runner, mut events) = watching().await;

        runner
            .say(
                SESSION,
                json!({
                    "type": "system",
                    "subtype": "session_state_changed",
                }),
            )
            .await;

        let complaint = next_diagnostic(&mut events).await;
        assert!(complaint.contains("without its state"), "{complaint}");
        let session = client.session(SESSION).await.expect("the session");
        let state = session.state.lock().await;
        assert!(state.activity.is_none());
        assert!(!state.activity_stream_observed);
    }

    #[tokio::test]
    async fn an_unowned_result_requests_history_instead_of_inventing_a_live_turn() {
        let (_client, runner, mut events) = watching().await;

        runner
            .say(
                SESSION,
                assistant_frame(
                    "background-answer",
                    json!([{ "type": "text", "text": "the build is done" }]),
                ),
            )
            .await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;

        let changed = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                match events.recv().await.expect("the report channel stays open") {
                    ClaudeRuntimeEvent::TranscriptChanged { conversation_id } => {
                        return conversation_id;
                    }
                    ClaudeRuntimeEvent::Session(event)
                        if matches!(
                            &event.kind,
                            SessionEventKind::TurnStarted { .. }
                                | SessionEventKind::TurnEnded { .. }
                                | SessionEventKind::ItemChanged { .. }
                        ) =>
                    {
                        panic!("unattributed work must not manufacture a live turn")
                    }
                    _ => {}
                }
            }
        })
        .await
        .expect("the canonical transcript is requested");

        assert_eq!(changed, SESSION);
    }

    #[tokio::test]
    async fn a_successful_result_marks_the_existing_text_of_claudes_finished_message() {
        let (client, runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "please answer").await;
        runner
            .say(
                SESSION,
                assistant_frame(
                    "answer",
                    json!([
                        { "type": "thinking", "thinking": "Checking the details." },
                        { "type": "text", "text": "Here is the answer." }
                    ]),
                ),
            )
            .await;
        next_session_event(&mut events, "item").await;
        let SessionEventKind::ItemChanged { item: original, .. } =
            next_session_event(&mut events, "item").await
        else {
            panic!("the answer")
        };

        runner
            .say(
                SESSION,
                json!({
                    "type": "stream_event", "api_message_id": "answer",
                    "event": { "type": "message_delta", "delta": { "stop_reason": "end_turn" } }
                }),
            )
            .await;
        runner
            .say(
                SESSION,
                json!({
                    "type": "result", "subtype": "success", "is_error": false,
                    "result": "Here is the answer."
                }),
            )
            .await;

        let SessionEventKind::ItemChanged { item, turn_id, .. } =
            next_session_event(&mut events, "item").await
        else {
            panic!("the final answer")
        };
        assert_eq!(turn_id, turn.id);
        assert_eq!(item.id, original.id);
        assert_eq!(item.observed_at_ms, original.observed_at_ms);
        assert!(
            matches!(item.kind, ItemKind::AssistantMessage { text, phase: Some(MessagePhase::Final), .. }
            if text == "Here is the answer.")
        );
        next_session_event(&mut events, "turn end").await;
    }

    #[tokio::test]
    async fn a_result_does_not_mark_text_belonging_to_a_different_native_message() {
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "please answer").await;
        runner
            .say(
                SESSION,
                assistant_frame(
                    "progress",
                    json!([
                        { "type": "text", "text": "Looking into it." }
                    ]),
                ),
            )
            .await;
        next_session_event(&mut events, "item").await;

        runner
            .say(
                SESSION,
                json!({
                    "type": "stream_event", "api_message_id": "unobserved",
                    "event": { "type": "message_delta", "delta": { "stop_reason": "end_turn" } }
                }),
            )
            .await;
        runner
            .say(
                SESSION,
                json!({
                    "type": "result", "subtype": "success", "is_error": false,
                    "result": "Looking into it."
                }),
            )
            .await;

        next_session_event(&mut events, "turn end").await;
        let session = client.session(SESSION).await.expect("the live session");
        let state = session.state.lock().await;
        assert!(matches!(
            &state.turns.last().unwrap().items.last().unwrap().kind,
            ItemKind::AssistantMessage { phase: None, .. }
        ));
    }

    #[tokio::test]
    async fn a_failed_result_does_not_mark_the_message_as_final() {
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "please answer").await;
        runner
            .say(
                SESSION,
                assistant_frame(
                    "answer",
                    json!([
                        { "type": "text", "text": "Looking into it." }
                    ]),
                ),
            )
            .await;
        next_session_event(&mut events, "item").await;

        runner
            .say(
                SESSION,
                json!({
                    "type": "stream_event", "api_message_id": "answer",
                    "event": { "type": "message_delta", "delta": { "stop_reason": "end_turn" } }
                }),
            )
            .await;
        runner
            .say(
                SESSION,
                json!({
                    "type": "result", "subtype": "success", "is_error": true,
                    "result": "Looking into it."
                }),
            )
            .await;

        let SessionEventKind::TurnEnded { turn } =
            next_session_event(&mut events, "turn end").await
        else {
            panic!("the turn ends as failed")
        };
        assert_eq!(turn.status, TurnStatus::Failed);
        let session = client.session(SESSION).await.expect("the live session");
        let state = session.state.lock().await;
        assert!(matches!(
            &state.turns.last().unwrap().items.last().unwrap().kind,
            ItemKind::AssistantMessage { phase: None, .. }
        ));
    }

    #[tokio::test]
    async fn a_session_that_stops_speaking_without_ending_is_one_to_open_again() {
        // The runner killed outright. Nothing says the agent ended, because
        // nothing is left to say it, and what Caffold last heard would go on
        // standing as the state of a conversation it can no longer reach. Said
        // out loud instead, because opening it again is the whole repair — and
        // nothing opens a Task that already looks like one being watched.
        let (client, runner, mut events) = watching().await;

        runner.vanish(SESSION).await;

        let reported = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if let Ok(ClaudeRuntimeEvent::Unreachable {
                    conversation_id, ..
                }) = events.recv().await
                {
                    return conversation_id;
                }
            }
        })
        .await
        .expect("the session says it can no longer be reached");
        assert_eq!(reported, SESSION);
        assert!(
            client.session(SESSION).await.is_none(),
            "and it is no longer one this client holds"
        );
    }

    #[tokio::test]
    async fn a_runner_lost_under_a_running_turn_is_reported_unreachable_and_no_longer_watched() {
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "run it").await;

        runner.vanish(SESSION).await;

        let reported = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                match events.recv().await.expect("the report channel stays open") {
                    ClaudeRuntimeEvent::Unreachable {
                        conversation_id, ..
                    } => return conversation_id,
                    ClaudeRuntimeEvent::Session(event)
                        if matches!(
                            &event.kind,
                            SessionEventKind::TurnStarted { .. }
                                | SessionEventKind::StatusChanged {
                                    status: ThreadStatus::Active { .. },
                                }
                        ) =>
                    {
                        panic!("a lost session cannot report new work: {event:?}")
                    }
                    _ => {}
                }
            }
        })
        .await
        .expect("the lost runner is reported as unreachable");
        assert_eq!(reported, SESSION);
        assert!(
            client.session(SESSION).await.is_none(),
            "and the conversation is no longer one this client holds"
        );
    }

    #[tokio::test]
    async fn an_exit_ends_the_turn_the_agent_left_open() {
        // The agent exiting is the end of whatever it was answering. A turn
        // left open would read as running for as long as the Task is shown,
        // with nothing left to close it.
        let (client, runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "run it").await;

        runner.exit(SESSION, Some(1)).await;

        let SessionEventKind::TurnEnded { turn: ended } =
            next_session_event(&mut events, "turn end").await
        else {
            unreachable!("asked for a turn end");
        };
        assert_eq!(ended.id, turn.id);
        assert_eq!(ended.status, TurnStatus::Failed);
        assert!(ended.completed_at_ms.is_some());
        let SessionEventKind::StatusChanged { status } =
            next_session_event(&mut events, "status change").await
        else {
            unreachable!("asked for a status change");
        };
        assert_eq!(
            status,
            ThreadStatus::Idle,
            "the exit is reported after the turn it ended"
        );
    }

    #[tokio::test]
    async fn a_compaction_is_drawn_while_the_agent_runs_it() {
        let (client, _runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "/compact").await;
        let session = client.session(SESSION).await.unwrap();

        client
            .handle_line(&session, &compacting_frame().to_string())
            .await;
        let SessionEventKind::ItemChanged { turn_id, item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(turn_id, turn.id);
        assert_eq!(item.id, COMPACTING);
        assert_eq!(item.status, ActivityStatus::InProgress);
        assert_eq!(item.kind, ItemKind::ContextCompaction);

        client
            .handle_line(&session, &compacted_frame("success").to_string())
            .await;
        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(item.id, COMPACTING, "the same item, finished");
        assert_eq!(item.status, ActivityStatus::Completed);

        // What the agent says after a compaction is the summary it continues
        // from, which is no more the conversation than the wait was.
        for frame in [
            json!({
                "type":"system", "subtype":"compact_boundary",
                "uuid":"42ee1102-57e2-49d6-a881-d8c373470e70",
                "compact_metadata":{"trigger":"manual","pre_tokens":23700,"post_tokens":2116}
            }),
            json!({
                "type":"user", "uuid":"db9f7dcf-9592-4c4f-a397-ee192949ba6f", "isSynthetic":true,
                "message":{"role":"user","content":[{"type":"text","text":"This session is being continued…"}]}
            }),
            json!({
                "type":"user", "uuid":"91c7f39c-aead-4a56-9d33-38982d2466d6", "isReplay":true,
                "message":{"role":"user","content":"<local-command-stdout>Compacted </local-command-stdout>"}
            }),
        ] {
            client.handle_line(&session, &frame.to_string()).await;
        }
        assert_no_item_reported(&mut events);
    }

    #[tokio::test]
    async fn a_compaction_the_agent_gives_up_on_ends_as_failed() {
        let (client, _runner, mut events) = watching().await;
        running_turn(&client, &mut events, "keep going").await;
        let session = client.session(SESSION).await.unwrap();

        client
            .handle_line(&session, &compacting_frame().to_string())
            .await;
        next_session_event(&mut events, "item").await;
        client
            .handle_line(&session, &compacted_frame("failed").to_string())
            .await;

        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(item.id, COMPACTING);
        assert_eq!(item.status, ActivityStatus::Failed);
    }

    #[tokio::test]
    async fn a_turn_that_ends_mid_compaction_closes_it() {
        let (client, _runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "/compact").await;
        let session = client.session(SESSION).await.unwrap();
        client
            .handle_line(&session, &compacting_frame().to_string())
            .await;
        next_session_event(&mut events, "item").await;

        client
            .handle_line(&session, &result_frame(None).to_string())
            .await;

        let SessionEventKind::ItemChanged { turn_id, item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(turn_id, turn.id);
        assert_eq!(item.id, COMPACTING);
        assert_eq!(item.status, ActivityStatus::Completed);
        next_session_event(&mut events, "turn end").await;

        client
            .handle_line(&session, &compacted_frame("success").to_string())
            .await;
        assert_no_item_reported(&mut events);
    }

    #[tokio::test]
    async fn nothing_but_one_named_compaction_in_an_open_turn_is_drawn() {
        let (client, _runner, mut events) = watching().await;
        let session = client.session(SESSION).await.unwrap();
        client
            .handle_line(&session, &compacting_frame().to_string())
            .await;
        client
            .handle_line(&session, &compacted_frame("success").to_string())
            .await;
        assert_no_item_reported(&mut events);

        running_turn(&client, &mut events, "keep going").await;
        let mut unnamed = compacting_frame();
        unnamed.as_object_mut().unwrap().remove("uuid");
        for frame in [
            json!({ "type":"system", "subtype":"status", "status":"requesting", "uuid":"r-1" }),
            unnamed,
            compacted_frame("success"),
        ] {
            client.handle_line(&session, &frame.to_string()).await;
        }
        let mut diagnostics = Vec::new();
        while let Ok(event) = events.try_recv() {
            match event {
                ClaudeRuntimeEvent::Diagnostic { message } => diagnostics.push(message),
                ClaudeRuntimeEvent::Session(event) => assert!(
                    !matches!(event.kind, SessionEventKind::ItemChanged { .. }),
                    "drew {:?}",
                    event.kind
                ),
                _ => {}
            }
        }
        assert_eq!(
            diagnostics,
            vec![format!(
                "claude {SESSION} reported compacting without naming it"
            )]
        );

        client
            .handle_line(&session, &compacting_frame().to_string())
            .await;
        next_session_event(&mut events, "item").await;
        let mut again = compacting_frame();
        again["uuid"] = json!("another-start");
        client.handle_line(&session, &again.to_string()).await;
        assert_no_item_reported(&mut events);
    }

    const COMPACTING: &str = "de2c21a2-6377-4d8e-91c5-e1f46d2743bc";

    fn compacting_frame() -> Value {
        json!({ "type":"system", "subtype":"status", "status":"compacting", "uuid":COMPACTING })
    }

    fn compacted_frame(result: &str) -> Value {
        json!({
            "type":"system", "subtype":"status", "status":null, "compact_result":result,
            "uuid":"14484315-1c90-4107-9645-cecea9814f7d"
        })
    }

    fn assert_no_item_reported(events: &mut Receiver<ClaudeRuntimeEvent>) {
        while let Ok(event) = events.try_recv() {
            if let ClaudeRuntimeEvent::Session(event) = event {
                assert!(
                    !matches!(event.kind, SessionEventKind::ItemChanged { .. }),
                    "drew {:?}",
                    event.kind
                );
            }
        }
    }

    const EARLIER_TURN: &str = concat!(
        r#"{"type":"user","uuid":"turn-a","timestamp":"2026-09-05T10:00:00.000Z","promptSource":"sdk","message":{"role":"user","content":[{"type":"text","text":"first"}]}}"#,
        "\n",
        r#"{"type":"assistant","uuid":"a-1","timestamp":"2026-09-05T10:00:05.000Z","message":{"id":"msg_a","role":"assistant","content":[{"type":"text","text":"done"}]}}"#,
        "\n",
    );
    const CURRENT_PROMPT: &str = concat!(
        r#"{"type":"user","uuid":"turn-b","timestamp":"2026-09-05T10:01:00.000Z","promptSource":"sdk","message":{"role":"user","content":[{"type":"text","text":"second"}]}}"#,
        "\n",
    );

    /// A session taken up while the agent says it is working, over a file
    /// that so far holds only the turn before.
    async fn taken_up_over(
        projects: &tempfile::TempDir,
    ) -> (ClaudeClient, MockRunnerHandle, Receiver<ClaudeRuntimeEvent>) {
        transcript::plant(projects.path(), CWD, SESSION, EARLIER_TURN);
        let (client, runner, events) = taken_up_running(projects.path().to_path_buf()).await;
        let session = client.session(SESSION).await.expect("the session");
        assert_eq!(
            session.state.lock().await.active_turn.as_deref(),
            Some("turn-a"),
            "hello names the newest turn on disk"
        );
        (client, runner, events)
    }

    #[tokio::test]
    async fn a_taken_up_session_reads_its_turn_again_once_the_agent_speaks() {
        // The agent answers hello before it has written the prompt it is
        // answering, so what the file names at hello can be the turn before.
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = taken_up_over(&projects).await;

        // The prompt the agent is answering reaches the file; then the agent
        // speaks.
        transcript::plant(
            projects.path(),
            CWD,
            SESSION,
            &format!("{EARLIER_TURN}{CURRENT_PROMPT}"),
        );
        runner
            .say(
                SESSION,
                assistant_frame("msg_b", json!([{ "type": "text", "text": "on it" }])),
            )
            .await;

        let SessionEventKind::TurnEnded { turn: superseded } =
            next_session_event(&mut events, "turn end").await
        else {
            unreachable!("asked for a turn end");
        };
        assert_eq!(superseded.id, "turn-a");
        assert_eq!(superseded.status, TurnStatus::Completed);
        let SessionEventKind::TurnStarted { turn: opened } =
            next_session_event(&mut events, "turn start").await
        else {
            unreachable!("asked for a turn start");
        };
        assert_eq!(opened.id, "turn-b");
        assert_eq!(opened.status, TurnStatus::InProgress);
        let SessionEventKind::ItemChanged { turn_id, item, .. } =
            next_session_event(&mut events, "item").await
        else {
            panic!("the opened turn reports its prompt separately");
        };
        assert_eq!(turn_id, opened.id);
        assert!(matches!(&item.kind, ItemKind::UserMessage { text, .. } if text == "second"));
        let answered_in = loop {
            if let SessionEventKind::ItemChanged { turn_id, item, .. } =
                next_session_event(&mut events, "item").await
                && matches!(item.kind, ItemKind::AssistantMessage { .. })
            {
                break turn_id;
            }
        };
        assert_eq!(
            answered_in, "turn-b",
            "what the agent says lands in the turn it is answering"
        );
        let session = client.session(SESSION).await.expect("the session");
        assert!(!session.state.lock().await.turn_read_at_hello);
    }

    #[tokio::test]
    async fn a_compaction_is_not_drawn_in_a_taken_up_turn_nothing_has_confirmed() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, _runner, mut events) = taken_up_over(&projects).await;
        let session = client.session(SESSION).await.expect("the session");

        client
            .handle_line(&session, &compacting_frame().to_string())
            .await;

        while let Ok(event) = events.try_recv() {
            if let ClaudeRuntimeEvent::Session(event) = event
                && let SessionEventKind::ItemChanged { item, .. } = event.kind
            {
                assert_ne!(
                    item.id, COMPACTING,
                    "drawn in a turn that may be the one before"
                );
            }
        }
        let state = session.state.lock().await;
        assert!(state.compacting.is_none());
        assert!(
            state.turn_read_at_hello,
            "the agent's first word still reads the turn again"
        );
    }

    #[tokio::test]
    async fn a_taken_up_session_keeps_the_turn_the_file_confirms() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner, mut events) = taken_up_over(&projects).await;

        runner
            .say(
                SESSION,
                assistant_frame("msg_a2", json!([{ "type": "text", "text": "still on it" }])),
            )
            .await;

        let SessionEventKind::ItemChanged { turn_id, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(turn_id, "turn-a");
        assert!(
            std::iter::from_fn(|| events.try_recv().ok()).all(|event| !matches!(
                event,
                ClaudeRuntimeEvent::Session(event)
                    if matches!(event.kind, SessionEventKind::TurnStarted { .. } | SessionEventKind::TurnEnded { .. })
            )),
            "a turn the file confirms is neither reopened nor ended"
        );
        let session = client.session(SESSION).await.expect("the session");
        assert!(!session.state.lock().await.turn_read_at_hello);
    }

    #[tokio::test]
    async fn a_restart_caffold_asked_for_interrupts_the_turns_it_ends() {
        let (client, _runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "run it").await;

        client
            .restart_runtime()
            .await
            .expect("the runtime restarts");

        let SessionEventKind::TurnEnded { turn: ended } =
            next_session_event(&mut events, "turn end").await
        else {
            unreachable!("asked for a turn end");
        };
        assert_eq!(ended.id, turn.id);
        assert_eq!(ended.status, TurnStatus::Interrupted);
    }

    #[tokio::test]
    async fn a_close_caffold_asked_for_interrupts_the_turn_rather_than_failing_it() {
        let (client, _runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "run it").await;

        client
            .close_conversation(SESSION)
            .await
            .expect("the conversation closes");

        let SessionEventKind::TurnEnded { turn: ended } =
            next_session_event(&mut events, "turn end").await
        else {
            unreachable!("asked for a turn end");
        };
        assert_eq!(ended.id, turn.id);
        assert_eq!(ended.status, TurnStatus::Interrupted);
    }

    #[tokio::test]
    async fn a_session_the_agent_ended_is_reported_idle_and_closed_rather_than_unreachable() {
        // The other half. An agent that exits has said what happened: the
        // conversation is idle with no process behind it, and the next open
        // resumes it.
        let (client, runner, mut events) = watching().await;

        runner.exit(SESSION, Some(0)).await;

        let reported = tokio::time::timeout(REPORT_TIMEOUT, async {
            let mut idle = false;
            loop {
                match events.recv().await.expect("the report channel stays open") {
                    ClaudeRuntimeEvent::Unreachable { .. } => {
                        panic!("an exit is not a runner going away")
                    }
                    ClaudeRuntimeEvent::Session(event)
                        if matches!(
                            &event.kind,
                            SessionEventKind::StatusChanged {
                                status: ThreadStatus::Idle,
                            }
                        ) =>
                    {
                        idle = true;
                    }
                    ClaudeRuntimeEvent::Closed { conversation_id } => {
                        return (idle, conversation_id);
                    }
                    _ => {}
                }
            }
        })
        .await
        .expect("the exit is reported");
        assert_eq!(reported, (true, SESSION.to_string()), "idle, then closed");
        assert!(client.session(SESSION).await.is_none());
    }

    #[tokio::test]
    async fn a_session_caffold_closed_is_not_reported_closed() {
        // Whatever closed it let go on purpose and already knows.
        let (client, _runner, mut events) = watching().await;

        client
            .close_conversation(SESSION)
            .await
            .expect("the conversation closes");
        drop(client);

        // The reader holds the last client, so the reports end with it.
        let closed = tokio::time::timeout(REPORT_TIMEOUT, async {
            let mut closed = false;
            while let Ok(event) = events.recv().await {
                closed |= matches!(event, ClaudeRuntimeEvent::Closed { .. });
            }
            closed
        })
        .await
        .expect("the reader finishes");
        assert!(!closed);
    }

    #[tokio::test]
    async fn a_prompts_reflection_is_not_drawn_and_does_not_rename_the_turn() {
        // A large image earns a resize note: an extra user row the agent adds
        // beside the prompt. The transcript reader leaves it out, and read
        // live it is the same row: not something a person said, and not the
        // agent answering.
        let (client, runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "do you see it?").await;

        runner
            .say(
                SESSION,
                json!({
                    "type": "user",
                    "uuid": "note-row",
                    "timestamp": "2026-08-21T13:38:40.500Z",
                    "message": { "role": "user", "content": [{
                        "type": "text",
                        "text": "[Image: original 2004x410, displayed at 2000x409]",
                    }]},
                }),
            )
            .await;
        runner
            .say(
                SESSION,
                assistant_frame("msg_1", json!([{ "type": "text", "text": "I see it." }])),
            )
            .await;

        let SessionEventKind::ItemChanged { turn_id, item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(
            turn_id, turn.id,
            "the answer belongs to the turn the prompt opened"
        );
        assert!(
            matches!(&item.kind, ItemKind::AssistantMessage { text, .. } if text == "I see it."),
            "the first thing drawn after the prompt is the answer, not the note: {item:?}"
        );
        let watched = client
            .watched_conversation(SESSION)
            .await
            .expect("the conversation is still watched");
        assert!(
            watched.turns[0]
                .items
                .iter()
                .all(|item| !item.id.starts_with("note-row")),
            "the note is not in the turn: {:?}",
            watched.turns[0].items
        );
    }

    #[tokio::test]
    async fn a_turn_carries_the_prompt_and_ends_on_the_agents_answer() {
        let (client, runner, mut events) = watching().await;

        let turn = client
            .start_turn(SESSION, "fix the test", &[], &options("opus"))
            .await
            .expect("the turn starts");

        let heard = runner.prompts(SESSION).await;
        assert_eq!(heard.len(), 1, "one prompt, written once");
        assert_eq!(
            heard[0]["message"]["content"][0]["text"], "fix the test",
            "{:?}",
            heard[0]
        );
        assert_eq!(turn.status, TurnStatus::InProgress);

        runner.say(SESSION, result_frame(Some("end_turn"))).await;

        let SessionEventKind::TurnEnded { turn: ended } =
            next_session_event(&mut events, "turn end").await
        else {
            unreachable!("asked for a turn end");
        };
        assert_eq!(
            ended.id, turn.id,
            "the turn that ended is the one that began"
        );
        assert_eq!(ended.status, TurnStatus::Completed);
        assert!(ended.completed_at_ms.is_some());
    }

    #[tokio::test]
    async fn a_turn_is_called_what_caffold_named_the_prompt_and_the_agent_is_told_the_name() {
        // The name is the whole point: the agent files the prompt under it, so
        // it is what the transcript will know this turn by, and a Caffold that
        // restarts reads this turn back as this turn rather than as one more
        // just like it.
        let (client, runner, _events) = watching().await;

        let turn = client
            .start_turn(SESSION, "fix the test", &[], &options("opus"))
            .await
            .expect("the turn starts");

        let heard = runner.prompts(SESSION).await;
        assert_eq!(heard.len(), 1, "the prompt was written once, not twice");
        assert_eq!(heard[0]["uuid"], turn.id.as_str(), "{:?}", heard[0]);
        assert!(
            uuid::Uuid::parse_str(&turn.id).is_ok(),
            "a name of Caffold's own: {}",
            turn.id
        );
        assert_eq!(turn.items[0].id, format!("{}:prompt", turn.id));
        assert!(matches!(
            &turn.items[0].kind,
            ItemKind::UserMessage { text, .. } if text == "fix the test"
        ));
    }

    #[tokio::test]
    async fn a_picture_sent_with_a_prompt_belongs_to_the_turn_it_started() {
        // Until now Caffold showed one from an event of its own, which lives in
        // the backend rather than in the conversation and dies with it. The
        // turn carrying it is what survives being read back.
        let (client, runner, _events) = watching().await;
        let picture = "data:image/png;base64,aGVsbG8=".to_string();

        let turn = client
            .start_turn(
                SESSION,
                "what is this",
                std::slice::from_ref(&picture),
                &options("opus"),
            )
            .await
            .expect("the turn starts");

        let ItemKind::UserMessage { text, content } = &turn.items[0].kind else {
            panic!("the prompt is what a person said: {:?}", turn.items[0].kind);
        };
        assert_eq!(text, "what is this", "the words are the words");
        assert_eq!(
            content,
            &vec![
                MessageContent::Text {
                    text: "what is this".to_string()
                },
                MessageContent::Image {
                    url: picture.clone()
                },
            ]
        );

        // And it reached the agent as a picture rather than as its data URL.
        let heard = runner.prompts(SESSION).await;
        let blocks = heard[0]["message"]["content"]
            .as_array()
            .expect("content")
            .clone();
        assert_eq!(blocks[1]["type"], "image");
        assert_eq!(blocks[1]["source"]["media_type"], "image/png");
    }

    #[tokio::test]
    async fn a_prompt_handed_back_by_an_older_session_changes_nothing() {
        // A session an earlier Caffold started with `--replay-user-messages`
        // hands every prompt back. What it hands back is the name Caffold gave
        // the prompt, so there is nothing to learn from it and nothing to draw
        // twice.
        let (client, runner, mut events) = watching().await;
        runner.hand_prompts_back(SESSION).await;

        let turn = running_turn(&client, &mut events, "fix the test").await;
        runner
            .say(
                SESSION,
                assistant_frame("msg_1", json!([{ "type": "text", "text": "done" }])),
            )
            .await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;

        let ended = loop {
            match next_session_event(&mut events, "turn end").await {
                SessionEventKind::TurnEnded { turn } => break turn,
                SessionEventKind::TurnStarted { turn } => {
                    panic!("the handed-back prompt opened a second turn: {turn:?}")
                }
                SessionEventKind::ItemChanged { item, .. }
                    if matches!(item.kind, ItemKind::UserMessage { .. }) =>
                {
                    panic!("the handed-back prompt was drawn again: {item:?}")
                }
                _ => {}
            }
        };
        assert_eq!(ended.id, turn.id);
        assert_eq!(ended.status, TurnStatus::Completed);
        // The loop above rejects any replayed user item. Lifecycle reports do
        // not carry a second copy of the conversation's items.
    }

    #[tokio::test]
    async fn a_failure_of_the_agents_own_is_drawn_as_a_failure_not_as_the_agent_talking() {
        // The frames are what a session really says when the API cannot be
        // reached: a `<synthetic>` assistant message marked
        // `is_api_error_message`, then a result that is an error while its
        // subtype still says success — so the turn must fail by reading
        // `is_error`, never the subtype.
        let (client, runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "run it").await;

        runner
            .say(
                SESSION,
                json!({
                    "type": "assistant",
                    "uuid": "frame-err",
                    "error": "server_error",
                    "is_api_error_message": true,
                    "message": {
                        "id": "7a308aee-16a8-4321-b39a-a70bb8d6891f",
                        "model": "<synthetic>",
                        "role": "assistant",
                        "content": [{
                            "type": "text",
                            "text": "API Error: Connection refused — a firewall or proxy may be blocking it (ConnectionRefused)",
                        }],
                    },
                }),
            )
            .await;

        let item = loop {
            if let SessionEventKind::ItemChanged { item, .. } =
                next_session_event(&mut events, "item").await
            {
                break item;
            }
        };
        assert!(
            matches!(&item.kind, ItemKind::Failure { text } if text.starts_with("API Error")),
            "{item:?}"
        );

        runner
            .say(
                SESSION,
                json!({
                    "type": "result",
                    "subtype": "success",
                    "is_error": true,
                    "terminal_reason": "api_error",
                    "stop_reason": null,
                }),
            )
            .await;
        let ended = loop {
            if let SessionEventKind::TurnEnded { turn } =
                next_session_event(&mut events, "turn end").await
            {
                break turn;
            }
        };
        assert_eq!(ended.id, turn.id);
        assert_eq!(ended.status, TurnStatus::Failed);
    }

    #[tokio::test]
    async fn what_the_agent_says_and_does_reaches_the_conversation_as_it_happens() {
        let (client, runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "run it").await;

        runner
            .say(
                SESSION,
                assistant_frame(
                    "msg_1",
                    json!([
                        { "type": "thinking", "thinking": "Running the tests next." },
                        { "type": "tool_use", "id": "toolu_1", "name": "Bash",
                          "input": { "command": "cargo test" } },
                    ]),
                ),
            )
            .await;

        let SessionEventKind::ItemChanged { turn_id, item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(
            turn_id, turn.id,
            "an item belongs to the turn that was running"
        );
        assert!(
            matches!(
                &item.kind,
                ItemKind::AssistantMessage { text, .. } if text == "Running the tests next."
            ),
            "{item:?}"
        );

        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(item.id, "toolu_1");
        assert_eq!(item.status, ActivityStatus::InProgress);
    }

    #[tokio::test]
    async fn one_message_split_across_frames_keeps_every_part_it_said() {
        // Measured against CLI 2.1.236: thinking arrives in one frame and the
        // answer in the next, both under one message identifier and both
        // numbering their blocks from zero. Counting on across the message
        // keeps the answer from taking the place of the thinking.
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "run it").await;

        let mut thinking = assistant_frame(
            "msg_1",
            json!([{ "type": "thinking", "thinking": "Checking the callers." }]),
        );
        thinking["uuid"] = json!("frame-thinking");
        let mut answer = assistant_frame("msg_1", json!([{ "type": "text", "text": "ok" }]));
        answer["uuid"] = json!("frame-answer");
        runner.say(SESSION, thinking).await;
        runner.say(SESSION, answer).await;

        let SessionEventKind::ItemChanged { item: first, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        let SessionEventKind::ItemChanged { item: second, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };

        assert_ne!(
            first.id, second.id,
            "two things the agent said are two items, not one said twice"
        );
        assert_eq!(
            (first.id.as_str(), second.id.as_str()),
            ("msg_1:0", "msg_1:1")
        );
        let ItemKind::AssistantMessage { text, .. } = &first.kind else {
            panic!("the note the agent wrote on the way: {first:?}");
        };
        assert_eq!(text, "Checking the callers.");
        let ItemKind::AssistantMessage { text, .. } = &second.kind else {
            panic!("an assistant message");
        };
        assert_eq!(text, "ok");
    }

    #[tokio::test]
    async fn a_claude_reply_grows_with_each_piece_it_writes() {
        let (client, _runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "explain").await;
        let session = client.session(SESSION).await.unwrap();

        for frame in [
            piece("msg_1", block_start(0, "text")),
            piece("msg_1", text_piece(0, "Hel")),
            piece("msg_1", text_piece(0, "lo")),
            assistant_frame("msg_1", json!([{ "type": "text", "text": "Hello" }])),
        ] {
            client.handle_line(&session, &frame.to_string()).await;
        }

        let mut shown = Vec::new();
        for _ in 0..3 {
            let SessionEventKind::ItemChanged { turn_id, item, .. } =
                next_session_event(&mut events, "item").await
            else {
                unreachable!("asked for an item");
            };
            assert_eq!(turn_id, turn.id);
            let ItemKind::AssistantMessage { text, .. } = item.kind else {
                panic!("an answer: {item:?}");
            };
            shown.push((item.id, text, item.status));
        }
        assert_eq!(
            shown,
            [
                ("msg_1:0".into(), "Hel".into(), ActivityStatus::InProgress),
                ("msg_1:0".into(), "Hello".into(), ActivityStatus::InProgress),
                ("msg_1:0".into(), "Hello".into(), ActivityStatus::Completed),
            ]
        );
    }

    #[tokio::test]
    async fn a_progress_note_in_a_thinking_block_grows_like_an_answer() {
        let (client, _runner, mut events) = watching().await;
        running_turn(&client, &mut events, "fix it").await;
        let session = client.session(SESSION).await.unwrap();

        for frame in [
            piece("msg_1", block_start(0, "thinking")),
            piece(
                "msg_1",
                json!({ "type": "content_block_delta", "index": 0,
                        "delta": { "type": "signature_delta", "signature": "abc" } }),
            ),
        ] {
            client.handle_line(&session, &frame.to_string()).await;
        }
        assert_no_item_reported(&mut events);

        for frame in [
            piece("msg_1", thinking_piece(0, "Checking the callers")),
            assistant_frame(
                "msg_1",
                json!([{ "type": "thinking", "thinking": "Checking the callers" }]),
            ),
        ] {
            client.handle_line(&session, &frame.to_string()).await;
        }
        for status in [ActivityStatus::InProgress, ActivityStatus::Completed] {
            let SessionEventKind::ItemChanged { item, .. } =
                next_session_event(&mut events, "item").await
            else {
                unreachable!("asked for an item");
            };
            assert_eq!((item.id.as_str(), item.status), ("msg_1:0", status));
            assert!(
                matches!(&item.kind, ItemKind::AssistantMessage { text, .. } if text == "Checking the callers"),
                "{item:?}"
            );
        }
    }

    #[tokio::test]
    async fn thinking_and_the_answer_after_it_are_numbered_across_frames() {
        let (client, _runner, mut events) = watching().await;
        running_turn(&client, &mut events, "explain").await;
        let session = client.session(SESSION).await.unwrap();

        let mut thinking =
            assistant_frame("msg_1", json!([{ "type": "thinking", "thinking": "" }]));
        thinking["uuid"] = json!("frame-thinking");
        let mut answer = assistant_frame("msg_1", json!([{ "type": "text", "text": "ok" }]));
        answer["uuid"] = json!("frame-answer");
        for frame in [
            piece("msg_1", block_start(0, "thinking")),
            thinking,
            piece("msg_1", block_start(1, "text")),
            piece("msg_1", text_piece(1, "ok")),
            answer,
        ] {
            client.handle_line(&session, &frame.to_string()).await;
        }

        let mut shown = Vec::new();
        for _ in 0..3 {
            let SessionEventKind::ItemChanged { item, .. } =
                next_session_event(&mut events, "item").await
            else {
                unreachable!("asked for an item");
            };
            shown.push((item.id, item.status));
        }
        assert_eq!(
            shown,
            [
                ("msg_1:0".into(), ActivityStatus::Completed),
                ("msg_1:1".into(), ActivityStatus::InProgress),
                ("msg_1:1".into(), ActivityStatus::Completed),
            ]
        );
    }

    #[tokio::test]
    async fn a_block_keeps_the_number_its_pieces_gave_it_on_a_backend_that_took_over() {
        // A backend replaced between two blocks of one message has not seen
        // the first. The pieces of the next still number it within the
        // message, which is the name the transcript gives it.
        let (client, _runner, mut events) = watching().await;
        running_turn(&client, &mut events, "explain").await;
        let session = client.session(SESSION).await.unwrap();

        for frame in [
            piece("msg_1", block_start(1, "text")),
            piece("msg_1", text_piece(1, "ok")),
            assistant_frame("msg_1", json!([{ "type": "text", "text": "ok" }])),
            assistant_frame(
                "msg_1",
                json!([{ "type": "tool_use", "id": "toolu_1", "name": "Bash",
                         "input": { "command": "true" } }]),
            ),
            assistant_frame("msg_1", json!([{ "type": "text", "text": "after" }])),
        ] {
            client.handle_line(&session, &frame.to_string()).await;
        }

        let mut ids = Vec::new();
        for _ in 0..4 {
            let SessionEventKind::ItemChanged { item, .. } =
                next_session_event(&mut events, "item").await
            else {
                unreachable!("asked for an item");
            };
            ids.push(item.id);
        }
        assert_eq!(ids, ["msg_1:1", "msg_1:1", "toolu_1", "msg_1:3"]);
    }

    #[tokio::test]
    async fn a_tool_call_between_answers_keeps_the_count() {
        let (client, _runner, mut events) = watching().await;
        running_turn(&client, &mut events, "run it").await;
        let session = client.session(SESSION).await.unwrap();

        for frame in [
            assistant_frame("msg_1", json!([{ "type": "text", "text": "Running it." }])),
            assistant_frame(
                "msg_1",
                json!([{ "type": "tool_use", "id": "toolu_1", "name": "Bash",
                         "input": { "command": "true" } }]),
            ),
            piece("msg_1", block_start(2, "text")),
            piece("msg_1", text_piece(2, "Then this.")),
            assistant_frame("msg_1", json!([{ "type": "text", "text": "Then this." }])),
            piece("msg_2", block_start(0, "text")),
            piece("msg_2", text_piece(0, "Done.")),
        ] {
            client.handle_line(&session, &frame.to_string()).await;
        }

        let mut ids = Vec::new();
        for _ in 0..5 {
            let SessionEventKind::ItemChanged { item, .. } =
                next_session_event(&mut events, "item").await
            else {
                unreachable!("asked for an item");
            };
            ids.push(item.id);
        }
        assert_eq!(ids, ["msg_1:0", "toolu_1", "msg_1:2", "msg_1:2", "msg_2:0"]);
    }

    #[tokio::test]
    async fn pieces_from_a_subagent_or_outside_a_watched_turn_are_not_shown() {
        let (client, _runner, mut events) = watching().await;
        let session = client.session(SESSION).await.unwrap();
        for frame in [
            piece("msg_1", block_start(0, "text")),
            piece("msg_1", text_piece(0, "No turn is open.")),
        ] {
            client.handle_line(&session, &frame.to_string()).await;
        }
        assert_no_item_reported(&mut events);

        running_turn(&client, &mut events, "delegate").await;
        let mut started = piece("msg_sub", block_start(0, "text"));
        started["parent_tool_use_id"] = json!("toolu_task");
        let mut said = piece("msg_sub", text_piece(0, "A subagent's words."));
        said["parent_tool_use_id"] = json!("toolu_task");
        for frame in [started, said] {
            client.handle_line(&session, &frame.to_string()).await;
        }
        assert_no_item_reported(&mut events);
    }

    #[tokio::test]
    async fn an_abandoned_block_stays_as_its_pieces_left_it() {
        // A stop can leave a block the agent started and never finished: no
        // finished frame comes for it, and nothing more is said about it.
        let (client, _runner, mut events) = watching().await;
        running_turn(&client, &mut events, "write an essay").await;
        let session = client.session(SESSION).await.unwrap();
        for frame in [
            piece("msg_1", block_start(0, "thinking")),
            piece("msg_1", thinking_piece(0, "Outlining the essay")),
        ] {
            client.handle_line(&session, &frame.to_string()).await;
        }
        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(
            (item.id.as_str(), item.status),
            ("msg_1:0", ActivityStatus::InProgress)
        );

        client
            .handle_line(&session, &result_frame(Some("interrupt")).to_string())
            .await;
        next_session_event(&mut events, "turn end").await;

        client
            .handle_line(
                &session,
                &piece("msg_1", thinking_piece(0, " late")).to_string(),
            )
            .await;
        assert_no_item_reported(&mut events);
    }

    #[tokio::test]
    async fn a_message_reads_back_from_the_transcript_under_the_names_it_was_shown_by() {
        // The transcript writes the frames the stream sent, one row each.
        // Read either way, the same message has the same items.
        let said = [
            json!({ "type": "assistant", "uuid": "row-thinking", "timestamp": "2026-11-21T06:00:01.000Z",
                    "message": { "id": "msg_1", "role": "assistant",
                                 "content": [{ "type": "thinking", "thinking": "" }] } }),
            json!({ "type": "assistant", "uuid": "row-answer", "timestamp": "2026-11-21T06:00:02.000Z",
                    "message": { "id": "msg_1", "role": "assistant",
                                 "content": [{ "type": "text", "text": "Running it." }] } }),
            json!({ "type": "assistant", "uuid": "row-tool", "timestamp": "2026-11-21T06:00:03.000Z",
                    "message": { "id": "msg_1", "role": "assistant",
                                 "content": [{ "type": "tool_use", "id": "toolu_1", "name": "Bash",
                                               "input": { "command": "true" } }] } }),
            json!({ "type": "assistant", "uuid": "row-done", "timestamp": "2026-11-21T06:00:04.000Z",
                    "message": { "id": "msg_2", "role": "assistant",
                                 "content": [{ "type": "text", "text": "Done." }] } }),
        ];

        let (client, _runner, mut events) = watching().await;
        running_turn(&client, &mut events, "run it").await;
        let session = client.session(SESSION).await.unwrap();
        for frame in &said {
            client.handle_line(&session, &frame.to_string()).await;
        }
        let mut live = Vec::new();
        for _ in 0..said.len() {
            let SessionEventKind::ItemChanged { item, .. } =
                next_session_event(&mut events, "item").await
            else {
                unreachable!("asked for an item");
            };
            live.push(item.id);
        }

        let projects = tempfile::tempdir().unwrap();
        let prompt = json!({ "type": "user", "uuid": "turn-1", "timestamp": "2026-11-21T06:00:00.000Z",
                             "promptSource": "sdk",
                             "message": { "role": "user", "content": [{ "type": "text", "text": "run it" }] } });
        let file = std::iter::once(&prompt)
            .chain(said.iter())
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n");
        transcript::plant(projects.path(), CWD, SESSION, &file);
        let path = transcript::locate(projects.path(), CWD, SESSION).expect("the planted file");
        let reading = transcript::read(&path, None, 8).expect("a readable transcript");
        let read_back: Vec<String> = reading.page.turns[0]
            .items
            .iter()
            .skip(1)
            .map(|item| item.id.clone())
            .collect();

        assert_eq!(live, ["msg_1:0", "msg_1:1", "toolu_1", "msg_2:0"]);
        assert_eq!(read_back, live);
    }

    fn piece(message_id: &str, event: Value) -> Value {
        json!({
            "type": "stream_event", "uuid": "piece", "session_id": SESSION,
            "parent_tool_use_id": null, "api_message_id": message_id, "event": event,
        })
    }

    fn block_start(index: usize, kind: &str) -> Value {
        json!({ "type": "content_block_start", "index": index,
                "content_block": { "type": kind, "text": "", "thinking": "" } })
    }

    fn text_piece(index: usize, text: &str) -> Value {
        json!({ "type": "content_block_delta", "index": index,
                "delta": { "type": "text_delta", "text": text } })
    }

    fn thinking_piece(index: usize, thinking: &str) -> Value {
        json!({ "type": "content_block_delta", "index": index,
                "delta": { "type": "thinking_delta", "thinking": thinking } })
    }

    #[tokio::test]
    async fn a_subagents_work_does_not_join_the_turn_a_person_is_watching() {
        // A subagent writes a conversation of its own. Folding it in would
        // interleave two conversations under one turn.
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "delegate it").await;

        let mut nested =
            assistant_frame("msg_nested", json!([{ "type": "text", "text": "inner" }]));
        nested["parent_tool_use_id"] = json!("toolu_task");
        runner.say(SESSION, nested).await;
        runner
            .say(
                SESSION,
                assistant_frame("msg_own", json!([{ "type": "text", "text": "outer" }])),
            )
            .await;

        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        let ItemKind::AssistantMessage { text, .. } = &item.kind else {
            panic!("an assistant message");
        };
        assert_eq!(
            text, "outer",
            "the first item to arrive is the one this conversation said"
        );
    }

    #[tokio::test]
    async fn work_a_person_refused_reads_as_refused_rather_than_as_failed() {
        // The agent reports a refusal as a failed tool result, which is what it
        // is from where the agent stands. Caffold is what refused, so Caffold
        // is what can tell the two apart.
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "run it").await;
        runner
            .say(
                SESSION,
                assistant_frame(
                    "msg_1",
                    json!([{ "type": "tool_use", "id": "toolu_7", "name": "Bash",
                            "input": { "command": "rm -rf build" } }]),
                ),
            )
            .await;
        let _started = next_session_event(&mut events, "item").await;
        runner
            .say(
                SESSION,
                json!({
                    "type": "control_request",
                    "request_id": "req-1",
                    "request": {
                        "subtype": "can_use_tool",
                        "tool_name": "Bash",
                        "input": { "command": "rm -rf build" },
                        "tool_use_id": "toolu_7",
                    },
                }),
            )
            .await;
        next_approval(&mut events).await;

        client
            .resolve_approval(SESSION, "req-1", ApprovalDecision::Deny)
            .await
            .expect("the approval is answered");
        runner
            .say(
                SESSION,
                json!({
                    "type": "user",
                    "uuid": "frame-result",
                    "message": {
                        "role": "user",
                        "content": [{
                            "type": "tool_result",
                            "tool_use_id": "toolu_7",
                            "content": "A person declined this.",
                            "is_error": true,
                        }],
                    },
                }),
            )
            .await;

        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(item.id, "toolu_7");
        assert_eq!(
            item.status,
            ActivityStatus::Declined,
            "the work did not fail; a person refused it"
        );
    }

    #[tokio::test]
    async fn a_request_caffold_did_not_register_for_is_answered_rather_than_left_to_block() {
        // A hook callback still needs a response even though Caffold registers no hooks.
        let (client, runner, _events) = watching().await;
        client
            .start_turn(SESSION, "run it", &[], &options("opus"))
            .await
            .unwrap();

        runner
            .say(
                SESSION,
                json!({
                    "type": "control_request",
                    "request_id": "hook-1",
                    "request": { "subtype": "hook_callback" },
                }),
            )
            .await;

        let answered = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if runner
                    .heard(SESSION)
                    .await
                    .iter()
                    .any(|frame| frame["response"]["request_id"] == "hook-1")
                {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        assert!(
            answered.is_ok(),
            "an unregistered request must still be answered"
        );
    }

    #[tokio::test]
    async fn what_a_turn_cost_is_reported_in_caffolds_words() {
        let (client, runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "run it").await;

        runner.say(SESSION, result_frame(Some("end_turn"))).await;

        let SessionEventKind::UsageReported { turn_id, usage } =
            next_session_event(&mut events, "usage").await
        else {
            unreachable!("asked for usage");
        };
        assert_eq!(turn_id, turn.id);
        assert_eq!(usage.last.input_tokens, 10);
        assert_eq!(usage.last.output_tokens, 40);
        assert_eq!(usage.last.cached_input_tokens, 100);
        assert_eq!(usage.model_context_window, Some(200_000));
        assert_eq!(
            usage.last.reasoning_output_tokens, 0,
            "the agent counts thinking inside its output, so counting it again would double it"
        );
    }

    #[tokio::test]
    async fn opening_a_conversation_and_ending_a_turn_each_ask_how_full_the_context_is() {
        let (client, runner, mut events) = watching().await;
        let opened = next_session_event(&mut events, "context").await;
        let counted = SessionEventKind::ContextReported {
            context: ContextUsage {
                used_tokens: 21_586,
                window_tokens: 200_000,
            },
        };
        assert_eq!(opened, counted);

        running_turn(&client, &mut events, "run it").await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;

        assert_eq!(next_session_event(&mut events, "context").await, counted);
        let asks = runner
            .heard(SESSION)
            .await
            .into_iter()
            .filter(|frame| frame["request"]["subtype"] == "get_context_usage")
            .collect::<Vec<_>>();
        assert_eq!(asks.len(), 2);
        assert!(asks.iter().all(|ask| ask["request"]["detail"] == "summary"));
    }

    #[tokio::test]
    async fn every_response_the_agent_streams_asks_how_full_the_context_is() {
        let (client, runner, mut events) = watching().await;
        let counted = next_session_event(&mut events, "context").await;
        running_turn(&client, &mut events, "run it").await;
        let session = client.session(SESSION).await.unwrap();
        let asked = || session.context_asks.load(Ordering::Relaxed);
        assert_eq!(asked(), 1, "the open's own ask");

        runner
            .say(
                SESSION,
                assistant_frame(
                    "msg_1",
                    json!([{ "type": "tool_use", "id": "toolu_7", "name": "Bash",
                            "input": { "command": "ls" } }]),
                ),
            )
            .await;
        next_session_event(&mut events, "item").await;
        assert_eq!(asked(), 2, "a response asks while the turn runs");
        assert_eq!(next_session_event(&mut events, "context").await, counted);

        runner
            .say(
                SESSION,
                json!({
                    "type": "user",
                    "uuid": "frame-result",
                    "message": {
                        "role": "user",
                        "content": [{
                            "type": "tool_result",
                            "tool_use_id": "toolu_7",
                            "content": "src",
                        }],
                    },
                }),
            )
            .await;
        let mut nested =
            assistant_frame("msg_nested", json!([{ "type": "text", "text": "inner" }]));
        nested["parent_tool_use_id"] = json!("toolu_task");
        runner.say(SESSION, nested).await;
        runner
            .say(
                SESSION,
                assistant_frame("msg_2", json!([{ "type": "text", "text": "done" }])),
            )
            .await;
        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(item.id, "toolu_7", "the tool's result, read in order");
        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert!(matches!(item.kind, ItemKind::AssistantMessage { .. }));
        assert_eq!(
            asked(),
            3,
            "a tool's result and a subagent's response are not the agent answering"
        );
    }

    #[tokio::test]
    async fn only_the_newest_answer_with_a_response_behind_it_is_reported() {
        let (client, _runner, mut events) = watching().await;
        // The open's own ask, answered before any of these are.
        next_session_event(&mut events, "context").await;
        let session = client.session(SESSION).await.unwrap();
        let older = session.context_asks.fetch_add(1, Ordering::Relaxed) + 1;
        let newer = session.context_asks.fetch_add(1, Ordering::Relaxed) + 1;
        let answer = |cache_read: u64| {
            json!({
                "totalTokens": 99_999,
                "maxTokens": 200_000,
                "apiUsage": {
                    "input_tokens": 10,
                    "output_tokens": 360,
                    "cache_creation_input_tokens": 969,
                    "cache_read_input_tokens": cache_read,
                },
            })
        };

        client
            .report_context_answer(&session, newer, answer(59_021))
            .await;
        client
            .report_context_answer(&session, older, answer(39_021))
            .await;
        // Before its first response a session answers with no usage at all.
        client
            .report_context_answer(
                &session,
                newer + 1,
                json!({ "totalTokens": 29_669, "maxTokens": 200_000, "apiUsage": null }),
            )
            .await;
        client
            .report_context_answer(&session, newer + 2, json!({ "percentage": 30 }))
            .await;

        let reported = std::iter::from_fn(|| events.try_recv().ok())
            .filter_map(|event| match event {
                ClaudeRuntimeEvent::Session(event) => match event.kind {
                    SessionEventKind::ContextReported { context } => Some(context),
                    _ => None,
                },
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(
            reported,
            vec![ContextUsage {
                used_tokens: 60_000,
                window_tokens: 200_000,
            }],
            "the last response's input, cached or not; never the estimate"
        );
    }

    #[tokio::test]
    async fn an_agent_answering_for_another_conversation_is_reported() {
        // Forcing the identifier is what keeps a Task, a runner session, and a
        // Claude session one name. An agent that answers under a different one
        // means this Task is watching somebody else's conversation.
        let (client, runner) = ClaudeClient::mock();
        let mut events = client.subscribe();
        runner
            .greet_next_session_with(vec![init_frame("a-different-conversation")])
            .await;

        client
            .open_conversation(SESSION, CWD, None, &ClaudeTurnOptions::default())
            .await
            .expect("the conversation opens");

        let complaint = next_diagnostic(&mut events).await;
        assert!(
            complaint.contains("a-different-conversation"),
            "{complaint}"
        );
        assert!(complaint.contains(SESSION), "{complaint}");
    }

    #[tokio::test]
    async fn an_installation_below_the_minimum_says_so() {
        let (client, runner) = ClaudeClient::mock();
        let mut events = client.subscribe();
        let mut greeting = init_frame(SESSION);
        greeting["claude_code_version"] = json!("2.0.1");
        runner.greet_next_session_with(vec![greeting]).await;

        client
            .open_conversation(SESSION, CWD, None, &ClaudeTurnOptions::default())
            .await
            .expect("the conversation opens");

        let complaint = next_diagnostic(&mut events).await;
        assert!(complaint.contains("2.0.1"), "{complaint}");
        assert!(
            complaint.contains(MINIMUM_SUPPORTED_CLAUDE_CLI_VERSION),
            "{complaint}"
        );
    }

    #[tokio::test]
    async fn an_agent_that_exits_leaves_the_conversation_idle_and_unwatched() {
        // The process is the conversation. When it goes, so does the turn it
        // was running, and a Task still shown as working would be waiting on
        // nobody.
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "run it").await;

        runner.exit(SESSION, Some(1)).await;

        let SessionEventKind::StatusChanged { status } =
            next_session_event(&mut events, "status change").await
        else {
            unreachable!("asked for a status change");
        };
        assert_eq!(status, ThreadStatus::Idle);
        assert!(
            matches!(
                client
                    .start_turn(SESSION, "again", &[], &options("opus"))
                    .await,
                Err(ClaudeError::NotWatching(_))
            ),
            "a session nobody holds is not one a prompt can reach"
        );
    }

    #[tokio::test]
    async fn a_frame_this_release_cannot_read_does_not_end_the_session() {
        // The union grows on minor releases, and a session that fell over on
        // the first unknown line would take the conversation with it.
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "run it").await;

        runner
            .say(SESSION, json!({ "type": "memory_recall", "detail": {} }))
            .await;
        runner
            .say(
                SESSION,
                assistant_frame("msg_1", json!([{ "type": "text", "text": "still here" }])),
            )
            .await;

        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        let ItemKind::AssistantMessage { text, .. } = &item.kind else {
            panic!("an assistant message");
        };
        assert_eq!(text, "still here");
    }
}
