//! What a Task's conversation is made of, in Caffold's words.
//!
//! A driver reads its agent's transcript and produces these types. Nothing
//! above the driver sees what the agent actually sent, so the conversation the
//! browser renders keeps its shape when an agent changes its own.
//!
//! The vocabulary is deliberately the size of what Caffold renders and no
//! larger. An item gets its own kind because a surface draws it differently —
//! a command has output to inspect, a file change has paths to open. A tool
//! the agent called is a [`ItemKind::ToolCall`], with what the agent passed it
//! and what came back, the agent compacting its context is a
//! [`ItemKind::ContextCompaction`], and the agent pausing for a time it chose
//! is a [`ItemKind::Wait`]. Anything else the agent did is
//! [`ItemKind::OtherWork`], carrying the name the agent used, because that is
//! all Caffold can honestly say about work whose meaning belongs to the
//! harness that did it.
//!
//! That fallback is what makes the vocabulary safe to hold still. Agents grow
//! new kinds of work constantly; each one arrives here as other work rather
//! than as a parse failure or a silently dropped item.
//!
//! A conversation is also read live. An agent Caffold is watching reports what
//! it is doing as it does it, and [`SessionEvent`] is that report in the same
//! vocabulary — so what appears on screen while a turn runs and what is read
//! back afterwards are the same thing said twice.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Something an agent reported while Caffold was watching.
///
/// Several parts of Caffold act on one of these: the conversation appears on
/// screen, the Task list learns when work last happened, a finished turn
/// notifies a phone, and an approval nobody can answer any more goes away. They
/// read one report rather than each interpreting the agent's own.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SessionEvent {
    pub(crate) thread_id: String,
    pub(crate) kind: SessionEventKind,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum SessionEventKind {
    /// The agent opened a conversation Caffold had not seen loaded.
    ConversationStarted {
        conversation: Conversation,
    },
    /// The driver discarded its display conversation and reconstructed it.
    /// Old identities are no longer members, including outside this first page.
    ConversationReplaced {
        turns_page: TurnPage,
    },
    StatusChanged {
        status: ThreadStatus,
    },
    /// The agent's current activity, observed independently of its turn
    /// lifecycle.
    ///
    /// This changes what a Task displays without establishing, ending, or
    /// identifying a turn. Drivers whose status and turn lifecycle arrive as
    /// one fact continue to report `StatusChanged` instead.
    ActivityChanged {
        status: ThreadStatus,
    },
    /// The agent started work in the background, or the last of it ended.
    BackgroundWorkChanged {
        background_work: BackgroundWork,
    },
    /// The agent renamed the conversation, or cleared its name.
    TitleChanged {
        title: Option<String>,
    },
    /// What the agent says its own settings now are.
    ///
    /// These stay in the agent's words. A permission mode is the one piece of
    /// this vocabulary Caffold has not decided across agents — Codex resolves
    /// three modes from five configuration values and names a sandbox profile,
    /// Claude offers six modes and no profile at all — and inventing a shared
    /// meaning before a second agent is running would be guessing.
    SettingsChanged {
        settings: super::TurnOptions,
    },
    TurnStarted {
        turn: TurnState,
    },
    TurnEnded {
        turn: TurnState,
    },
    /// One item appeared or moved on. The same item arrives more than once as
    /// it progresses, under one identity.
    ItemChanged {
        turn_id: String,
        item: ConversationItem,
        /// When the agent says this happened, or zero when it does not say.
        at_ms: u64,
    },
    /// The agent changed the working tree. What changed is read from git, so
    /// this only says that there is something new to review.
    DiffChanged,
    UsageReported {
        turn_id: String,
        usage: TokenUsage,
    },
    /// How full the model's context is, in the agent's own count.
    ContextReported {
        context: ContextUsage,
    },
    /// The agent no longer has a usable limit for this conversation.
    ContextCleared,
    /// Every command the agent runs from a prompt that starts with `/`, in the
    /// agent's order, without those Caffold keeps out of its menu. Each report
    /// replaces the last.
    CommandsReported {
        commands: Vec<AgentCommand>,
    },
    /// An approval was answered somewhere other than Caffold, so the request is
    /// no longer waiting on anyone here.
    ApprovalAnsweredElsewhere {
        approval_id: String,
    },
}

/// What a conversation has spent, as its agent counts it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TokenUsage {
    /// Everything the conversation has spent so far.
    pub(crate) total: TokenCount,
    /// What the most recent turn spent.
    pub(crate) last: TokenCount,
    /// How much the model can hold at once, when the agent says.
    pub(crate) model_context_window: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TokenCount {
    pub(crate) total_tokens: u64,
    pub(crate) input_tokens: u64,
    pub(crate) cached_input_tokens: u64,
    pub(crate) cache_write_input_tokens: u64,
    pub(crate) output_tokens: u64,
    pub(crate) reasoning_output_tokens: u64,
}

/// What the conversation takes up of the model's context right now, and how
/// much the model can hold.
///
/// This is a different question from [`TokenUsage`], which is what the
/// conversation has spent. A driver reports it only when its agent says both.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ContextUsage {
    pub(crate) used_tokens: u64,
    pub(crate) window_tokens: u64,
}

/// A command the agent runs itself when a prompt starts with `/` and its
/// name, in the agent's words. Caffold offers it and sends the prompt as
/// written; what it does belongs to the agent.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentCommand {
    pub(crate) name: String,
    pub(crate) description: String,
    /// What the agent says goes after the name, when it says.
    pub(crate) argument_hint: Option<String>,
}

/// An idle turn may leave work running. The driver knows whether the
/// underlying session can safely be detached while that work runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BackgroundWork {
    None,
    Detached,
    SessionBound,
}

impl BackgroundWork {
    pub(super) fn detached(active: bool) -> Self {
        if active { Self::Detached } else { Self::None }
    }

    pub(crate) fn is_active(self) -> bool {
        self != Self::None
    }

    pub(crate) fn requires_subscription(self) -> bool {
        self == Self::SessionBound
    }

    pub(crate) fn blocks_archive(self) -> bool {
        self == Self::SessionBound
    }
}

/// A conversation as its agent currently reports it.
///
/// This is a read of the agent's own state, not a Caffold record of it. The
/// agent owns the conversation; Caffold asks and renders the answer.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Conversation {
    pub(crate) id: String,
    /// The agent's own name for this conversation, when it has assigned one.
    pub(crate) title: Option<String>,
    pub(crate) preview: String,
    pub(crate) status: ThreadStatus,
    /// Whether the agent says work it sent to the background is still running.
    ///
    /// Separate from `status`: an agent can be done with what it was asked,
    /// and waiting on the person, while that work goes on.
    pub(crate) background_work: BackgroundWork,
    pub(crate) cwd: String,
    /// Where the agent persists this conversation, when it exposes that.
    pub(crate) transcript_path: Option<String>,
    pub(crate) created_at_ms: u64,
    pub(crate) updated_at_ms: u64,
    /// When the agent last considered this conversation active, which it may
    /// track separately from when it was last written to.
    pub(crate) recency_at_ms: Option<u64>,
    pub(crate) turns: Vec<Turn>,
}

/// The turns Caffold has read, and where the rest would be.
///
/// An agent that pages its history hands back a window and a cursor into what
/// lies beyond it. One that does not page hands back what it has and no cursor,
/// which reads as "there is nothing further to ask for" rather than as a
/// missing capability.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct TurnPage {
    /// Newest first, which is the order history is read in.
    pub(crate) turns: Vec<Turn>,
    /// Where to continue reading older turns.
    pub(crate) next_cursor: Option<String>,
    /// Where to continue reading turns newer than this window.
    pub(crate) backwards_cursor: Option<String>,
}

/// One exchange: a prompt and everything the agent did in response.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Turn {
    pub(crate) id: String,
    /// What opened this turn, to the extent the agent said.
    ///
    /// This is evidence, not a classification recovered from the turn's
    /// contents. A turn with no visible user message may be an agent-owned
    /// notification, or it may simply be a shape this release cannot explain.
    pub(crate) origin: TurnOrigin,
    pub(crate) status: TurnStatus,
    pub(crate) started_at_ms: Option<u64>,
    pub(crate) completed_at_ms: Option<u64>,
    pub(crate) items: Vec<ConversationItem>,
}

/// The lifecycle a provider reports for a turn, independently of its items.
///
/// Start and end reports update this state. They never replace conversation
/// membership: item reports update exact identities, and a history read owns
/// the complete item set of the turns it returns.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TurnState {
    pub(crate) id: String,
    pub(crate) origin: TurnOrigin,
    pub(crate) status: TurnStatus,
    pub(crate) started_at_ms: Option<u64>,
    pub(crate) completed_at_ms: Option<u64>,
}

impl From<&Turn> for TurnState {
    fn from(turn: &Turn) -> Self {
        Self {
            id: turn.id.clone(),
            origin: turn.origin.clone(),
            status: turn.status,
            started_at_ms: turn.started_at_ms,
            completed_at_ms: turn.completed_at_ms,
        }
    }
}

/// What opened a turn, in Caffold's shared vocabulary.
///
/// `Unknown` is deliberately a first-class answer. It keeps an agent whose
/// history does not expose a cause from being rewritten as a person speaking
/// or as an agent acting on its own.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) enum TurnOrigin {
    User,
    BackgroundTask(BackgroundTask),
    #[default]
    Unknown,
}

/// The evidence Claude writes when a background task reports back.
///
/// Every field is optional because the outer `task-notification` marking is
/// independently meaningful: a changed or incomplete payload is still known
/// to be agent-owned, while its missing relationship must stay unknown. The
/// raw marked payload is kept so tolerant parsing does not turn an unsupported
/// shape into lost evidence.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct BackgroundTask {
    pub(crate) task_id: Option<String>,
    pub(crate) tool_use_id: Option<String>,
    pub(crate) status: Option<String>,
    pub(crate) output_file: Option<String>,
    pub(crate) summary: Option<String>,
    pub(crate) raw: Option<String>,
}

/// One thing the agent said or did, as the conversation draws it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ConversationItem {
    /// The adapter's exact provider-backed identifier for this projection.
    /// When live and history expose the same identity it joins their reports;
    /// when they do not, Caffold keeps the identities distinct and lets source
    /// ownership choose one ledger instead of manufacturing a relationship.
    pub(crate) id: String,
    /// When the provider directly recorded this item, if its history carries
    /// an item-level clock. This is display evidence, not a substitute for the
    /// item's position in the provider's ordered turn.
    pub(crate) observed_at_ms: Option<u64>,
    /// How far along this item is.
    ///
    /// Every item carries one, whether its agent reports work status for that
    /// kind or only says when the item started and finished. One field with one
    /// meaning is what lets the interface show that something is happening
    /// without first knowing which kind of item it is looking at.
    pub(crate) status: ActivityStatus,
    pub(crate) kind: ItemKind,
}

/// Which surface draws an item, and what that surface needs.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum ItemKind {
    UserMessage {
        /// The prompt as text, with anything the agent wrapped around it
        /// removed.
        text: String,
        content: Vec<MessageContent>,
    },
    AssistantMessage {
        text: String,
        /// Absent when the agent does not say, which is common enough that the
        /// conversation has to read as complete without it.
        phase: Option<MessagePhase>,
        /// Requests the agent offered for the person to send next, in the order
        /// it wrote them. They are not part of `text`.
        suggested_prompts: Vec<SuggestedPrompt>,
    },
    Reasoning {
        summary: Vec<String>,
        content: Vec<String>,
    },
    Plan {
        text: String,
    },
    CommandExecution(CommandExecution),
    FileChange {
        /// The paths the change touched. The diffs stay with the agent; git is
        /// what Caffold reviews changes from.
        paths: Vec<String>,
    },
    GeneratedImage(GeneratedImage),
    /// A tool the agent called with an input and that answered with a result.
    ToolCall(ToolCall),
    /// The agent compacting its context, summarizing the conversation so far
    /// to make room in the model's window.
    ///
    /// Every agent that reports one means the same thing by it and differs
    /// only in when it says so, which the item's status already carries.
    ContextCompaction,
    /// The agent pausing for a time it chose before going on.
    ///
    /// A wait can end early, when new input arrives, without saying so; how
    /// long it actually lasted is therefore separate from what was asked.
    Wait {
        requested_ms: u64,
        /// Measured between the agent's own start and end times for the wait.
        /// Absent while it runs, and when the agent recorded no usable times.
        waited_ms: Option<u64>,
    },
    /// Work Caffold has no surface of its own for.
    ///
    /// The name is the agent's, such as a Codex item type, shown as-is because
    /// inventing a Caffold word for work Caffold does not model would claim an
    /// understanding it does not have.
    OtherWork {
        name: String,
    },
    /// The agent's harness reporting that the turn could not run — an API
    /// refusal, an expired login — written where an answer would have been.
    ///
    /// Its own kind because it is not the agent speaking: drawn as a message,
    /// "Failed to authenticate" reads as the agent's answer to what was asked.
    Failure {
        text: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CommandExecution {
    /// The inline output is a preview. Fetch the stored bytes by item ID.
    pub(crate) output_truncated: bool,
    pub(crate) command: Option<String>,
    pub(crate) cwd: Option<String>,
    pub(crate) output: Option<String>,
    /// Absent when the agent does not report one. Claude's shell results carry
    /// no exit code at all, so a missing code has to mean "not reported" rather
    /// than success.
    pub(crate) exit_code: Option<i64>,
    pub(crate) duration_ms: Option<u64>,
    /// A process this command handed off, when the agent gave it an identity.
    /// The command itself may already have returned successfully while this
    /// work continues; that distinction is why this is not inferred from the
    /// command item's activity status.
    pub(crate) background_task: Option<BackgroundTask>,
}

/// An image the agent produced, and where it put it.
///
/// Caffold serves the image itself rather than passing it through the
/// conversation, so what matters here is enough to find the bytes once.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GeneratedImage {
    pub(crate) revised_prompt: Option<String>,
    /// A file on the machine the agent runs on.
    pub(crate) saved_path: Option<String>,
    /// The image itself, base64-encoded, when the agent returns bytes instead
    /// of writing a file.
    pub(crate) encoded: Option<String>,
}

impl GeneratedImage {
    /// Whether there is an image to show yet.
    ///
    /// An image the agent is still drawing has neither, and the conversation
    /// shows that it is working rather than a picture that will not load.
    pub(crate) fn is_available(&self) -> bool {
        self.saved_path.is_some() || self.encoded.is_some()
    }
}

/// A tool call, under the agent's own name for the tool, with what the agent
/// passed it and what came back, as the agent reported them.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ToolCall {
    pub(crate) name: String,
    /// The MCP server the tool belongs to, only when the agent reports it
    /// apart from the name.
    pub(crate) server: Option<String>,
    pub(crate) input: Option<Value>,
    /// Empty until the tool answers.
    pub(crate) result: Vec<ToolResultPart>,
    pub(crate) duration_ms: Option<u64>,
    /// The image file the call looked at, at the path the agent reported.
    pub(crate) image_path: Option<String>,
}

/// One piece of what a tool returned, in the order the agent reported it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum ToolResultPart {
    Text(String),
    /// A piece that is not text, as the agent sent it.
    Json(Value),
    /// Binary content, such as a picture or a PDF, left out of the
    /// conversation; only what kind it was is kept.
    Binary {
        media_type: Option<String>,
    },
}

/// A request the agent offered for the person to send next.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SuggestedPrompt {
    /// The agent's short name for it.
    pub(crate) label: String,
    /// The whole request, as it would be sent.
    pub(crate) prompt: String,
}

/// What a prompt carried besides its text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum MessageContent {
    Text {
        text: String,
    },
    /// An image the browser can render directly.
    Image {
        url: String,
    },
    /// An image on the machine the agent runs on.
    LocalImage {
        path: String,
    },
}

/// Whether an assistant message is the answer or something said along the way.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MessagePhase {
    /// Said while working, before the answer.
    Progress,
    /// The turn's answer.
    Final,
}

/// How a piece of work is going.
///
/// `Declined` is its own outcome rather than a kind of failure: the work did
/// not fail, a person refused it, and a conversation that renders the two the
/// same way misreports what happened.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ActivityStatus {
    InProgress,
    Completed,
    Failed,
    Declined,
}

/// What an agent is doing for a Task.
///
/// This is the state the Task list and header render from. It is deliberately
/// coarse: a turn's own outcome belongs to that turn, and a pending approval is
/// a request waiting to be answered rather than a state of the conversation.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", tag = "type")]
pub(crate) enum ThreadStatus {
    /// The agent has not been asked about this conversation yet.
    NotLoaded,
    Idle,
    /// The agent reported a failure that ended the conversation rather than a
    /// turn.
    SystemError,
    Active {
        /// What the agent is waiting for, if anything. Empty means it is
        /// working.
        #[serde(default, rename = "activeFlags")]
        active_flags: Vec<ThreadActiveFlag>,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ThreadActiveFlag {
    WaitingOnApproval,
    WaitingOnUserInput,
}

/// How one turn ended, or that it has not.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TurnStatus {
    Completed,
    Interrupted,
    Failed,
    InProgress,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_active_status_carries_what_it_is_waiting_for() {
        // The browser distinguishes working from waiting, and which kind of
        // waiting, from this one value.
        let encoded = serde_json::to_value(ThreadStatus::Active {
            active_flags: vec![ThreadActiveFlag::WaitingOnApproval],
        })
        .expect("encode");

        assert_eq!(encoded["type"], "active");
        assert_eq!(encoded["activeFlags"][0], "waitingOnApproval");
    }

    #[test]
    fn a_status_without_flags_still_reads_as_active() {
        // An agent that is working reports no flags at all, so the absent field
        // has to mean "working" rather than fail to parse.
        let decoded: ThreadStatus = serde_json::from_str(r#"{"type":"active"}"#).expect("decode");

        assert_eq!(
            decoded,
            ThreadStatus::Active {
                active_flags: vec![]
            }
        );
    }
}
