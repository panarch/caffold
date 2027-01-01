//! Driving Claude Code, one session at a time.
//!
//! Claude has no daemon. A conversation is a `claude` process, held by the
//! runner so that it outlives the backend, and reached over one attached
//! connection that carries the conversation out and prompts in. This module is
//! what Caffold does with that connection: it starts sessions, watches what
//! they say, asks the questions the control protocol answers, and reports the
//! result in Caffold's own vocabulary.
//!
//! Three things follow from the shape of the agent and are worth knowing before
//! reading:
//!
//! **The session identifier is Caffold's to choose.** `--session-id` is
//! accepted at start, so a Task's conversation identifier, the runner's session
//! name, and the agent's own session id are one value rather than three that
//! have to be kept in step. That matters more than it looks: the agent says
//! nothing until it is spoken to, so a conversation cannot wait to be told its
//! own name.
//!
//! **A turn is bounded by what Caffold sent and what the agent answered.** It
//! opens the moment the runner takes the prompt and closes on the `result`
//! frame that answers it. Its name is Caffold's: every prompt is sent under a
//! name of Caffold's choosing, the agent files it under that name, and that
//! name is what the transcript knows the turn by, so a turn watched here and
//! the same turn read from disk are one turn.
//!
//! **History belongs to the agent.** What a session has said is kept here for
//! as long as the session is watched, because that is what a viewer arriving
//! mid-turn needs, and it is thrown away with the session. The record that
//! outlives a restart is the one the agent writes, which [`transcript`] reads.
//!
//! This file is the client's surface — its types, its turns, its approvals —
//! and each larger concern lives with its own module: [`session`] opens and
//! takes back up, [`starting`] paces every authenticating start, [`reading`]
//! interprets everything the agent says, [`mcp`] connects the
//! tools Caffold serves it, [`settings`] carries what a person chose to a
//! running session, [`config_dir`] says which directory Claude keeps a
//! Task's sign-in and conversation in, and [`update`] keeps the installation
//! current.

mod commands;
mod config_dir;
mod driver;
mod fork;
mod mcp;
pub(crate) mod protocol;
mod reading;
mod recovery;
pub(crate) mod runner;
pub(crate) use mcp::configure_mcp_tools;
mod session;
mod settings;
mod starting;
mod update;

pub(super) use driver::ClaudeConversation;
pub(super) use fork::Revision;
pub(crate) mod status;
pub(crate) mod transcript;
pub(crate) mod translate;

use super::history::RecordedPage;
use crate::agent::BackgroundWork;
use crate::agent::approval::ApprovalSource;
use crate::agent::role::{BotSessions, ConversationRole};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Weak};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{Mutex as AsyncMutex, Notify, RwLock, broadcast, oneshot};

use self::protocol::{
    ContentBlock, ControlRequestFrame, InterruptReceipt, MINIMUM_SUPPORTED_CLAUDE_CLI_VERSION,
    MessageFrame, ResultFrame, StreamFrame, SystemFrame,
};
use self::recovery::Input;
use self::runner::{RunnerClient, SessionFrames};
use self::session::SessionStart;
use self::settings::ASK_EACH_TIME_MODE;
use self::transcript::BackgroundTaskDelivery;
use self::translate::{BlockNumbers, ToolCalls};
use crate::agent::driver::{
    CancelledPrompt, Driver, ModelOption, NORMAL_SPEED, PermissionModeOption, PermissionModes,
    REVIEWED_PERMISSION_MODE, SpeedOption, TurnOptions, TurnRejected, bounded,
};
use crate::agent::{
    ActivityStatus, AgentCommand, AgentError, ApprovalDecision, ApprovalDetail, ApprovalRequest,
    Conversation, ConversationItem, ItemKind, MessageContent, SessionEvent, SessionEventKind,
    ThreadActiveFlag, ThreadStatus, TokenCount, TokenUsage, Turn, TurnOrigin, TurnPage, TurnState,
    TurnStatus,
};

pub(crate) use self::config_dir::{ConfigDirRefusal, ConfigDirSaveError};
pub(crate) use self::session::WorkingDirectoryMove;
pub(crate) use self::update::{ClaudeUpdateError, ClaudeUpdateOutcome, ClaudeUpdateReport};

#[cfg(test)]
pub(crate) use self::runner::MockRunnerHandle;

/// How long to wait for the agent to answer something asked of it.
///
/// Every one of these blocks a request a person is waiting on, and an agent
/// that has stopped answering must surface as a failure rather than as a page
/// that never finishes loading.
const ANSWER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// How often a prompt held behind a turn the agent began on its own looks for
/// the prompt that names it. Against CLI 2.1.274 that prompt was on disk about
/// a tenth of a second after the turn began.
const FILING_POLL: std::time::Duration = std::time::Duration::from_millis(50);

/// Why an operation on a Claude session did not happen.
#[derive(Debug, thiserror::Error)]
pub(crate) enum ClaudeError {
    /// The runner could not be started, reached, or asked.
    #[error("The Claude runner is unavailable: {0}")]
    Runner(String),
    #[error("Claude input outcome unknown: {0}. Check the conversation before sending again.")]
    OutcomeUnknown(String),
    #[error("The Claude runner input queue is full. The request was not accepted.")]
    Busy,
    /// The agent said something this release cannot read.
    #[error("Claude protocol error: {0}")]
    Protocol(String),
    /// The agent answered, and the answer was a refusal.
    #[error("Claude refused: {0}")]
    Agent(String),
    /// The agent-owned transcript could not answer a history read.
    #[error("Claude transcript is unavailable: {0}")]
    History(String),
    /// No session is being watched under that conversation's name.
    #[error("Caffold is not watching Claude conversation {0}.")]
    NotWatching(String),
    /// The question was no longer waiting — answered already, or overtaken
    /// by the turn ending.
    #[error("Nothing is waiting on approval {0}.")]
    NoSuchApproval(String),
    /// A turn was asked for while the agent is running one.
    #[error("{0}")]
    TurnRunning(String),
    /// The turn selected for a follow-up ended before its message was sent.
    #[error("{0}")]
    TurnGone(String),
    /// The config directory Settings saved cannot be read, so which account a
    /// new start would run as is not known.
    #[error("Claude settings cannot be read: {0}")]
    Settings(String),
    /// A restart or update of the runtime is already under way.
    #[error("Wait for the current Claude runtime restart or update to finish.")]
    RuntimeBusy,
}

/// The agent Caffold drives when a Task belongs to Claude.
#[derive(Clone)]
pub(crate) struct ClaudeClient {
    pub(crate) bots: BotSessions,
    mcp: Option<Arc<mcp::McpServer>>,
    preview_root: Option<PathBuf>,
    inner: Arc<ClaudeClientInner>,
    reading: Reading,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Reading {
    Replay,
    Greeting,
    Live,
}

struct ClaudeClientInner {
    runner: RunnerClient,
    /// The one door every authenticating start passes through — a session the
    /// runner spawns, or a one-off question asked directly. Why one:
    /// [`starting`].
    starts: starting::StartGate,
    /// Where the agent keeps every project's conversations under its default
    /// config directory. Absent when this installation's environment names no
    /// home, in which case such a conversation can be neither read nor removed
    /// and neither is reported as done.
    projects: Option<PathBuf>,
    /// The config directory new Tasks run under.
    config_dir: config_dir::ConfigDirSetting,
    sessions: AsyncMutex<HashMap<String, Arc<Session>>>,
    opening: AsyncMutex<HashMap<String, Weak<AsyncMutex<()>>>>,
    events: broadcast::Sender<ClaudeRuntimeEvent>,
    /// The model list, once asked for. Asking costs a process start; a runtime
    /// restart, which is how another installed binary is taken up, and saving
    /// another config directory, which is how another account is, forget it.
    models: AsyncMutex<Option<Vec<ModelOption>>>,
    /// Held by a runtime restart and by an update, which ends in one, so that
    /// neither starts while the other is under way.
    runtime_change: AsyncMutex<()>,
}

/// Something a Claude session did that the rest of Caffold acts on.
#[derive(Debug, Clone)]
pub(crate) enum ClaudeRuntimeEvent {
    /// The conversation moved, in the vocabulary every agent reports in.
    Session(Box<SessionEvent>),
    /// Claude completed work that no Caffold-owned live turn can contain.
    ///
    /// The stream does not say what opened that work. The transcript does, so
    /// this asks the application to read that canonical evidence rather than
    /// making a turn up from the frames around it.
    TranscriptChanged { conversation_id: String },
    /// A turn already reported holds less than the live stream showed in it:
    /// messages added to it reached the agent only after it ended, and the
    /// agent answered them in a turn of their own.
    ///
    /// The stream cannot take back what it showed, so this asks the
    /// application to let the transcript decide what that turn holds.
    TurnRetold {
        conversation_id: String,
        turn_id: String,
    },
    /// The agent is blocked until someone answers.
    Approval {
        conversation_id: String,
        request: Box<ApprovalRequest>,
    },
    /// The agent exited without Caffold letting go of its session: it ended
    /// on its own, or with the runtime a person restarted.
    ///
    /// The conversation is still written down and resumes when it is next
    /// opened, but whatever watches its Task still takes it for open until
    /// told.
    Closed { conversation_id: String },
    /// The session can no longer be reached, and did not say it was ending.
    ///
    /// Distinct from the agent exiting, which the agent says and which leaves a
    /// conversation that simply has no process behind it. This is the runner
    /// going away underneath one — nothing said, and what Caffold last heard
    /// left standing as though it were still true.
    Unreachable {
        conversation_id: String,
        message: String,
    },
    /// Something worth writing down that nothing acts on.
    Diagnostic { message: String },
}

/// One session, and everything Caffold knows about it.
struct Session {
    id: String,
    /// Where the session runs — and so where the agent keeps its transcript,
    /// which follows a moved session, including each Bot workspace change.
    cwd: AsyncMutex<String>,
    /// The config directory the session runs under, which holds its
    /// transcript. `None` is Claude's default.
    config_dir: Option<String>,
    /// Held for writing while the agent is asked to move, and for reading
    /// while [`ClaudeClient::read_turns`] reads the transcript. The agent
    /// moves what it wrote before it answers the move, so a read between the
    /// two would look where the session was and find nothing there. The frame
    /// reader never waits on it, because the answer to the move arrives
    /// through the reader.
    relocation: RwLock<()>,

    // An input that opens or changes a turn cannot slip between applying
    // its preceding output and checkpointing it. Never wait for a native
    // answer under this lock. Only the runner's acceptance is synchronous.
    transition: AsyncMutex<()>,
    frames: AsyncMutex<SessionFrames>,
    state: AsyncMutex<SessionState>,
    /// Recheck a pending prompt or directory move when a local turn settles
    /// or the agent reports a change in session activity.
    unowned_turn_settled: Notify,
    /// Control requests Caffold has sent and is waiting on.
    pending: AsyncMutex<HashMap<String, oneshot::Sender<Result<protocol::ControlAnswer, String>>>>,
    mcp: AsyncMutex<Option<mcp::Binding>>,
    pending_worktree: AsyncMutex<Option<String>>,
    /// How many times this session has been asked how full its context is,
    /// and which of those asks was last reported. Answers can come back out
    /// of order, and an older one must not stand over a newer one.
    context_asks: AtomicU64,
    context_reported: AsyncMutex<u64>,
    /// Caffold asked for this session to end, so its ending is a person's
    /// doing rather than the agent's. Kept beside the state rather than in
    /// it: ending sessions is what a person reaches for when one is stuck.
    closing: AtomicBool,
}

#[derive(Default)]
struct SessionState {
    /// What the agent said about itself when it started.
    introduction: Option<Introduction>,
    /// Whether Claude says this session is working.
    ///
    /// `None` means this process has not observed Claude's activity protocol,
    /// so the established turn-based status remains the compatibility
    /// fallback. An observation never identifies or ends a turn.
    activity: Option<SessionActivity>,
    /// Whether this backend has received a live activity frame from the child.
    ///
    /// An initialize answer is only a snapshot: a child handed back by an
    /// older backend may not have been spawned with activity events enabled.
    /// Until a frame proves the stream exists, lifecycle reports retain the
    /// established turn-based fallback.
    activity_stream_observed: bool,
    /// A result delivered during reattachment supersedes the running-turn
    /// snapshot in the hello, even while we are reading its transcript.
    result_observed: bool,
    /// What Claude is running in the background.
    ///
    /// Claude sends the whole set whenever it changes and again right after
    /// every `initialize`, so the newest set stands on its own. The set is the
    /// process's own: an ended session has none.
    background_tasks: BackgroundTasks,
    /// Tool calls waiting on their results.
    calls: ToolCalls,
    /// How many blocks of each message the agent has finished.
    blocks_finished: BlockNumbers,
    /// The text and thinking blocks the agent is writing, by message id and
    /// block number, with what it has written so far.
    blocks_being_written: HashMap<(String, usize), ContentBlock>,
    /// The first spoken text of a live Claude message and its own stop signal.
    reply_text: Option<ReplyText>,
    /// The turn Caffold opened and the agent has not answered.
    active_turn: Option<String>,
    /// The active turn was read from the transcript when this session was
    /// taken up, and nothing the agent has said since has confirmed it.
    ///
    /// The agent answers hello before it has necessarily written the prompt
    /// it is answering, so the newest turn on disk then can be the one
    /// before. It writes a prompt down before it asks the model anything, so
    /// its first word is when the file is sure to name the turn, and the file
    /// is asked once, then.
    turn_read_at_hello: bool,
    /// A turn the agent began on its own, which nothing on the ledger opened.
    unowned_turn: Option<UnownedTurn>,
    /// The background tasks the agent said finished since it was last idle,
    /// by task id.
    ///
    /// A turn the agent begins on its own to answer one files that report as
    /// its prompt, and the task id is what ties the two together.
    reported_tasks: Vec<String>,
    /// The background tasks the agent said it started since it was last idle,
    /// by task id.
    ///
    /// A subagent can hand its result back before the agent reports it
    /// finished, and the agent answers that in a turn of its own whose prompt
    /// is the hand-back, marked with the subagent's task id. The report can
    /// still open a turn after that one, so a hand-back names a turn by this
    /// list and a report by `reported_tasks`, and naming a turn uses up the id
    /// in its own list only.
    backgrounded_tasks: Vec<String>,
    /// The messages Caffold added to a running turn since the agent was last
    /// idle.
    ///
    /// The agent takes one into that turn at its next tool call. When the turn
    /// ends first, the agent answers it in a turn of its own, filed under the
    /// uuid the message went out with, and that uuid is what ties the two
    /// together.
    steered: Vec<Steered>,
    /// The running turn a stop took messages out of, to be read again once it
    /// ends.
    ///
    /// The stream showed those messages in it, and only a reading that lists
    /// the turn as ended replaces what the stream showed.
    retold_once_ended: Option<String>,
    /// The turns this session has run while Caffold watched.
    turns: Vec<Turn>,
    /// The compaction the agent is running, by the item it is drawn as.
    compacting: Option<String>,
    /// Tool calls a person refused.
    ///
    /// The agent reports a refusal as a failed tool result, which is what it is
    /// from the agent's side. Caffold knows better, because Caffold is what
    /// refused, and a conversation that draws a refusal as a failure misreports
    /// what happened.
    declined: std::collections::HashSet<String>,
    /// Approvals the agent is blocked on, by the identifier it will answer to.
    pending_approvals: HashMap<String, PendingApproval>,
    /// The agent exited, and this session can do nothing more.
    ended: bool,
    /// The model this session runs, in the words a person chose it by.
    ///
    /// The agent answers with what it resolved that to — `sonnet` becomes
    /// `claude-sonnet-5` — which is the same model under a name the list a
    /// person picked from does not contain, so the choice is what is kept.
    /// Absent for a session Caffold resumed rather than started: what the Task
    /// last ran under is the store's to remember.
    model: Option<String>,
    /// The permission mode this session runs under, as the agent names it.
    permission_mode: Option<String>,
    /// The depth this session works at, in the agent's own words.
    effort: Option<String>,
    /// Whether Caffold has asked this session to work at its faster tier.
    ///
    /// Asking is not getting: the agent answers with the state it actually
    /// reached, and an installation whose account has no extra usage stays at
    /// its ordinary speed. What was asked is kept so the same request is not
    /// made again every turn.
    fast_mode_requested: bool,
    /// Waiting on a turn Caffold asked for but is not showing.
    ///
    /// A command the agent answers — changing the depth is one — runs as a turn
    /// of its own. Opening the person's turn before that one has ended would
    /// let its answer close theirs.
    quiet_turn: Option<oneshot::Sender<Result<(), ClaudeError>>>,
    /// The commands the agent's latest hello answer listed, as the Composer's
    /// menu offers them.
    commands: Vec<AgentCommand>,
    /// When Caffold opened this session, and when it last saw it move.
    ///
    /// The agent reports neither. It is asked to run a conversation, not to
    /// keep a record of one, so what a Task list orders by is what Caffold
    /// watched — which is honest, and the only answer there is.
    opened_at_ms: u64,
    moved_at_ms: u64,
}

/// Claude's session-scoped account of whether it is working.
///
/// `requires_action` does not say what Claude is waiting for. Caffold names a
/// wait only when it holds the corresponding control request itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
enum SessionActivity {
    Idle,
    Running,
    RequiresAction,
}

impl SessionActivity {
    fn read(value: &str) -> Option<Self> {
        match value {
            "idle" => Some(Self::Idle),
            "running" => Some(Self::Running),
            "requires_action" => Some(Self::RequiresAction),
            _ => None,
        }
    }
}

/// Caffold allows MCP replacement alongside known local commands.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum BackgroundTasks {
    #[default]
    None,
    LocalCommands,
    Other,
}

impl BackgroundTasks {
    fn is_active(self) -> bool {
        self != Self::None
    }
}

/// A message Caffold added to a running turn.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Steered {
    /// The uuid it went out under.
    message: String,
    /// The turn it was added to.
    turn: String,
}

/// How far a turn the agent began on its own can be tied to what Caffold knows.
///
/// A background task's report or hand-back can name the turn by task id, and
/// late steering can name it by message uuid. For a Monitor event, the live
/// reply's own transcript row names the prompt it answers. The turn moves only
/// through [`move_unowned_turn`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
enum UnownedTurn {
    /// A background task or an added message is pending, and the turn may yet
    /// be found filed under it.
    Naming,
    /// Nothing ties it to anything: nothing was pending, or the agent spoke in
    /// it before its prompt was found filed.
    Unnamed,
    /// The first live assistant reply's uuid can name a Monitor prompt once
    /// the reply is written down.
    Replied(String),
}

/// What happens to a turn the agent began on its own.
#[derive(Debug)]
enum UnownedTurnEvent<'a> {
    /// The agent said `init` for a turn. It is the agent's own only while the
    /// agent reports working, with no turn on the ledger, no depth change
    /// waiting, and the session not ended.
    Began,
    /// Its prompt was found filed, answering `answers`: the turn goes on the
    /// ledger.
    Named { turn: Box<Turn>, answers: Answers },
    /// The agent spoke in it before its prompt was found filed.
    SpokeUnfiled,
    /// A root assistant reply gave its uuid.
    Replied(&'a str),
    /// The exact reply's parent is the prompt of a Monitor event.
    MonitorNamed { reply: &'a str, turn: Box<Turn> },
    /// It was answered, or the session ended.
    Ended,
}

/// What a turn the agent began on its own was found to answer.
#[derive(Debug)]
enum Answers {
    /// The report on this background task.
    Report { task_id: String },
    /// The result this subagent handed back.
    HandBack { task_id: String },
    /// These messages, which were added to turn `sent_into` and reached the
    /// agent only after it ended.
    LateMessages {
        sent_into: String,
        messages: Vec<String>,
    },
}

/// One question the agent is blocked on, and what answering it needs.
#[derive(Debug, Clone)]
struct PendingApproval {
    /// The grants the agent proposed for allowing this always, kept as
    /// proposed so that answering reads from them rather than from a rule
    /// Caffold invented.
    suggestions: Value,
    /// The tool call this interrupts, so that refusing it can be drawn as a
    /// refusal rather than as a failure.
    item_id: Option<String>,
}

/// What `system/init` said, which is the agent describing itself.
#[derive(Debug, Clone, Default)]
struct Introduction {
    session_id: Option<String>,
    permission_mode: Option<String>,
    fast_mode: bool,
    /// Why the agent is not working at its faster tier, when it says.
    fast_mode_blocked: Option<String>,
    cwd: Option<String>,
    version: Option<String>,
    capabilities: Vec<String>,
}

impl ClaudeClient {
    /// This agent, driving the Task that works in `cwd` under `config_dir`.
    ///
    /// A Claude session is a process with a working directory, and resuming one
    /// starts a new process wherever it is told to, so the driver carries where
    /// the Task works — and the config directory its conversation is kept in,
    /// which the new process has to be started under to find it.
    pub(crate) fn driver(&self, cwd: impl Into<String>, config_dir: Option<String>) -> Driver {
        Driver::Claude(ClaudeConversation {
            client: self.clone(),
            cwd: cwd.into(),
            config_dir,
        })
    }

    /// The agent as reached through the runner in this data directory.
    pub(crate) fn in_data_dir(data_dir: &Path) -> Self {
        let mut client = Self::with_runner_and_projects(
            RunnerClient::in_data_dir(data_dir),
            transcript::projects_root(None),
            config_dir::ConfigDirSetting::open(data_dir.join("claude")),
        );
        client.preview_root = Some(data_dir.join("previews"))
            .filter(|p| p.symlink_metadata().is_ok_and(|m| m.is_dir()));
        client
    }

    /// The agent as reached through a stand-in runner, for a test.
    #[cfg(test)]
    pub(crate) fn mock() -> (Self, MockRunnerHandle) {
        let (runner, handle) = RunnerClient::mock();
        (
            Self::with_runner_and_projects(
                runner,
                transcript::projects_root(None),
                config_dir::ConfigDirSetting::unsaved(),
            ),
            handle,
        )
    }

    /// A client that keeps conversations somewhere a test owns.
    #[cfg(test)]
    pub(crate) fn mock_writing_to(projects: PathBuf) -> (Self, MockRunnerHandle) {
        let (runner, handle) = RunnerClient::mock();
        (
            Self::with_runner_and_projects(
                runner,
                Some(projects),
                config_dir::ConfigDirSetting::unsaved(),
            ),
            handle,
        )
    }

    /// Another client over this one's stand-in runner, the way the next
    /// Caffold takes up the sessions the one before it left running.
    #[cfg(test)]
    pub(crate) fn mock_successor(&self) -> Self {
        Self::with_runner_and_projects(
            self.inner.runner.clone(),
            self.inner.projects.clone(),
            config_dir::ConfigDirSetting::unsaved(),
        )
    }

    /// Put canonical history where this test client's Claude installation
    /// keeps it. Tests outside the transcript module use this instead of
    /// copying Claude's project-directory encoding.
    #[cfg(test)]
    pub(crate) fn write_test_transcript(&self, cwd: &str, conversation_id: &str, contents: &str) {
        let projects = self
            .projects(None)
            .expect("the test client has a projects directory");
        transcript::plant(&projects, cwd, conversation_id, contents);
    }

    /// Whether the agent is in a turn it began on its own that is not on the
    /// ledger, so a test can speak after this client has noticed it.
    #[cfg(test)]
    pub(crate) async fn is_in_a_turn_of_its_own(&self, conversation_id: &str) -> bool {
        match self.session(conversation_id).await {
            Some(session) => session.state.lock().await.unowned_turn.is_some(),
            None => false,
        }
    }

    /// Hold the start door shut, the way a start mid-passage holds it.
    #[cfg(test)]
    async fn hold_starts_for_tests(&self) -> starting::Starting<'_> {
        self.inner.starts.one_at_a_time().await
    }

    fn with_runner_and_projects(
        runner: RunnerClient,
        projects: Option<PathBuf>,
        config_dir: config_dir::ConfigDirSetting,
    ) -> Self {
        let (events, _) = broadcast::channel(256);
        let starts = starting::StartGate::spaced();
        // A stand-in runner spawns nothing, so its door needs no spacing —
        // and a spaced one would slow every test that opens two sessions.
        #[cfg(test)]
        let starts = if runner.is_mock() {
            starting::StartGate::unspaced()
        } else {
            starts
        };
        Self {
            bots: Default::default(),
            mcp: None,
            preview_root: None,
            reading: Reading::Live,
            inner: Arc::new(ClaudeClientInner {
                runner,
                starts,
                projects,
                config_dir,
                sessions: AsyncMutex::new(HashMap::new()),
                opening: AsyncMutex::new(HashMap::new()),
                events,
                models: AsyncMutex::new(None),
                runtime_change: AsyncMutex::new(()),
            }),
        }
    }

    /// Where this client reads and removes the conversations kept under
    /// `config_dir`.
    fn projects(&self, config_dir: Option<&str>) -> Option<PathBuf> {
        match config_dir {
            Some(config_dir) => transcript::projects_root(Some(config_dir)),
            None => self.inner.projects.clone(),
        }
    }

    // -----------------------------------------------------------------------
    // Config directory
    // -----------------------------------------------------------------------

    /// The config directory new Tasks run under. `None` is Claude's default;
    /// an error is a saved setting that cannot be read.
    pub(crate) fn config_dir(&self) -> Result<Option<String>, ClaudeError> {
        self.inner.config_dir.get().map_err(ClaudeError::Settings)
    }

    /// Claude's own default, which an empty setting runs under.
    pub(crate) fn default_config_dir(&self) -> Option<String> {
        config_dir::default_dir(config_dir::home().as_deref())
    }

    /// Make what a person typed the config directory new Tasks run under,
    /// once Claude shows it is signed in there. Tasks that already exist keep
    /// theirs.
    pub(crate) async fn save_config_dir(
        &self,
        typed: &str,
    ) -> Result<Option<String>, ConfigDirSaveError> {
        let config_dir = config_dir::validate(
            std::ffi::OsStr::new("claude"),
            typed,
            config_dir::home().as_deref(),
        )
        .await?;
        self.keep_config_dir(config_dir.clone()).await?;
        Ok(config_dir)
    }

    /// Run new Tasks under `config_dir`, as a saved setting would, without
    /// asking Claude whether it is signed in there.
    #[cfg(test)]
    pub(crate) async fn run_new_tasks_under(&self, config_dir: &str) {
        self.keep_config_dir(Some(config_dir.to_string()))
            .await
            .expect("a test client keeps its setting in memory");
    }

    /// The model list belongs to the account it was asked under, so another
    /// directory forgets it.
    async fn keep_config_dir(&self, config_dir: Option<String>) -> std::io::Result<()> {
        if self.inner.config_dir.save(config_dir)? {
            *self.inner.models.lock().await = None;
        }
        Ok(())
    }

    pub(crate) fn subscribe(&self) -> broadcast::Receiver<ClaudeRuntimeEvent> {
        self.inner.events.subscribe()
    }

    // -----------------------------------------------------------------------
    // Sessions
    // -----------------------------------------------------------------------

    /// Begin a conversation, and watch it.
    ///
    /// The identifier is minted here and handed to the agent, so that a Task,
    /// a runner session, and a Claude session are one name rather than three.
    ///
    /// Nothing is waited for. Measured against CLI 2.1.236: the agent says
    /// nothing at all until it is given something to do — `system/init` follows
    /// the first prompt rather than preceding it — so a conversation is open the
    /// moment its session is attached, and what the agent says about itself
    /// arrives later as a settings report.
    #[cfg(test)]
    pub(crate) async fn start_conversation(
        &self,
        cwd: &str,
        config_dir: Option<&str>,
        options: &ClaudeTurnOptions,
    ) -> Result<Conversation, ClaudeError> {
        self.start_conversation_for(ConversationRole::Task, cwd, config_dir, options)
            .await
    }

    pub(crate) async fn start_conversation_for(
        &self,
        role: ConversationRole,
        cwd: &str,
        config_dir: Option<&str>,
        options: &ClaudeTurnOptions,
    ) -> Result<Conversation, ClaudeError> {
        let id = uuid::Uuid::new_v4().to_string();
        if role == ConversationRole::Bot {
            self.bots.register(&id);
        }
        let session = self
            .open_session(&id, cwd, config_dir, SessionStart::Fresh, options)
            .await
            .inspect_err(|_| self.bots.forget(&id))?;
        Ok(self.conversation_of(&session).await)
    }

    /// Open a conversation Caffold already knows the identifier of.
    ///
    /// A session the runner is still holding is taken over; one it is not is
    /// resumed, which is how the agent restores a conversation it wrote to its
    /// own transcript.
    pub(crate) async fn open_conversation(
        &self,
        conversation_id: &str,
        cwd: &str,
        config_dir: Option<&str>,
        options: &ClaudeTurnOptions,
    ) -> Result<Conversation, ClaudeError> {
        if let Some(session) = self.session(conversation_id).await {
            return Ok(self.conversation_of(&session).await);
        }
        let session = self
            .open_session(
                conversation_id,
                cwd,
                config_dir,
                SessionStart::Resume,
                options,
            )
            .await?;
        Ok(self.conversation_of(&session).await)
    }

    /// Stop the runner and start a fresh one, reporting the replacement.
    ///
    /// Every session ends with the old runner and every Task it was running
    /// goes idle; conversations resume from their files as Tasks are opened. What this buys is a runner
    /// running the currently installed binary, a model list asked for again,
    /// and a deliberate way to put the whole Claude runtime down and up again.
    /// Refused while a restart or update is already under way.
    pub(crate) async fn restart_runtime(
        &self,
    ) -> Result<caffold_runner::protocol::DaemonStatus, ClaudeError> {
        let _change = self
            .inner
            .runtime_change
            .try_lock()
            .map_err(|_| ClaudeError::RuntimeBusy)?;
        self.replace_runner().await
    }

    /// The restart itself, for a caller already holding the runtime change.
    async fn replace_runner(&self) -> Result<caffold_runner::protocol::DaemonStatus, ClaudeError> {
        let sessions: Vec<Arc<Session>> =
            self.inner.sessions.lock().await.values().cloned().collect();
        for session in &sessions {
            session.closing.store(true, Ordering::Relaxed);
        }
        let restarted = self.inner.runner.restart().await;
        if restarted.is_err() {
            // Nothing ended; what these sessions do next is the agent's doing.
            for session in &sessions {
                session.closing.store(false, Ordering::Relaxed);
            }
        } else {
            *self.inner.models.lock().await = None;
        }
        restarted
    }

    /// The runner retains both live conversations and a final output stream
    /// that still needs draining. Listing these starts no process. Writer
    /// checks use only the running children below.
    pub(crate) async fn live_conversations(&self) -> Vec<String> {
        self.inner.runner.live_sessions().await
    }

    pub(crate) async fn has_unobserved_writer(&self, task: &str) -> Result<bool, ClaudeError> {
        Ok(self
            .inner
            .runner
            .checked_live_sessions()
            .await?
            .iter()
            .any(|id| id == task))
    }

    /// Let go of a conversation. Nothing happens.
    ///
    /// Caffold lets go of a Codex conversation once nothing has needed it for
    /// a while, and Codex stops reporting it. A Claude session is a
    /// process on one attached connection: letting go means detaching, and
    /// taking it back means attaching again, which the runner refuses while the
    /// old connection is still closing. So the session is held for as long as
    /// it lives, and [`ClaudeClient::close_conversation`] is what ends it.
    ///
    /// The cost of holding is a process per Task a person has opened, which is
    /// the idle-session question recorded against this integration and not yet
    /// answered.
    pub(crate) async fn stop_watching(&self, _conversation_id: &str) -> Result<(), ClaudeError> {
        Ok(())
    }

    /// End a conversation and the process behind it.
    pub(crate) async fn close_conversation(
        &self,
        conversation_id: &str,
    ) -> Result<(), ClaudeError> {
        let _opening = self.opening(conversation_id).await?;
        let held = self.session(conversation_id).await;
        if let Some(session) = &held {
            session.closing.store(true, Ordering::Relaxed);
        }
        let result = self.inner.runner.close(conversation_id).await;
        if result.is_ok() {
            self.inner.sessions.lock().await.remove(conversation_id);
        } else if let Some(session) = held {
            session.closing.store(false, Ordering::Relaxed);
        }
        result
    }

    /// A conversation as it stands, if anyone is watching it.
    ///
    /// Nothing is started to find out. A conversation nobody is watching is not
    /// doing anything — the agent only works while a turn is running, and a
    /// turn only runs on a session — so the absence of a session is an answer
    /// rather than a reason to go and get one. It is the answer that matters
    /// where this is asked: putting a Task away should not start it first.
    pub(crate) async fn watched_conversation(&self, conversation_id: &str) -> Option<Conversation> {
        let session = self.session(conversation_id).await?;
        Some(self.conversation_of(&session).await)
    }

    /// Whether the agent still has this conversation written down.
    ///
    /// This is the whole of a local session's existence: no server holds a
    /// copy, so the file being there is the conversation being there.
    ///
    /// Asked once per row of a list, and answered by a disk that may be a
    /// network away, so the look happens off the runtime's own threads.
    pub(crate) async fn was_written_down(
        &self,
        cwd: &str,
        config_dir: Option<&str>,
        conversation_id: &str,
    ) -> bool {
        let Some(path) = self
            .projects(config_dir)
            .and_then(|projects| transcript::locate(&projects, cwd, conversation_id))
        else {
            return false;
        };
        tokio::task::spawn_blocking(move || path.exists())
            .await
            .unwrap_or(false)
    }

    /// Archived history uses its known native location, with a unique Session
    /// ID fallback when its effective workspace has moved.
    pub(crate) async fn recorded_conversation_exists(
        &self,
        cwd: &str,
        config_dir: Option<&str>,
        conversation_id: &str,
    ) -> Result<bool, ClaudeError> {
        let Some(projects) = self.projects(config_dir) else {
            return Ok(false);
        };
        let id = conversation_id.to_string();
        let cwd = cwd.to_string();
        tokio::task::spawn_blocking(move || match transcript::resolve(&projects, &cwd, &id) {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(ClaudeError::History(error.to_string())),
        })
        .await
        .map_err(|error| ClaudeError::History(error.to_string()))?
    }

    /// Remove a conversation from the world.
    ///
    /// What the agent wrote is a local session in its entirety: there is
    /// nothing to ask a server to forget, and nothing that comes back.
    ///
    /// The session is closed first, because a process still writing to a file
    /// that has been removed would write the conversation back.
    pub(crate) async fn erase(
        &self,
        conversation_id: &str,
        cwd: &str,
        config_dir: Option<&str>,
    ) -> Result<(), ClaudeError> {
        self.close_conversation(conversation_id).await?;

        // Not knowing where it is, is not the same as it being gone. Reporting
        // this as done would delete the only row pointing at a conversation
        // that is still on disk.
        let Some((projects, written)) = self.projects(config_dir).and_then(|projects| {
            let written = transcript::locate(&projects, cwd, conversation_id)?;
            Some((projects, written))
        }) else {
            return Err(ClaudeError::Runner(format!(
                "cannot work out where conversation {conversation_id} is written down"
            )));
        };

        let id = conversation_id.to_string();
        tokio::task::spawn_blocking(move || {
            let written = match std::fs::symlink_metadata(&written) {
                Ok(_) => written,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    match transcript::find(&projects, &id) {
                        Ok(found) => found,
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => written,
                        Err(error) => return Err(error),
                    }
                }
                Err(error) => return Err(error),
            };
            transcript::erase(&written)
        })
        .await
        .map_err(|error| ClaudeError::Runner(error.to_string()))?
        .map_err(|error| {
            ClaudeError::Runner(format!("could not remove what the agent wrote: {error}"))
        })
    }

    /// Where this conversation works now.
    ///
    /// A session that moved into a worktree carries the new directory; the row
    /// Caffold claimed the Task from still names where it started.
    pub(crate) async fn working_directory(&self, conversation_id: &str) -> Option<String> {
        let session = self.session(conversation_id).await?;
        let cwd = session.cwd.lock().await.clone();
        (!cwd.trim().is_empty()).then_some(cwd)
    }

    async fn session(&self, conversation_id: &str) -> Option<Arc<Session>> {
        self.inner
            .sessions
            .lock()
            .await
            .get(conversation_id)
            .cloned()
    }

    async fn require_session(&self, conversation_id: &str) -> Result<Arc<Session>, ClaudeError> {
        self.session(conversation_id)
            .await
            .ok_or_else(|| ClaudeError::NotWatching(conversation_id.to_string()))
    }

    /// The newest turn the conversation on disk holds.
    async fn newest_filed_turn(
        &self,
        cwd: &str,
        config_dir: Option<&str>,
        id: &str,
    ) -> Option<Turn> {
        let path = self
            .projects(config_dir)
            .and_then(|projects| transcript::locate(&projects, cwd, id))?;
        let reading = tokio::task::spawn_blocking(move || transcript::read(&path, None, 1))
            .await
            .ok()?
            .ok()?;
        reading.page.turns.into_iter().next()
    }

    /// The newest turn on disk, once the agent has filed it as answering
    /// something pending: a report on one of the `reported` tasks, the result
    /// one of the `backgrounded` subagents handed back, or messages among the
    /// `steered` ones that reached the agent after the turn they were added to
    /// had ended.
    ///
    /// Those messages are filed as one prompt under the uuid the last of them
    /// went out with, right after the turn they were added to, and that turn
    /// holds the ones it did take in.
    async fn filed_own_turn(
        &self,
        cwd: &str,
        config_dir: Option<&str>,
        id: &str,
        reported: &[String],
        backgrounded: &[String],
        steered: &[Steered],
    ) -> Option<(Turn, Answers)> {
        let path = self
            .projects(config_dir)
            .and_then(|projects| transcript::locate(&projects, cwd, id))?;
        let reading = tokio::task::spawn_blocking(move || transcript::read(&path, None, 2))
            .await
            .ok()?
            .ok()?;
        let mut filed = reading.page.turns.into_iter();
        let newest = filed.next()?;

        if let TurnOrigin::BackgroundTask(task) = &newest.origin {
            let task_id = task
                .task_id
                .clone()
                .filter(|task_id| reported.contains(task_id))?;
            return Some((newest, Answers::Report { task_id }));
        }

        let hand_back = BackgroundTaskDelivery::HandBack {
            turn_id: newest.id.clone(),
        };
        if let Some(observation) = reading
            .background_tasks
            .into_iter()
            .find(|observation| observation.delivery == hand_back)
        {
            let task_id = observation
                .task
                .task_id
                .filter(|task_id| backgrounded.contains(task_id))?;
            return Some((newest, Answers::HandBack { task_id }));
        }

        let sent_into = steered
            .iter()
            .find(|steered| steered.message == newest.id)?
            .turn
            .clone();
        let taken_in = filed
            .next()
            .filter(|earlier| earlier.id == sent_into)
            .map(|earlier| {
                earlier
                    .items
                    .into_iter()
                    .map(|item| item.id)
                    .collect::<Vec<_>>()
            });
        let messages = match taken_in {
            Some(taken_in) => steered
                .iter()
                .filter(|steered| steered.turn == sent_into)
                .map(|steered| steered.message.clone())
                .filter(|message| !taken_in.contains(&translate::steer_item_id(message)))
                .collect(),
            // Without that turn to hand, the one message known to have missed
            // it is the one heading this turn.
            None => vec![newest.id.clone()],
        };
        Some((
            newest,
            Answers::LateMessages {
                sent_into,
                messages,
            },
        ))
    }

    fn publish(&self, event: ClaudeRuntimeEvent) {
        if self.reading != Reading::Replay {
            let _ = self.inner.events.send(event);
        }
    }

    fn report(&self, conversation_id: &str, kind: SessionEventKind) {
        self.publish(ClaudeRuntimeEvent::Session(Box::new(SessionEvent {
            thread_id: conversation_id.to_string(),
            kind,
        })));
    }

    /// Say that a turn ended, after whatever it abandoned on the way out, and
    /// ask for it to be read again when a stop took messages out of it.
    fn report_turn_ended(&self, conversation_id: &str, ended: EndedTurn, at_ms: u64) {
        let EndedTurn {
            turn,
            changed,
            retold,
        } = ended;
        for item in changed {
            self.report(
                conversation_id,
                SessionEventKind::ItemChanged {
                    turn_id: turn.id.clone(),
                    item,
                    at_ms,
                },
            );
        }
        self.report(
            conversation_id,
            SessionEventKind::TurnEnded {
                turn: TurnState::from(&turn),
            },
        );
        if retold {
            self.publish(ClaudeRuntimeEvent::TurnRetold {
                conversation_id: conversation_id.to_string(),
                turn_id: turn.id,
            });
        }
    }

    /// Say that a turn opened, and what it already holds.
    fn report_turn_opened(&self, conversation_id: &str, turn: Turn) {
        self.report(
            conversation_id,
            SessionEventKind::TurnStarted {
                turn: TurnState::from(&turn),
            },
        );
        for item in turn.items {
            self.report(
                conversation_id,
                SessionEventKind::ItemChanged {
                    turn_id: turn.id.clone(),
                    at_ms: item
                        .observed_at_ms
                        .or(turn.started_at_ms)
                        .unwrap_or_else(now_ms),
                    item,
                },
            );
        }
    }

    // -----------------------------------------------------------------------
    // Turns
    // -----------------------------------------------------------------------

    /// Retitle the agent's own session, so the name Caffold keeps is also the
    /// name the agent's own surfaces show.
    pub(crate) async fn rename_conversation(
        &self,
        conversation_id: &str,
        title: &str,
    ) -> Result<(), ClaudeError> {
        let session = self.require_session(conversation_id).await?;
        session
            .control(protocol::rename_session_request(title))
            .await
            .map(|_| ())
    }

    /// Begin a turn, and report it as begun.
    ///
    /// The turn is named here, before the prompt is sent, and the agent files
    /// the prompt under that name. That is the name every item of this turn is
    /// reported under, the name that stops it, and the name the transcript will
    /// know it by — which is what makes reading this turn back later find this
    /// turn rather than another one just like it.
    pub(crate) async fn start_turn(
        &self,
        conversation_id: &str,
        prompt: &str,
        images: &[String],
        options: &ClaudeTurnOptions,
    ) -> Result<Turn, ClaudeError> {
        let session = self.require_session(conversation_id).await?;
        self.wait_for_no_running_turn(&session).await?;
        self.ensure_mcp(&session).await?;
        self.apply_settings(&session, options).await?;

        let (name, frame) = protocol::user_message(prompt, images);
        // Sent and opened under one hold of the session's state: nothing the
        // agent says, and nobody reading the conversation, can come between
        // the prompt being on its way and the turn existing to receive what
        // follows — and a prompt the runner refuses leaves nothing behind.
        // The hold spans the runner answering, one local round trip; a runner
        // that does not answer invalidates its connection on timeout.
        let turn = {
            let _transition = session.transition.lock().await;
            let mut state = session.state.lock().await;
            // A turn already running would be lost: its items would go on
            // arriving under an identifier nothing reads any more, and it would
            // spin for as long as the conversation is shown. Adding to a
            // running turn is steering, which is a different thing to ask for.
            if let Some(running) = turn_in_the_way(&state, conversation_id) {
                return Err(running);
            }
            if state.ended {
                return Err(ClaudeError::Agent(format!(
                    "Claude conversation {conversation_id} has ended"
                )));
            }
            session
                .send(Input::Prompt {
                    id: &name,
                    frame,
                    state: &state,
                })
                .await?;
            // An idle the agent last reported was said before this prompt and
            // says nothing about it; until the agent speaks of this turn, the
            // turn being open is what the conversation is doing. A report of
            // working stands: the agent does not say it again for a turn that
            // begins while it is still working.
            if state.activity == Some(SessionActivity::Idle) {
                state.activity = None;
            }
            open_turn(
                &mut state,
                &name,
                translate::prompt_content_of(prompt, images),
            )
        };

        // Said to be working before the turn is reported: what is assembled
        // between the two reads the conversation as it is, and a turn that
        // has begun is a conversation that is working.
        self.report(
            conversation_id,
            SessionEventKind::StatusChanged {
                status: ThreadStatus::Active {
                    active_flags: Vec::new(),
                },
            },
        );
        self.report_turn_opened(conversation_id, turn.clone());
        Ok(turn)
    }

    /// Hold a new turn while the agent is in one it began on its own that is
    /// still being named.
    ///
    /// The agent files the prompt such a turn answers a moment after the turn
    /// begins and before it says anything, so the turn is soon named, and a
    /// prompt sent meanwhile belongs in it. Once it is named the refusal says
    /// a turn is running, which is what sends the prompt there instead. A turn
    /// that cannot be named refuses a new one for as long as it runs.
    async fn wait_for_no_running_turn(&self, session: &Arc<Session>) -> Result<(), ClaudeError> {
        let deadline = tokio::time::Instant::now() + ANSWER_TIMEOUT;
        loop {
            self.name_unowned_turn(session, false).await;
            self.name_monitor_turn(session).await;
            {
                let state = session.state.lock().await;
                if state.active_turn.is_some() || state.unowned_turn != Some(UnownedTurn::Naming) {
                    return turn_in_the_way(&state, &session.id).map_or(Ok(()), Err);
                }
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(ClaudeError::Protocol(format!(
                    "claude did not file the prompt of a turn it began within {} seconds",
                    ANSWER_TIMEOUT.as_secs()
                )));
            }
            let _ =
                tokio::time::timeout(FILING_POLL, session.unowned_turn_settled.notified()).await;
        }
    }

    /// Add to a turn already running.
    ///
    /// The agent takes this at its next tool-call boundary rather than at once,
    /// so this reports that the message was accepted, never that it was read.
    /// A turn that ends first leaves the message to a turn of its own, which
    /// is named by the message.
    pub(crate) async fn steer_turn(
        &self,
        conversation_id: &str,
        turn_id: &str,
        prompt: &str,
        images: &[String],
    ) -> Result<ConversationItem, ClaudeError> {
        let session = self.require_session(conversation_id).await?;
        let (name, frame) = protocol::user_message(prompt, images);
        let (item, said_at_ms) = {
            let _transition = session.transition.lock().await;
            let mut state = session.state.lock().await;
            if state.active_turn.as_deref() != Some(turn_id) {
                return Err(ClaudeError::TurnGone(format!(
                    "turn {turn_id} is not running on conversation {conversation_id}"
                )));
            }
            session
                .send(Input::Prompt {
                    id: &name,
                    frame,
                    state: &state,
                })
                .await?;
            let said_at_ms = now_ms();
            let item = translate::steer_item(
                &name,
                translate::prompt_content_of(prompt, images),
                Some(said_at_ms),
            );
            place_item(&mut state, turn_id, item.clone());
            state.steered.push(Steered {
                message: name,
                turn: turn_id.to_string(),
            });
            (item, said_at_ms)
        };

        self.report(
            conversation_id,
            SessionEventKind::ItemChanged {
                turn_id: turn_id.to_string(),
                item: item.clone(),
                at_ms: said_at_ms,
            },
        );
        Ok(item)
    }

    /// Stop the session's work where it stands, with a turn open or none, and
    /// everything the agent queued to follow it.
    ///
    /// Caffold declares no stop control for single background tasks, so the
    /// agent's interrupt also ends the subagents it runs in the background.
    /// The agent runs what it has queued the moment a turn stops — messages
    /// added to the turn that it had not taken in, and reports of work it sent
    /// to the background — so they are cancelled with the turn. The agent
    /// names the messages it cancelled by the uuids they went out under; they
    /// leave the turn they were drawn in and are answered as they were sent.
    pub(crate) async fn interrupt_turn(
        &self,
        conversation_id: &str,
    ) -> Result<Vec<CancelledPrompt>, ClaudeError> {
        let session = self.require_session(conversation_id).await?;
        let answer = session
            .control(json!({ "subtype": "interrupt", "cancel_queued": true }))
            .await?;
        let cancelled = match serde_json::from_value::<Option<InterruptReceipt>>(answer.payload) {
            Ok(receipt) => receipt.unwrap_or_default().cancelled,
            Err(error) => {
                self.publish(ClaudeRuntimeEvent::Diagnostic {
                    message: format!(
                        "claude {conversation_id} stopped a turn without a readable account of \
                         what it cancelled with it: {error}"
                    ),
                });
                Vec::new()
            }
        };

        let (prompts, retold) = withdraw_cancelled(&mut *session.state.lock().await, &cancelled);
        for turn_id in retold {
            self.publish(ClaudeRuntimeEvent::TurnRetold {
                conversation_id: conversation_id.to_string(),
                turn_id,
            });
        }
        Ok(prompts)
    }

    // -----------------------------------------------------------------------
    // Reading a session
    // -----------------------------------------------------------------------

    async fn conversation_of(&self, session: &Arc<Session>) -> Conversation {
        let session_cwd = session.cwd.lock().await.clone();
        let state = session.state.lock().await;
        let introduction = state.introduction.clone().unwrap_or_default();
        Conversation {
            id: session.id.clone(),
            title: None,
            preview: state
                .turns
                .first()
                .and_then(|turn| turn.items.first())
                .map(preview_of)
                .unwrap_or_default(),
            status: status_of(&state),
            background_work: BackgroundWork::detached(
                state.background_tasks.is_active() && !state.ended,
            ),
            cwd: introduction
                .cwd
                .clone()
                .unwrap_or_else(|| session_cwd.clone()),
            transcript_path: None,
            created_at_ms: state.opened_at_ms,
            updated_at_ms: state.moved_at_ms,
            recency_at_ms: Some(state.moved_at_ms),
            turns: state.turns.clone(),
        }
    }

    /// Read the native transcript without opening a process or adding live items.
    pub(crate) async fn read_recorded_history(
        &self,
        conversation_id: &str,
        cwd: &str,
        config_dir: Option<&str>,
        cursor: Option<&str>,
    ) -> Result<RecordedPage, ClaudeError> {
        let session = self.session(conversation_id).await;
        let (cwd, config_dir, _settled) = match &session {
            Some(session) => {
                let settled = session.relocation.read().await;
                (
                    session.cwd.lock().await.clone(),
                    session.config_dir.as_deref(),
                    Some(settled),
                )
            }
            None => (cwd.to_string(), config_dir, None),
        };

        let projects = self
            .projects(config_dir)
            .ok_or_else(|| ClaudeError::History("Cannot locate the recorded transcript.".into()))?;
        let id = conversation_id.to_string();
        let watched = session.is_some();
        let cursor = cursor.map(str::to_string);
        let (identity, reading) = tokio::task::spawn_blocking(move || {
            let path = if watched {
                transcript::locate(&projects, &cwd, &id)
                    .ok_or_else(|| ClaudeError::History("Invalid recorded Session ID.".into()))?
            } else {
                transcript::resolve(&projects, &cwd, &id)
                    .map_err(|error| ClaudeError::History(error.to_string()))?
            };
            let metadata = std::fs::symlink_metadata(&path)
                .map_err(|error| ClaudeError::History(error.to_string()))?;
            if !metadata.file_type().is_file() {
                return Err(ClaudeError::History(
                    "The recorded transcript is not an ordinary file.".into(),
                ));
            }
            let reading = transcript::read_existing(&path, cursor.as_deref(), 1)
                .map_err(|error| ClaudeError::History(error.to_string()))?;
            Ok::<_, ClaudeError>((format!("claude:{}", path.display()), reading))
        })
        .await
        .map_err(|error| ClaudeError::History(error.to_string()))??;

        Ok(RecordedPage {
            identity,
            page: reading.page,
            warnings: if reading.unreadable == 0 {
                Vec::new()
            } else {
                vec![format!(
                    "{} transcript record(s) could not be read; this history is incomplete.",
                    reading.unreadable
                )]
            },
        })
    }

    /// A conversation's turns, newest first, and where the older ones are.
    ///
    /// The history is the agent's transcript, not what this session remembers,
    /// because the session remembers only what it watched and a Task outlives
    /// every session that ever ran it.
    ///
    /// Which directory it is read from is the running session's to say, not
    /// the caller's. A Task is recorded as isolated the moment its worktree
    /// stands, but the agent only relocates the transcript when the session
    /// itself moves, which it will not do mid-turn — so for as long as that
    /// move is outstanding the caller names a file that is not there yet, and
    /// reading it would report a conversation with nothing in it. A read that
    /// arrives while the session is being moved waits for the agent to answer
    /// the move. `cwd` is the answer for a conversation nothing is running: no
    /// session to ask, and where the Task last worked is where the agent left
    /// its transcript.
    ///
    /// What a running session knows is laid over the top of it. Both describe
    /// the same turns under the same names, and where they differ the session
    /// is the one that can say a turn is still running, that a tool is waiting
    /// on an answer, or that a failed tool result was somebody declining.
    pub(crate) async fn read_turns(
        &self,
        conversation_id: &str,
        cwd: &str,
        config_dir: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<TurnPage, ClaudeError> {
        let session = self.session(conversation_id).await;
        let (cwd, config_dir, settled) = match &session {
            Some(session) => {
                let settled = session.relocation.read().await;
                (
                    session.cwd.lock().await.clone(),
                    session.config_dir.as_deref(),
                    Some(settled),
                )
            }
            None => (cwd.to_string(), config_dir, None),
        };

        let path = self
            .projects(config_dir)
            .and_then(|projects| transcript::locate(&projects, &cwd, conversation_id))
            .ok_or_else(|| {
                ClaudeError::History(format!(
                    "cannot work out where conversation {conversation_id} is written down"
                ))
            })?;
        let cursor = cursor.map(str::to_string);
        let reading =
            tokio::task::spawn_blocking(move || transcript::read(&path, cursor.as_deref(), limit))
                .await
                .map_err(|error| ClaudeError::History(format!("history reader stopped: {error}")))?
                .map_err(|error| ClaudeError::History(error.to_string()))?;
        drop(settled);

        if reading.unreadable > 0 {
            self.publish(ClaudeRuntimeEvent::Diagnostic {
                message: format!(
                    "conversation {conversation_id} has {} line(s) this release cannot read; \
                     what is shown is missing that much of it",
                    reading.unreadable
                ),
            });
        }

        let mut page = reading.page;
        if let Some(session) = session {
            let state = session.state.lock().await;
            for turn in &state.turns {
                if let Some(known) = page.turns.iter_mut().find(|known| known.id == turn.id) {
                    *known = turn.clone();
                }
            }
        }
        Ok(page)
    }

    // -----------------------------------------------------------------------
    // Approvals
    // -----------------------------------------------------------------------

    /// Answer a question the agent is blocked on.
    #[cfg(test)]
    pub(crate) async fn resolve_approval(
        &self,
        conversation_id: &str,
        approval_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), ClaudeError> {
        self.resolve_approval_from(
            conversation_id,
            approval_id,
            decision,
            ApprovalSource::Human,
        )
        .await
    }

    async fn resolve_approval_from(
        &self,
        conversation_id: &str,
        approval_id: &str,
        decision: ApprovalDecision,
        source: ApprovalSource,
    ) -> Result<(), ClaudeError> {
        let session = self.require_session(conversation_id).await?;
        // Keep the request answerable on definite refusal. The state lock
        // also keeps a racing tool result behind the accepted decision.
        {
            let _transition = session.transition.lock().await;
            let mut state = session.state.lock().await;
            let pending = state
                .pending_approvals
                .get(approval_id)
                .ok_or_else(|| ClaudeError::NoSuchApproval(approval_id.to_string()))?;
            let mut answer = approval_answer(decision, &pending.suggestions)?;
            if source == ApprovalSource::CallPolicy {
                answer["message"] = json!("Caffold denied extra permission during a voice call.");
            }
            let declined = match decision {
                ApprovalDecision::Deny | ApprovalDecision::DenyAndStop => pending.item_id.clone(),
                _ => None,
            };
            session
                .send(Input::Answer {
                    id: approval_id,
                    body: answer,
                    declined: declined.as_deref(),
                })
                .await?;
            state.pending_approvals.remove(approval_id);
            if let Some(item_id) = declined {
                state.declined.insert(item_id);
            }
        }
        self.report_status(&session).await;
        if matches!(decision, ApprovalDecision::DenyAndStop) {
            // A plain stop, which leaves what the agent queued to follow the
            // turn: nothing here hands a cancelled message back to the person
            // who sent it.
            session.control(json!({ "subtype": "interrupt" })).await?;
        }
        Ok(())
    }
}

impl Session {
    async fn send(&self, input: Input<'_>) -> Result<(), ClaudeError> {
        if self.closing.load(Ordering::Relaxed) {
            return Err(ClaudeError::NotWatching(self.id.clone()));
        }
        self.frames.lock().await.send(input).await
    }

    /// Ask the agent something over the control protocol, and wait.
    async fn control(&self, body: Value) -> Result<protocol::ControlAnswer, ClaudeError> {
        // A surviving child can still answer the previous backend's request.
        let request_id = format!("caffold-{}", uuid::Uuid::new_v4());
        let (sender, receiver) = oneshot::channel();
        {
            let mut pending = self.pending.lock().await;
            pending.retain(|_, waiter| !waiter.is_closed());
            pending.insert(request_id.clone(), sender);
        }
        if let Err(error) = self.send(Input::Request(&request_id, body)).await {
            self.pending.lock().await.remove(&request_id);
            return Err(error);
        }
        match tokio::time::timeout(ANSWER_TIMEOUT, receiver).await {
            Ok(Ok(Ok(value))) => Ok(value),
            Ok(Ok(Err(message))) => Err(ClaudeError::Agent(message)),
            Ok(Err(_)) => Err(ClaudeError::Runner(
                "the Claude session ended before answering".to_string(),
            )),
            Err(_) => {
                self.pending.lock().await.remove(&request_id);
                Err(ClaudeError::Protocol(format!(
                    "claude did not answer within {} seconds",
                    ANSWER_TIMEOUT.as_secs()
                )))
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Where Claude stops
// ---------------------------------------------------------------------------

/// What Claude will accept for a turn.
///
/// Caffold names a model, a depth, and a speed. Which model answers to that
/// name, whether it works at that depth, and whether it has a faster tier are
/// all things the agent itself lists, so they are asked rather than assumed —
/// and asked before anything is created, because a session started under a
/// model that does not exist is a session left behind.
/// Claude's own name for the posture a turn runs under.
///
/// Caffold's reviewed mode is not one of Claude's. What it needs from Claude is
/// the posture that asks about the most, because the reviewer can only answer
/// what the agent actually asks: `default` stops for every call the agent is
/// not sure about, while `auto` lets the model settle some of them itself.
fn claude_permission_mode(mode: Option<&str>) -> Option<&str> {
    match mode {
        Some(REVIEWED_PERMISSION_MODE) => Some(ASK_EACH_TIME_MODE),
        mode => mode,
    }
}

/// The name Caffold carries Claude's fast mode under.
///
/// Claude Code turns fast mode on and off and gives the faster speed no name of
/// its own, so this one is Caffold's. Only this driver reads it.
pub(crate) const CLAUDE_FAST_SPEED: &str = "fast";

pub(crate) fn claude_runs_fast(speed: &str) -> bool {
    speed == CLAUDE_FAST_SPEED
}

pub(crate) fn claude_speed(fast_mode: bool) -> String {
    if fast_mode {
        CLAUDE_FAST_SPEED
    } else {
        NORMAL_SPEED
    }
    .to_string()
}

/// The speeds a model offers, from whether it has fast mode.
fn claude_speeds(supports_fast_mode: bool) -> Vec<SpeedOption> {
    if !supports_fast_mode {
        return Vec::new();
    }
    vec![SpeedOption {
        id: CLAUDE_FAST_SPEED.to_string(),
        name: "Fast".to_string(),
        description: None,
    }]
}

pub(crate) async fn claude_turn_options(
    client: &ClaudeClient,
    options: &TurnOptions,
) -> Result<ClaudeTurnOptions, TurnRejected> {
    let model = bounded(options.model.as_deref(), 128).ok_or(TurnRejected::Model)?;
    let effort = bounded(options.effort.as_deref(), 32).ok_or(TurnRejected::Effort)?;
    let permission_mode = bounded(
        claude_permission_mode(options.permission_mode.as_deref()),
        64,
    )
    .ok_or(
        // A mode is offered by the agent and carried back verbatim, so one
        // that could not have come from that list is a bad choice rather
        // than a depth the model lacks.
        TurnRejected::Model,
    )?;
    let fast_mode = claude_runs_fast(&options.speed);
    if model.is_none() && effort.is_none() && !fast_mode {
        return Ok(ClaudeTurnOptions {
            model,
            effort,
            fast_mode: false,
            permission_mode,
        });
    }

    let models = client.models().await?;
    let selected = match model.as_deref() {
        Some(requested) => models.iter().find(|candidate| candidate.model == requested),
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
            .reasoning
            .efforts()
            .iter()
            .any(|offered| offered == requested)
    }) {
        return Err(TurnRejected::Effort);
    }
    Ok(ClaudeTurnOptions {
        model,
        effort,
        // A model without a faster tier answers a request for speed with its
        // ordinary one, and the person is told what they got.
        fast_mode: fast_mode
            && selected
                .speeds
                .iter()
                .any(|speed| claude_runs_fast(&speed.id)),
        permission_mode,
    })
}

/// A Claude failure, in the words every agent shares.
///
/// The runner gone is the agent unreachable; a conversation nobody is
/// watching is a conversation that is not there to be asked about; the rest
/// is carried as what happened, in Claude's own words.
impl From<ClaudeError> for AgentError {
    fn from(error: ClaudeError) -> Self {
        match error {
            ClaudeError::Runner(_) => AgentError::Unreachable(error.to_string()),
            // Not watching is not unreachable: the runner is fine and the
            // conversation is simply not there to be asked about.
            ClaudeError::NotWatching(_) => AgentError::ConversationGone(error.to_string()),
            ClaudeError::TurnRunning(_) => AgentError::TurnRunning(error.to_string()),
            ClaudeError::TurnGone(_) => AgentError::TurnGone(error.to_string()),
            ClaudeError::RuntimeBusy => AgentError::Held(error.to_string()),
            ClaudeError::OutcomeUnknown(_)
            | ClaudeError::Busy
            | ClaudeError::Protocol(_)
            | ClaudeError::Agent(_)
            | ClaudeError::History(_)
            | ClaudeError::NoSuchApproval(_)
            | ClaudeError::Settings(_) => AgentError::Failed(error.to_string()),
        }
    }
}

impl From<ClaudeError> for TurnRejected {
    fn from(error: ClaudeError) -> Self {
        Self::Unavailable(error.into())
    }
}

/// What a person chose, in the agent's own words.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ClaudeTurnOptions {
    pub(crate) model: Option<String>,
    pub(crate) effort: Option<String>,
    pub(crate) fast_mode: bool,
    pub(crate) permission_mode: Option<String>,
}

/// Open a turn on a session, under the name it will be known by.
///
/// Whoever calls this holds the session's state, which is what makes the turn
/// exist before anything the agent says next can arrive looking for it.
fn open_turn(state: &mut SessionState, turn_id: &str, said: Vec<MessageContent>) -> Turn {
    let started_at_ms = now_ms();
    let turn = Turn {
        id: turn_id.to_string(),
        origin: TurnOrigin::User,
        status: TurnStatus::InProgress,
        started_at_ms: Some(started_at_ms),
        completed_at_ms: None,
        items: vec![translate::prompt_item(turn_id, said, Some(started_at_ms))],
    };
    take_up_turn(state, turn.clone());
    turn
}

/// Make a turn the one this session is in the middle of, whether it was just
/// opened here or read from what the agent wrote.
fn take_up_turn(state: &mut SessionState, mut turn: Turn) {
    turn.status = TurnStatus::InProgress;
    turn.completed_at_ms = None;
    state.result_observed = false;
    state.active_turn = Some(turn.id.clone());
    state.moved_at_ms = now_ms();
    state.turns.push(turn);
}

/// Move the turn the agent began on its own by `event`, and answer whether the
/// event was one it accepts. These arms are every move there is.
fn move_unowned_turn(state: &mut SessionState, event: UnownedTurnEvent<'_>) -> bool {
    let began_its_own = matches!(
        state.activity,
        Some(SessionActivity::Running | SessionActivity::RequiresAction)
    ) && state.active_turn.is_none()
        && state.quiet_turn.is_none()
        && !state.ended;
    state.unowned_turn = match (state.unowned_turn.as_ref(), event) {
        (None, UnownedTurnEvent::Began) if began_its_own => Some(
            if state.reported_tasks.is_empty()
                && state.backgrounded_tasks.is_empty()
                && state.steered.is_empty()
            {
                UnownedTurn::Unnamed
            } else {
                UnownedTurn::Naming
            },
        ),
        (Some(UnownedTurn::Naming), UnownedTurnEvent::Named { turn, answers })
            if state.active_turn.is_none() =>
        {
            match answers {
                Answers::Report { task_id } => {
                    state.reported_tasks.retain(|reported| *reported != task_id);
                }
                Answers::HandBack { task_id } => {
                    state
                        .backgrounded_tasks
                        .retain(|backgrounded| *backgrounded != task_id);
                }
                Answers::LateMessages {
                    sent_into,
                    messages,
                } => {
                    // Shown in the turn they were added to, which never took
                    // them in.
                    let shown = messages
                        .iter()
                        .map(|message| translate::steer_item_id(message))
                        .collect::<Vec<_>>();
                    if let Some(earlier) = state.turns.iter_mut().find(|turn| turn.id == sent_into)
                    {
                        earlier.items.retain(|item| !shown.contains(&item.id));
                    }
                    state.steered.retain(|steered| steered.turn != sent_into);
                }
            }
            take_up_turn(state, *turn);
            None
        }
        (Some(UnownedTurn::Naming), UnownedTurnEvent::SpokeUnfiled) => Some(UnownedTurn::Unnamed),
        (Some(UnownedTurn::Unnamed), UnownedTurnEvent::Replied(reply)) => {
            Some(UnownedTurn::Replied(reply.to_string()))
        }
        (Some(UnownedTurn::Replied(known)), UnownedTurnEvent::MonitorNamed { reply, turn })
            if known == reply
                && began_its_own
                && !state.turns.iter().any(|known| known.id == turn.id) =>
        {
            take_up_turn(state, *turn);
            None
        }
        (_, UnownedTurnEvent::Ended) => None,
        _ => return false,
    };
    true
}

/// The turn in the way of a new one, as the refusal that says so.
fn turn_in_the_way(state: &SessionState, conversation_id: &str) -> Option<ClaudeError> {
    if state.quiet_turn.is_some() {
        return Some(ClaudeError::Agent(
            "Claude is finishing a settings change".into(),
        ));
    }
    if let Some(running) = state.active_turn.as_deref() {
        return Some(ClaudeError::TurnRunning(format!(
            "turn {running} is still running on conversation {conversation_id}"
        )));
    }
    state.unowned_turn.as_ref().map(|_| {
        ClaudeError::TurnRunning(format!(
            "Claude is answering something it began on its own in conversation {conversation_id}"
        ))
    })
}

/// Take the messages a stop cancelled out of the turns they were drawn in, and
/// answer them as they were sent, in the order they went out, along with the
/// ended turns that lost any.
///
/// The running turn is read again once it ends instead, since a reading that
/// lists it as running leaves what the stream showed of it in place.
fn withdraw_cancelled(
    state: &mut SessionState,
    cancelled: &[String],
) -> (Vec<CancelledPrompt>, Vec<String>) {
    state
        .steered
        .retain(|steered| !cancelled.contains(&steered.message));
    let drawn_as = cancelled
        .iter()
        .map(|message| translate::steer_item_id(message))
        .collect::<Vec<_>>();
    let mut prompts = Vec::new();
    let mut retold = Vec::new();
    for turn in &mut state.turns {
        let (withdrawn, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut turn.items)
            .into_iter()
            .partition(|item| drawn_as.contains(&item.id));
        turn.items = kept;
        if withdrawn.is_empty() {
            continue;
        }
        prompts.extend(withdrawn.into_iter().filter_map(as_sent));
        if state.active_turn.as_deref() == Some(turn.id.as_str()) {
            state.retold_once_ended = Some(turn.id.clone());
        } else {
            retold.push(turn.id.clone());
        }
    }
    (prompts, retold)
}

/// The words of a message Caffold sent, out of the item that draws it.
fn as_sent(item: ConversationItem) -> Option<CancelledPrompt> {
    let ItemKind::UserMessage { text, .. } = item.kind else {
        return None;
    };
    Some(CancelledPrompt { prompt: text })
}

/// A turn this session had open, closed.
struct EndedTurn {
    turn: Turn,
    /// Items changed as the turn closed, published before its end.
    changed: Vec<ConversationItem>,
    /// Whether a stop took messages out of it while it ran, so what the stream
    /// showed of it gives way to a reading of it.
    retold: bool,
}

#[derive(Clone, Serialize, Deserialize)]
struct ReplyText {
    turn_id: String,
    message_id: String,
    item_id: String,
    ended_normally: bool,
}

/// Close the turn the agent has open, with whatever it left unanswered.
///
/// The turn and the tool calls it abandoned are handed back to be reported;
/// nothing is reported from here, because the caller holds the state.
fn end_active_turn(
    state: &mut SessionState,
    status: TurnStatus,
    completed_at_ms: u64,
) -> Option<EndedTurn> {
    // A block the agent stopped writing is never finished, and stays as its
    // pieces left it.
    state.blocks_finished = BlockNumbers::default();
    state.blocks_being_written.clear();
    state.reply_text = None;

    let turn_id = state.active_turn.take()?;
    let retold = state
        .retold_once_ended
        .take()
        .is_some_and(|retold| retold == turn_id);

    let left_open = match status {
        TurnStatus::Completed => ActivityStatus::Completed,
        _ => ActivityStatus::Failed,
    };
    let mut abandoned = state.calls.abandon(left_open);
    if let Some(compaction) = state.compacting.take() {
        abandoned.push(compaction_item(compaction, left_open));
    }
    state.pending_approvals.clear();
    state.declined.clear();

    let turn = state.turns.iter_mut().find(|turn| turn.id == turn_id)?;
    for item in &abandoned {
        replace_item(&mut turn.items, item.clone());
    }
    turn.status = status;
    turn.completed_at_ms = Some(completed_at_ms);
    let turn = turn.clone();
    state.moved_at_ms = completed_at_ms;
    Some(EndedTurn {
        turn,
        changed: abandoned,
        retold,
    })
}

/// The agent compacting its context.
fn compaction_item(id: String, status: ActivityStatus) -> ConversationItem {
    ConversationItem {
        id,
        observed_at_ms: None,
        status,
        kind: ItemKind::ContextCompaction,
    }
}

/// Put an item into a turn this session holds, and note that the conversation
/// moved.
fn place_item(state: &mut SessionState, turn_id: &str, item: ConversationItem) {
    state.moved_at_ms = now_ms();
    if let Some(turn) = state.turns.iter_mut().find(|turn| turn.id == turn_id) {
        replace_item(&mut turn.items, item);
    }
}

/// What the conversation is doing, from what the agent has reported.
fn status_of(state: &SessionState) -> ThreadStatus {
    if state.ended {
        return ThreadStatus::Idle;
    }
    if !state.pending_approvals.is_empty() {
        // Waiting on a person is not being idle, whether or not a turn is open
        // here. A question can come back for a turn the transcript could not
        // name, and reading that as idle would withdraw the very question just
        // recovered.
        return ThreadStatus::Active {
            active_flags: vec![ThreadActiveFlag::WaitingOnApproval],
        };
    }
    if state.quiet_turn.is_some() {
        // A turn Caffold asked for on its own account — a depth change — is
        // not the conversation working, however the agent reports it.
        return ThreadStatus::Idle;
    }
    match state.activity {
        Some(SessionActivity::Idle) => ThreadStatus::Idle,
        Some(SessionActivity::Running | SessionActivity::RequiresAction) => ThreadStatus::Active {
            active_flags: Vec::new(),
        },
        // Sessions started before Caffold enabled Claude's activity reports,
        // or an installation that does not support them, keep the established
        // turn-based behavior. A pending prompt alone remains request state.
        None if state.active_turn.is_some() => ThreadStatus::Active {
            active_flags: Vec::new(),
        },
        None => ThreadStatus::Idle,
    }
}

/// The status Claude used before it exposed session activity independently.
///
/// This remains the fallback for a child that has not proved it can stream
/// activity changes, including one handed back across a backend replacement.
fn turn_status_of(state: &SessionState) -> ThreadStatus {
    if state.ended {
        return ThreadStatus::Idle;
    }
    if !state.pending_approvals.is_empty() {
        return ThreadStatus::Active {
            active_flags: vec![ThreadActiveFlag::WaitingOnApproval],
        };
    }
    match &state.active_turn {
        Some(_) => ThreadStatus::Active {
            active_flags: Vec::new(),
        },
        None => ThreadStatus::Idle,
    }
}

fn preview_of(item: &ConversationItem) -> String {
    match &item.kind {
        ItemKind::UserMessage { text, .. } | ItemKind::AssistantMessage { text, .. } => {
            text.chars().take(120).collect()
        }
        _ => String::new(),
    }
}

/// The answer, in the shape the agent's permission callback expects.
///
/// Optional means absent. The agent validates `updatedInput?: object` and
/// rejects `null` — measured, as a tool failing with "invalid permission
/// result" after a person allowed it — so a field with nothing to say is
/// omitted rather than sent empty. `updatedInput` is never sent at all: it
/// replaces the input the agent already holds, and a person allowing a call
/// changed nothing, so absence is the truthful answer.
///
/// Allowing always hands back the whole grant the agent proposed. The
/// proposal is the agent's own "don't ask this again" — a bundle whose parts
/// carry it together, and a subset does not: keeping only its rule entries
/// was probed against the real agent, which then asked about the identical
/// command again. Composing a narrower grant here would be Caffold deciding
/// what a permission means, and one that does not work.
fn approval_answer(decision: ApprovalDecision, suggestions: &Value) -> Result<Value, ClaudeError> {
    Ok(match decision {
        ApprovalDecision::AllowForSession | ApprovalDecision::Cancel => {
            return Err(ClaudeError::Protocol(
                "approval decision is not supported by Claude".to_string(),
            ));
        }
        ApprovalDecision::Allow => json!({ "behavior": "allow" }),
        ApprovalDecision::AllowAlways => {
            let mut answer = json!({ "behavior": "allow" });
            if !suggestions.is_null() {
                answer["updatedPermissions"] = suggestions.clone();
            }
            answer
        }
        ApprovalDecision::Deny | ApprovalDecision::DenyAndStop => json!({
            "behavior": "deny",
            "message": "A person declined this.",
        }),
    })
}

/// Now, as the conversation counts time.
fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
}

/// Put an item in its place, replacing the earlier report of the same one.
fn replace_item(items: &mut Vec<ConversationItem>, mut item: ConversationItem) {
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

/// When the agent says something happened, in milliseconds.
fn parse_timestamp_ms(timestamp: &str) -> Option<u64> {
    chrono::DateTime::parse_from_rfc3339(timestamp)
        .ok()
        .and_then(|moment| u64::try_from(moment.timestamp_millis()).ok())
}

#[cfg(test)]
mod test_support {
    use std::time::Duration;

    use serde_json::json;
    use tokio::sync::broadcast::Receiver;

    use super::*;

    pub(super) const SESSION: &str = "conversation-1";
    pub(super) const CWD: &str = "/Users/example/project";
    /// Long enough for a report to cross a channel, short enough that a report
    /// that never comes fails the test instead of stalling it.
    pub(super) const REPORT_TIMEOUT: Duration = Duration::from_secs(2);

    pub(super) fn init_frame(session_id: &str) -> Value {
        json!({
            "type": "system",
            "subtype": "init",
            "session_id": session_id,
            "cwd": CWD,
            "model": "claude-opus-5",
            "permissionMode": "default",
            "claude_code_version": MINIMUM_SUPPORTED_CLAUDE_CLI_VERSION,
            "capabilities": ["interrupt_receipt_v1"],
            "fast_mode_state": "off",
            "fast_mode_disabled_reason": "extra_usage_disabled",
        })
    }

    pub(super) fn session_state_frame(state: &str) -> Value {
        json!({
            "type": "system",
            "subtype": "session_state_changed",
            "state": state,
        })
    }

    pub(super) fn background_tasks_frame(tasks: Value) -> Value {
        json!({
            "type": "system",
            "subtype": "background_tasks_changed",
            "tasks": tasks,
            "uuid": "tasks-1",
            "session_id": SESSION,
        })
    }

    pub(super) fn report_frame(task_id: &str) -> Value {
        json!({
            "type": "system",
            "subtype": "task_notification",
            "task_id": task_id,
            "status": "completed",
            "session_id": SESSION,
        })
    }

    /// The transcript so far, followed by the report that opens Claude's own turn.
    pub(super) fn filed_report_after(filed: &str, task_id: &str) -> String {
        let content = [
            "<task-notification>",
            &format!("<task-id>{task_id}</task-id>"),
            "<status>completed</status>",
            "</task-notification>",
        ]
        .join("\n");

        let report = json!({
            "type": "user",
            "uuid": "report-1",
            "timestamp": "2026-09-19T02:58:50.681Z",
            "promptSource": "sdk",
            "origin": { "kind": "task-notification" },
            "message": { "role": "user", "content": content },
        });

        format!("{filed}{report}\n")
    }

    pub(super) fn assistant_frame(id: &str, content: Value) -> Value {
        json!({
            "type": "assistant",
            "uuid": "frame-1",
            "timestamp": "2026-08-20T10:15:48.336Z",
            "message": { "id": id, "role": "assistant", "content": content },
        })
    }

    pub(super) fn result_frame(stop_reason: Option<&str>) -> Value {
        json!({
            "type": "result",
            "subtype": "success",
            "is_error": false,
            "stop_reason": stop_reason,
            "usage": {
                "input_tokens": 10,
                "output_tokens": 40,
                "cache_read_input_tokens": 100,
                "cache_creation_input_tokens": 7,
            },
            "modelUsage": { "claude-opus-5": { "contextWindow": 200_000 } },
        })
    }

    pub(super) fn options(model: &str) -> ClaudeTurnOptions {
        ClaudeTurnOptions {
            model: Some(model.to_string()),
            ..ClaudeTurnOptions::default()
        }
    }

    /// A conversation the agent has already written, where it writes them.
    ///
    /// A session Caffold restarted under is one whose whole history is on
    /// disk, so a case about picking one up has to start from a file rather
    /// than from what a stand-in says next.
    pub(super) fn written_conversation() -> tempfile::TempDir {
        let projects = tempfile::tempdir().expect("a projects directory");
        transcript::plant(
            projects.path(),
            CWD,
            SESSION,
            include_str!("claude/transcript/a-session-claude-wrote.jsonl"),
        );
        projects
    }

    /// A client taking up a conversation the agent says it is still working
    /// on, over whatever `projects` holds of it.
    pub(super) async fn taken_up_running(
        projects: PathBuf,
    ) -> (ClaudeClient, MockRunnerHandle, Receiver<ClaudeRuntimeEvent>) {
        let (client, runner) = ClaudeClient::mock_writing_to(projects);
        let events = client.subscribe();
        runner
            .greet_next_session_as(json!({ "response": { "session_state": "running" } }))
            .await;
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;
        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");
        (client, runner, events)
    }

    /// A client watching one conversation the stand-in has already greeted.
    pub(super) async fn watching() -> (ClaudeClient, MockRunnerHandle, Receiver<ClaudeRuntimeEvent>)
    {
        let (client, runner) = ClaudeClient::mock();
        let events = client.subscribe();
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;
        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");
        let mut events = events;
        next_session_event(&mut events, "settings").await;
        (client, runner, events)
    }

    /// The same, for a client that reads the agent's transcripts from
    /// `projects`.
    pub(super) async fn watching_writing_to(
        projects: PathBuf,
    ) -> (ClaudeClient, MockRunnerHandle, Receiver<ClaudeRuntimeEvent>) {
        let (client, runner) = ClaudeClient::mock_writing_to(projects);
        let mut events = client.subscribe();
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;
        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");
        next_session_event(&mut events, "settings").await;
        (client, runner, events)
    }

    /// Start a turn and consume the prompt, which is its own first item.
    pub(super) async fn running_turn(
        client: &ClaudeClient,
        events: &mut Receiver<ClaudeRuntimeEvent>,
        prompt: &str,
    ) -> Turn {
        let turn = client
            .start_turn(SESSION, prompt, &[], &options("opus"))
            .await
            .expect("the turn starts");
        let SessionEventKind::StatusChanged { status } =
            next_session_event(events, "status change").await
        else {
            unreachable!("asked for a status change");
        };
        assert_eq!(
            status,
            ThreadStatus::Active {
                active_flags: Vec::new()
            },
            "a turn that has begun is a conversation that is working, said first"
        );
        let SessionEventKind::ItemChanged { item, .. } = next_session_event(events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert!(
            matches!(item.kind, ItemKind::UserMessage { .. }),
            "the prompt is the turn's first item, the way it is for every agent"
        );
        turn
    }

    /// Every user message written to the session, in order.
    pub(super) async fn spoken(runner: &MockRunnerHandle) -> Vec<String> {
        runner
            .heard(SESSION)
            .await
            .into_iter()
            .filter(|frame| frame["type"] == "user")
            .filter_map(|frame| {
                frame["message"]["content"][0]["text"]
                    .as_str()
                    .map(str::to_string)
            })
            .collect()
    }

    /// The next report of the kind this asks for, or a failure saying it never
    /// came.
    pub(super) async fn next_session_event(
        events: &mut Receiver<ClaudeRuntimeEvent>,
        wanted: &str,
    ) -> SessionEventKind {
        let deadline = tokio::time::Instant::now() + REPORT_TIMEOUT;
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            let event = tokio::time::timeout(remaining, events.recv())
                .await
                .unwrap_or_else(|_| panic!("no {wanted} was reported"))
                .expect("the report channel stays open");
            if let ClaudeRuntimeEvent::Session(event) = event
                && kind_name(&event.kind) == wanted
            {
                return event.kind;
            }
        }
    }

    pub(super) async fn next_approval(
        events: &mut Receiver<ClaudeRuntimeEvent>,
    ) -> ApprovalRequest {
        let deadline = tokio::time::Instant::now() + REPORT_TIMEOUT;
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            let event = tokio::time::timeout(remaining, events.recv())
                .await
                .expect("no approval was reported")
                .expect("the report channel stays open");
            if let ClaudeRuntimeEvent::Approval { request, .. } = event {
                return *request;
            }
        }
    }

    pub(super) async fn next_diagnostic(events: &mut Receiver<ClaudeRuntimeEvent>) -> String {
        let deadline = tokio::time::Instant::now() + REPORT_TIMEOUT;
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            let event = tokio::time::timeout(remaining, events.recv())
                .await
                .expect("no diagnostic was reported")
                .expect("the report channel stays open");
            if let ClaudeRuntimeEvent::Diagnostic { message } = event {
                return message;
            }
        }
    }

    pub(super) fn kind_name(kind: &SessionEventKind) -> &'static str {
        match kind {
            SessionEventKind::ConversationStarted { .. } => "conversation started",
            SessionEventKind::StatusChanged { .. } => "status change",
            SessionEventKind::ActivityChanged { .. } => "activity change",
            SessionEventKind::ConversationReplaced { .. } => "conversation replacement",
            SessionEventKind::BackgroundWorkChanged { .. } => "background work change",
            SessionEventKind::TitleChanged { .. } => "title change",
            SessionEventKind::SettingsChanged { .. } => "settings",
            SessionEventKind::TurnStarted { .. } => "turn start",
            SessionEventKind::TurnEnded { .. } => "turn end",
            SessionEventKind::ItemChanged { .. } => "item",
            SessionEventKind::DiffChanged => "diff",
            SessionEventKind::UsageReported { .. } => "usage",
            SessionEventKind::ContextReported { .. } | SessionEventKind::ContextCleared => {
                "context"
            }
            SessionEventKind::CommandsReported { .. } => "commands",
            SessionEventKind::ApprovalAnsweredElsewhere { .. } => "approval withdrawn",
        }
    }

    /// Wait until the driver has written a frame the predicate accepts.
    pub(super) async fn wrote(
        runner: &MockRunnerHandle,
        accepted: impl Fn(&Value) -> bool,
    ) -> Value {
        tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if let Some(frame) = runner
                    .heard(SESSION)
                    .await
                    .iter()
                    .find(|frame| accepted(frame))
                {
                    return frame.clone();
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the driver answers")
    }
}

#[cfg(test)]
mod tests {
    use crate::agent::driver::ModelReasoning;
    use std::time::Duration;

    #[test]
    fn the_reviewed_mode_runs_claude_under_the_posture_that_asks_the_most() {
        assert_eq!(
            claude_permission_mode(Some(REVIEWED_PERMISSION_MODE)),
            Some("default")
        );
    }

    #[test]
    fn claudes_own_modes_are_carried_back_unchanged() {
        for mode in [
            "default",
            "auto",
            "acceptEdits",
            "plan",
            "bypassPermissions",
        ] {
            assert_eq!(claude_permission_mode(Some(mode)), Some(mode));
        }
        assert_eq!(claude_permission_mode(None), None);
    }

    use serde_json::json;
    use tokio::sync::broadcast::Receiver;

    use super::test_support::*;
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_session_does_not_start_while_another_start_is_in_the_door() {
        // Two young processes can race the account's stored credentials — see
        // [`starting`] — so every start, however it is asked for, waits for
        // the one already going.
        let (client, runner) = ClaudeClient::mock();
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;
        let held = client.hold_starts_for_tests().await;

        let mut opening = tokio::spawn({
            let client = client.clone();
            async move {
                client
                    .open_conversation(SESSION, CWD, None, &options("opus"))
                    .await
            }
        });
        tokio::time::timeout(Duration::from_millis(10), &mut opening)
            .await
            .expect_err("the open waits at the door");

        drop(held);
        opening
            .await
            .expect("the task finishes")
            .expect("the conversation opens once the door is free");
    }

    #[tokio::test]
    async fn a_runtime_restart_forgets_the_model_list() {
        let (client, _runner) = ClaudeClient::mock();
        client
            .offer_models(vec![ModelOption {
                model: "opus".to_string(),
                display_name: "Opus".to_string(),
                description: None,
                is_default: true,
                reasoning: ModelReasoning::unsupported(),
                speeds: Vec::new(),
                supports_auto_mode: true,
            }])
            .await;

        client
            .restart_runtime()
            .await
            .expect("the runtime restarts");

        assert!(
            client.inner.models.lock().await.is_none(),
            "the next model request asks the restarted agent"
        );
    }

    #[tokio::test]
    async fn a_restart_while_the_runtime_changes_is_refused() {
        let (client, _runner) = ClaudeClient::mock();
        let _update = client.inner.runtime_change.lock().await;

        let refused = tokio::time::timeout(REPORT_TIMEOUT, client.restart_runtime())
            .await
            .expect("the restart answers at once");

        assert!(
            matches!(refused, Err(ClaudeError::RuntimeBusy)),
            "{refused:?}"
        );
    }

    #[tokio::test]
    async fn a_rejected_prompt_never_becomes_a_turn() {
        let (client, runner, mut events) = watching().await;
        runner
            .reject_next_send(SESSION, "NotAttached: subscribe before sending")
            .await;

        let refused = client
            .start_turn(SESSION, "run it", &[], &options("opus"))
            .await;

        assert!(
            matches!(
                refused,
                Err(ClaudeError::Runner(ref message))
                    if message == "NotAttached: subscribe before sending"
            ),
            "a runner rejection must not invent a turn: {refused:?}"
        );
        assert!(
            matches!(
                events.try_recv(),
                Err(tokio::sync::broadcast::error::TryRecvError::Empty)
            ),
            "a prompt the runner refused reports no turn or active status"
        );
        assert!(
            runner.prompts(SESSION).await.is_empty(),
            "the rejected frame never reached the agent"
        );
        let watched = client
            .watched_conversation(SESSION)
            .await
            .expect("the conversation is still watched");
        assert!(
            watched.turns.is_empty(),
            "the turn opened for it was taken back: {:?}",
            watched.turns
        );

        client
            .start_turn(SESSION, "try again", &[], &options("opus"))
            .await
            .expect("a rejected prompt leaves the session retryable");
        assert_eq!(spoken(&runner).await, vec!["try again"]);
    }

    #[tokio::test]
    async fn a_steering_message_is_named_before_it_is_sent_and_reported_under_that_name() {
        let (client, runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "run it").await;

        let accepted = client
            .steer_turn(SESSION, &turn.id, "keep going", &[])
            .await
            .expect("the runner takes the steering message");
        let SessionEventKind::ItemChanged {
            turn_id,
            item: reported,
            ..
        } = next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for the reported steering item");
        };

        assert_eq!(turn_id, turn.id);
        assert_eq!(reported, accepted);
        let written = runner.prompts(SESSION).await;
        assert_eq!(
            written.len(),
            2,
            "the prompt, then the steering message: {written:?}"
        );
        let name = written[1]["uuid"].as_str().expect("the message is named");
        assert_eq!(
            accepted.id,
            format!("{name}:steer"),
            "the item is called what the agent was told to file the message as"
        );
        assert!(
            matches!(
                accepted.kind,
                ItemKind::UserMessage { ref text, .. } if text == "keep going"
            ),
            "the accepted item is the message that was steered"
        );
    }

    #[tokio::test]
    async fn two_steering_messages_are_named_apart_and_both_reach_the_agent() {
        let (client, runner, mut events) = watching().await;
        let turn = running_turn(&client, &mut events, "run it").await;

        let first = client
            .steer_turn(SESSION, &turn.id, "first steer", &[])
            .await
            .expect("the first steering message is taken");
        let second = client
            .steer_turn(SESSION, &turn.id, "second steer", &[])
            .await
            .expect("the second is taken without waiting on the first");

        assert_ne!(first.id, second.id);
        let written = runner.prompts(SESSION).await;
        assert_eq!(written.len(), 3, "{written:?}");
        assert_ne!(written[1]["uuid"], written[2]["uuid"]);
        let watched = client
            .watched_conversation(SESSION)
            .await
            .expect("the conversation is still watched");
        let steered: Vec<&str> = watched.turns[0]
            .items
            .iter()
            .filter(|item| item.id.ends_with(":steer"))
            .map(|item| item.id.as_str())
            .collect();
        assert_eq!(steered, [first.id.as_str(), second.id.as_str()]);
    }

    #[tokio::test(start_paused = true)]
    async fn silence_after_a_prompt_neither_ends_the_turn_nor_reports_anything() {
        let (client, runner, mut events) = watching().await;
        // Opening asked how full the context is; that answer is not silence.
        next_session_event(&mut events, "context").await;
        let turn = running_turn(&client, &mut events, "run it").await;

        tokio::time::advance(Duration::from_secs(60)).await;
        tokio::task::yield_now().await;

        assert!(
            matches!(
                events.try_recv(),
                Err(tokio::sync::broadcast::error::TryRecvError::Empty)
            ),
            "a clock is not a Claude runtime event"
        );
        let watched = client
            .watched_conversation(SESSION)
            .await
            .expect("the conversation is still watched");
        assert_eq!(
            watched.status,
            ThreadStatus::Active {
                active_flags: Vec::new()
            }
        );
        assert_eq!(watched.turns[0].id, turn.id);
        assert_eq!(
            watched.turns[0].status,
            TurnStatus::InProgress,
            "silence is not a result"
        );
        assert_eq!(
            runner.prompts(SESSION).await.len(),
            1,
            "and nothing was written again"
        );
    }

    #[tokio::test]
    async fn an_exit_is_terminal_and_takes_no_further_prompt() {
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "run it").await;

        runner.exit(SESSION, Some(0)).await;

        let SessionEventKind::StatusChanged { status } =
            next_session_event(&mut events, "status change").await
        else {
            unreachable!("asked for a status change");
        };
        assert_eq!(status, ThreadStatus::Idle, "the exit is terminal");

        let refused = client
            .start_turn(SESSION, "again", &[], &options("opus"))
            .await;
        assert!(
            refused.is_err(),
            "an ended session takes no prompt: {refused:?}"
        );
        while let Ok(event) = events.try_recv() {
            if let ClaudeRuntimeEvent::Session(event) = event
                && matches!(
                    &event.kind,
                    SessionEventKind::TurnStarted { .. }
                        | SessionEventKind::StatusChanged {
                            status: ThreadStatus::Active { .. },
                        }
                )
            {
                panic!("an ended session cannot become active again: {event:?}");
            }
        }
    }

    #[tokio::test]
    async fn taking_up_a_live_session_is_not_spaced_as_a_start() {
        // A backend restart builds a fresh client over the same runner, and
        // every conversation it takes back up is a hand-back, not a spawn.
        // Spacing those would delay recovery by the spacing per Task, for
        // processes that were never young.
        let (first, runner) = ClaudeClient::mock();
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;
        first
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the first backend opens the conversation");
        assert!(
            first.inner.starts.stamped_at_for_tests().await.is_some(),
            "the open that spawned the session counts as a start"
        );

        let second = ClaudeClient::with_runner_and_projects(
            first.inner.runner.clone(),
            transcript::projects_root(None),
            config_dir::ConfigDirSetting::unsaved(),
        );
        second
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the second backend takes the session up");

        assert_eq!(
            second.inner.starts.stamped_at_for_tests().await,
            None,
            "a session handed back started nothing, so nothing is spaced behind it"
        );
    }

    #[tokio::test]
    async fn an_unprompted_conversation_survives_backend_replacement_by_exact_live_session() {
        // A new Claude Task has no transcript before its ordinary first prompt.
        // The runner-held session is nevertheless exact provider evidence, so
        // a replacement client takes that same session up without inventing a
        // prompt, starting a fresh conversation, or consulting message content.
        let (first, runner) = ClaudeClient::mock();
        let conversation = first
            .start_conversation(CWD, None, &ClaudeTurnOptions::default())
            .await
            .expect("the empty conversation starts");
        assert!(runner.prompts(&conversation.id).await.is_empty());

        let second = ClaudeClient::with_runner_and_projects(
            first.inner.runner.clone(),
            transcript::projects_root(None),
            config_dir::ConfigDirSetting::unsaved(),
        );
        let resumed = second
            .open_conversation(&conversation.id, CWD, None, &ClaudeTurnOptions::default())
            .await
            .expect("the replacement client takes up the live session");

        assert_eq!(resumed.id, conversation.id);
        assert!(resumed.turns.is_empty());
        assert!(runner.prompts(&conversation.id).await.is_empty());
        assert!(second.live_conversations().await.contains(&conversation.id));
    }

    #[tokio::test]
    async fn a_turn_that_is_stopped_leaves_nothing_still_running() {
        let (client, runner, mut events) = watching().await;
        running_turn(&client, &mut events, "run it").await;
        runner
            .say(
                SESSION,
                assistant_frame(
                    "msg_1",
                    json!([{ "type": "tool_use", "id": "toolu_1", "name": "Bash",
                            "input": { "command": "sleep 600" } }]),
                ),
            )
            .await;
        let _started = next_session_event(&mut events, "item").await;

        runner.say(SESSION, result_frame(Some("interrupt"))).await;

        let SessionEventKind::ItemChanged { item, .. } =
            next_session_event(&mut events, "item").await
        else {
            unreachable!("asked for an item");
        };
        assert_eq!(item.id, "toolu_1");
        assert_eq!(
            item.status,
            ActivityStatus::Failed,
            "a command the agent will never answer must stop spinning"
        );

        let SessionEventKind::TurnEnded { turn } =
            next_session_event(&mut events, "turn end").await
        else {
            unreachable!("asked for a turn end");
        };
        assert_eq!(turn.status, TurnStatus::Interrupted);
    }

    #[tokio::test]
    async fn an_approval_blocks_the_turn_and_is_answered_with_the_agents_own_grant() {
        let (client, runner, mut events) = watching().await;
        client
            .start_turn(SESSION, "run it", &[], &options("opus"))
            .await
            .unwrap();

        runner
            .say(
                SESSION,
                json!({
                    "type": "control_request",
                    "request_id": "req-9",
                    "request": {
                        "subtype": "can_use_tool",
                        "tool_name": "Bash",
                        "input": { "command": "rm -rf build" },
                        "tool_use_id": "toolu_7",
                        "decision_reason": { "reason": "destructive command" },
                        "permission_suggestions": [
                            { "type": "addRules", "rules": ["Bash(rm:*)"] },
                            { "type": "setMode", "mode": "acceptEdits", "destination": "session" },
                            { "type": "addDirectories", "directories": ["/tmp"], "destination": "session" },
                        ],
                    },
                }),
            )
            .await;

        let request = next_approval(&mut events).await;
        assert_eq!(request.id, "req-9");
        assert_eq!(request.item_id.as_deref(), Some("toolu_7"));
        assert_eq!(request.title, "Command approval requested");
        assert_eq!(request.detail.command.as_deref(), Some("rm -rf build"));
        assert_eq!(request.reason.as_deref(), Some("destructive command"));
        assert!(request.decisions.contains(&ApprovalDecision::AllowAlways));

        let SessionEventKind::StatusChanged { status } =
            next_session_event(&mut events, "status change").await
        else {
            unreachable!("asked for a status change");
        };
        assert_eq!(
            status,
            ThreadStatus::Active {
                active_flags: vec![ThreadActiveFlag::WaitingOnApproval]
            },
            "a turn waiting on a person is not a turn that is working"
        );

        let overtaken = client
            .resolve_approval(SESSION, "req-gone", ApprovalDecision::Allow)
            .await;
        assert!(
            matches!(overtaken, Err(ClaudeError::NoSuchApproval(_))),
            "a question no longer waiting reads as that, not as an unwatched \
             conversation: {overtaken:?}"
        );

        for unsupported in [ApprovalDecision::AllowForSession, ApprovalDecision::Cancel] {
            assert!(matches!(
                client.resolve_approval(SESSION, "req-9", unsupported).await,
                Err(ClaudeError::Protocol(_))
            ));
        }
        assert!(
            runner
                .heard(SESSION)
                .await
                .iter()
                .all(|frame| frame["type"] != "control_response")
        );

        client
            .resolve_approval(SESSION, "req-9", ApprovalDecision::AllowAlways)
            .await
            .expect("the approval is answered");

        let answer = runner
            .heard(SESSION)
            .await
            .into_iter()
            .find(|frame| frame["type"] == "control_response")
            .expect("an answer was written");
        assert_eq!(answer["response"]["request_id"], "req-9");
        assert_eq!(
            answer["response"]["response"],
            json!({
                "behavior": "allow",
                "updatedPermissions": [
                    { "type": "addRules", "rules": ["Bash(rm:*)"] },
                    { "type": "setMode", "mode": "acceptEdits", "destination": "session" },
                    { "type": "addDirectories", "directories": ["/tmp"], "destination": "session" },
                ],
            }),
            "always hands the whole proposed grant back — a subset was probed \
             and does not stop the agent asking again — and no echoed or null \
             input rides along"
        );
    }

    #[test]
    fn an_allowance_never_carries_a_null_where_the_agent_expects_an_absence() {
        // The agent validates `updatedInput?: object` and rejects null — a
        // tool a person allowed then fails with "invalid permission result".
        let bare = approval_answer(ApprovalDecision::Allow, &Value::Null).unwrap();
        assert_eq!(bare, json!({ "behavior": "allow" }));

        let always_unproposed =
            approval_answer(ApprovalDecision::AllowAlways, &Value::Null).unwrap();
        assert_eq!(
            always_unproposed,
            json!({ "behavior": "allow" }),
            "no proposal from the agent, no invented grant and no null in its place"
        );
    }

    #[tokio::test]
    async fn letting_go_of_a_conversation_keeps_the_session_it_is_reached_on() {
        // Detaching means the runner refuses the next attach while the old
        // connection is still closing, and a prompt would fail for a reason
        // nobody can see.
        let (client, runner, _events) = watching().await;

        client.stop_watching(SESSION).await.expect("letting go");

        client
            .start_turn(SESSION, "still here?", &[], &options("opus"))
            .await
            .expect("a conversation let go of is still a conversation");
        assert_eq!(
            runner.prompts(SESSION).await.len(),
            1,
            "the prompt reached the same session, without attaching again"
        );
    }

    #[tokio::test]
    async fn stopping_a_turn_reaches_the_agent_as_the_agent_words_it() {
        let (client, runner, _events) = watching().await;
        client
            .start_turn(SESSION, "run it", &[], &options("opus"))
            .await
            .unwrap();

        let interrupt = tokio::spawn({
            let client = client.clone();
            async move { client.interrupt_turn(SESSION).await }
        });

        let sent = tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if let Some(frame) = runner
                    .heard(SESSION)
                    .await
                    .into_iter()
                    .find(|frame| frame["request"]["subtype"] == "interrupt")
                {
                    return frame;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the interrupt is written");
        assert_eq!(sent["request"]["subtype"], "interrupt");
        assert_eq!(
            sent["request"]["cancel_queued"], true,
            "what waits behind the turn is cancelled with it, so nothing runs in its place"
        );

        // The agent answers, and the caller stops waiting.
        runner
            .say(
                SESSION,
                json!({
                    "type": "control_response",
                    "response": {
                        "subtype": "success",
                        "request_id": sent["request_id"].as_str().unwrap(),
                        "response": {},
                    },
                }),
            )
            .await;
        interrupt
            .await
            .expect("the interrupt task finishes")
            .expect("the agent accepted it");
    }

    #[tokio::test]
    async fn a_stop_takes_the_messages_it_cancelled_out_of_the_turn_they_were_added_to() {
        // As Claude Code 2.1.274 answers a stop that cancels what waits behind
        // the turn: by the uuids the cancelled messages went out with. One the
        // turn already took in is not among them.
        let (client, runner, mut events) = watching().await;
        let story = running_turn(&client, &mut events, "tell a story").await;
        let picture = "data:image/png;base64,iVBORw0KGgo=".to_string();
        client
            .steer_turn(SESSION, &story.id, "first", &[])
            .await
            .expect("the message is sent");
        client
            .steer_turn(SESSION, &story.id, "second", std::slice::from_ref(&picture))
            .await
            .expect("the message is sent");
        let first = sent_under(&runner, "first").await;
        let second = sent_under(&runner, "second").await;

        runner.hold_next_stop_answer(SESSION).await;
        let stopping = tokio::spawn({
            let client = client.clone();
            async move { client.interrupt_turn(SESSION).await }
        });
        wrote(&runner, |frame| frame["request"]["subtype"] == "interrupt").await;
        runner
            .answer_held_stop(
                SESSION,
                json!({ "still_queued": [], "cancelled": [second] }),
            )
            .await;
        let cancelled = stopping
            .await
            .expect("the stop finishes")
            .expect("the agent accepted it");

        assert_eq!(
            cancelled,
            [CancelledPrompt {
                prompt: "second".to_string(),
            }],
            "the cancelled message comes back as its words were sent, without the picture"
        );
        assert_eq!(
            steer_items_of(&client, &story.id).await,
            [translate::steer_item_id(&first)],
            "the cancelled message is no longer drawn in the turn"
        );
        while let Ok(event) = events.try_recv() {
            assert!(
                !matches!(event, ClaudeRuntimeEvent::TurnRetold { .. }),
                "a turn still running is not read again: the reading would still hold the message"
            );
        }

        runner.say(SESSION, stopped_result()).await;
        assert_eq!(next_retold(&mut events).await, story.id);
    }

    #[tokio::test]
    async fn a_message_a_stop_cancelled_after_its_turn_ended_is_read_again_at_once() {
        // The stop crosses the turn's own end: Claude has queued the message
        // for a turn of its own when it cancels it.
        let (client, runner, mut events) = watching().await;
        let story = running_turn(&client, &mut events, "tell a story").await;
        client
            .steer_turn(SESSION, &story.id, "also say pong", &[])
            .await
            .expect("the message is sent");
        let late = sent_under(&runner, "also say pong").await;

        runner.hold_next_stop_answer(SESSION).await;
        let stopping = tokio::spawn({
            let client = client.clone();
            async move { client.interrupt_turn(SESSION).await }
        });
        wrote(&runner, |frame| frame["request"]["subtype"] == "interrupt").await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        next_session_event(&mut events, "turn end").await;

        runner
            .answer_held_stop(SESSION, json!({ "still_queued": [], "cancelled": [late] }))
            .await;
        stopping
            .await
            .expect("the stop finishes")
            .expect("the agent accepted it");

        assert_eq!(next_retold(&mut events).await, story.id);
        assert!(steer_items_of(&client, &story.id).await.is_empty());
    }

    #[tokio::test]
    async fn a_stop_answered_without_a_readable_account_takes_nothing_out_of_the_turn() {
        // What Claude says it cancelled is the only thing that takes a message
        // out of the turn; an account this release cannot read takes nothing
        // out, and says so.
        let (client, runner, mut events) = watching().await;
        let story = running_turn(&client, &mut events, "tell a story").await;
        client
            .steer_turn(SESSION, &story.id, "also say pong", &[])
            .await
            .expect("the message is sent");

        runner.hold_next_stop_answer(SESSION).await;
        let stopping = tokio::spawn({
            let client = client.clone();
            async move { client.interrupt_turn(SESSION).await }
        });
        wrote(&runner, |frame| frame["request"]["subtype"] == "interrupt").await;
        runner
            .answer_held_stop(SESSION, json!({ "cancelled": "everything" }))
            .await;

        let cancelled = stopping
            .await
            .expect("the stop finishes")
            .expect("the agent accepted it");
        assert!(cancelled.is_empty(), "{cancelled:?}");
        assert_eq!(steer_items_of(&client, &story.id).await.len(), 1);
        let complaint = next_diagnostic(&mut events).await;
        assert!(complaint.contains("cancelled"), "{complaint}");
    }

    /// The uuid the message saying `message` went out under.
    async fn sent_under(runner: &MockRunnerHandle, message: &str) -> String {
        wrote(runner, |frame| {
            frame["message"]["content"][0]["text"] == message
        })
        .await["uuid"]
            .as_str()
            .expect("the message goes out under a uuid")
            .to_string()
    }

    /// Claude's result for a turn stopped by an interrupt, as CLI 2.1.274
    /// words it.
    fn stopped_result() -> Value {
        json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "stop_reason": "tool_use", "session_id": SESSION })
    }

    /// The messages the session draws as added to turn `turn_id`.
    async fn steer_items_of(client: &ClaudeClient, turn_id: &str) -> Vec<String> {
        let session = client.session(SESSION).await.expect("the session");
        let state = session.state.lock().await;
        state
            .turns
            .iter()
            .find(|turn| turn.id == turn_id)
            .expect("the session holds the turn")
            .items
            .iter()
            .map(|item| item.id.clone())
            .filter(|id| id.ends_with(":steer"))
            .collect()
    }

    /// The next turn the driver asks to have read again.
    async fn next_retold(events: &mut Receiver<ClaudeRuntimeEvent>) -> String {
        tokio::time::timeout(REPORT_TIMEOUT, async {
            loop {
                if let ClaudeRuntimeEvent::TurnRetold { turn_id, .. } =
                    events.recv().await.expect("the report channel stays open")
                {
                    return turn_id;
                }
            }
        })
        .await
        .expect("a turn is handed to the transcript")
    }

    #[tokio::test]
    async fn refusing_and_stopping_answers_the_agent_and_interrupts_its_turn() {
        // One decision, two promises: the agent hears the refusal, and the
        // turn it was refused in is told to stop rather than left to try the
        // next thing anyway.
        let (client, runner, mut events) = watching().await;
        client
            .start_turn(SESSION, "run it", &[], &options("opus"))
            .await
            .unwrap();
        runner
            .say(
                SESSION,
                json!({
                    "type": "control_request",
                    "request_id": "req-19",
                    "request": {
                        "subtype": "can_use_tool",
                        "tool_name": "Bash",
                        "input": { "command": "rm -rf build" },
                        "tool_use_id": "toolu_19",
                    },
                }),
            )
            .await;
        let request = next_approval(&mut events).await;

        client
            .resolve_approval(SESSION, &request.id, ApprovalDecision::DenyAndStop)
            .await
            .expect("the refusal is answered");

        let denied = wrote(&runner, |frame| frame["response"]["request_id"] == "req-19").await;
        assert_eq!(denied["response"]["response"]["behavior"], "deny");
        let stop = wrote(&runner, |frame| frame["request"]["subtype"] == "interrupt").await;
        assert!(
            stop["request"].get("cancel_queued").is_none(),
            "a refusal that stops leaves what waits behind the turn, since nothing here hands a \
             cancelled message back to the person who sent it"
        );
    }

    #[tokio::test]
    async fn a_second_turn_does_not_take_the_place_of_one_still_running() {
        // Replacing it would leave the first turn's items arriving under an
        // identifier nothing reads, and the turn itself spinning forever.
        let (client, _runner, mut events) = watching().await;
        let running = running_turn(&client, &mut events, "run it").await;

        let refused = client
            .start_turn(SESSION, "and another", &[], &options("opus"))
            .await;

        assert!(
            matches!(refused, Err(ClaudeError::TurnRunning(ref message)) if message.contains(&running.id)),
            "{refused:?}"
        );
    }

    #[tokio::test]
    async fn a_conversation_is_dated_by_what_caffold_watched() {
        // The agent keeps no record of when a conversation happened, and a
        // Task list that ordered by nothing would sort every Claude Task to
        // the same place.
        let (client, runner, mut events) = watching().await;
        let opened = client
            .open_conversation(SESSION, CWD, None, &ClaudeTurnOptions::default())
            .await
            .expect("the conversation opens");
        assert!(opened.created_at_ms > 0, "a conversation has a beginning");

        running_turn(&client, &mut events, "run it").await;
        runner.say(SESSION, result_frame(Some("end_turn"))).await;
        next_session_event(&mut events, "turn end").await;

        let moved = client
            .open_conversation(SESSION, CWD, None, &ClaudeTurnOptions::default())
            .await
            .expect("the conversation opens");
        assert!(
            moved.updated_at_ms >= opened.updated_at_ms,
            "a turn is something happening"
        );
        assert_eq!(moved.recency_at_ms, Some(moved.updated_at_ms));
        assert_eq!(
            moved.created_at_ms, opened.created_at_ms,
            "when it began does not move"
        );
    }

    #[tokio::test]
    async fn a_surviving_unobserved_child_is_not_treated_as_an_idle_handoff_source() {
        let (client, runner) = ClaudeClient::mock();
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;
        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .unwrap();

        let cold = ClaudeClient::with_runner_and_projects(
            client.inner.runner.clone(),
            transcript::projects_root(None),
            config_dir::ConfigDirSetting::unsaved(),
        );
        assert!(
            cold.driver(CWD, None)
                .handoff_source(SESSION)
                .await
                .is_err()
        );
        assert!(runner.spawned(SESSION).await.is_some());
    }

    #[tokio::test]
    async fn a_stopped_history_is_found_by_session_id_when_its_task_workspace_changed() {
        let projects = written_conversation();
        let (client, runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        let page = client
            .read_recorded_history(SESSION, "/worktrees/new-owner", None, None)
            .await
            .unwrap();
        assert!(!page.page.turns.is_empty());
        assert!(
            client
                .recorded_conversation_exists("/worktrees/new-owner", None, SESSION)
                .await
                .unwrap()
        );
        assert!(runner.spawned(SESSION).await.is_none());

        let path = transcript::locate(projects.path(), CWD, SESSION).unwrap();
        client
            .erase(SESSION, "/worktrees/new-owner", None)
            .await
            .unwrap();
        assert!(!path.exists());
        assert!(
            !client
                .recorded_conversation_exists("/worktrees/new-owner", None, SESSION)
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn recorded_history_reads_a_cold_transcript_and_reports_missing_files_without_starting_a_process()
     {
        let projects = written_conversation();
        let (client, runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        let before =
            std::fs::read(transcript::locate(projects.path(), CWD, SESSION).unwrap()).unwrap();

        let page = client
            .read_recorded_history(SESSION, CWD, None, None)
            .await
            .unwrap();
        assert_eq!(page.page.turns.len(), 1);
        assert!(!page.page.turns[0].items.is_empty());
        assert!(runner.spawned(SESSION).await.is_none());

        assert!(
            client
                .read_recorded_history("missing", CWD, None, None)
                .await
                .is_err()
        );
        assert_eq!(
            before,
            std::fs::read(transcript::locate(projects.path(), CWD, SESSION).unwrap()).unwrap()
        );
    }

    #[tokio::test]
    async fn a_conversation_is_read_where_its_session_still_is() {
        // Caffold records a Task as isolated the moment its worktree stands,
        // and callers ask with that directory from then on. The agent will not
        // move mid-turn, so until it does the transcript is still where the
        // session is — and reading the worktree would answer that a Task with
        // a conversation has none.
        const WORKTREE: &str = "/somewhere/worktrees/task-1";
        let projects = written_conversation();
        let (client, runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;
        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");

        let page = client
            .read_turns(SESSION, WORKTREE, None, None, 8)
            .await
            .expect("the conversation is read");

        assert!(
            !page.turns.is_empty(),
            "the session has not moved to {WORKTREE} yet, so neither has what it wrote"
        );
    }

    #[tokio::test]
    async fn a_conversation_is_read_where_its_session_moved_to() {
        // The other side of the same answer: a caller holding the directory
        // the Task has left asks with it for as long as it holds it. The agent
        // took the transcript along when it moved, and the session is what
        // knows that it did.
        const WORKTREE: &str = "/somewhere/worktrees/task-1";
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;
        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");
        client.write_test_transcript(
            WORKTREE,
            SESSION,
            include_str!("claude/transcript/a-session-claude-wrote.jsonl"),
        );
        client
            .move_working_directory(SESSION, WORKTREE)
            .await
            .expect("the session moves");

        let page = client
            .read_turns(SESSION, CWD, None, None, 8)
            .await
            .expect("the conversation is read");

        assert!(
            !page.turns.is_empty(),
            "the session moved to {WORKTREE} and what it wrote moved with it"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_conversation_read_during_a_move_is_read_where_the_move_lands() {
        // The test moves the file while the stand-in holds the move's answer,
        // the order the agent does both in.
        const WORKTREE: &str = "/somewhere/worktrees/task-1";
        let projects = written_conversation();
        let (client, runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        runner
            .greet_next_session_with(vec![init_frame(SESSION)])
            .await;
        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");
        runner.hold_next_move_answer(SESSION).await;

        let moving = tokio::spawn({
            let client = client.clone();
            async move { client.move_working_directory(SESSION, WORKTREE).await }
        });
        wrote(&runner, |frame| frame["request"]["subtype"] == "set_cwd").await;
        let written =
            transcript::locate(projects.path(), CWD, SESSION).expect("where it was written");
        let moved =
            transcript::locate(projects.path(), WORKTREE, SESSION).expect("where it moves to");
        std::fs::create_dir_all(moved.parent().expect("a project directory"))
            .expect("the project directory it moves to");
        std::fs::rename(&written, &moved).expect("the agent moves what it wrote");

        let mut reading = tokio::spawn({
            let client = client.clone();
            async move { client.read_turns(SESSION, CWD, None, None, 8).await }
        });
        tokio::time::timeout(Duration::from_millis(10), &mut reading)
            .await
            .expect_err("the read waits for the move to be answered");

        runner.answer_held_move(SESSION).await;
        assert_eq!(
            moving
                .await
                .expect("the move finishes")
                .expect("the session moves"),
            WorkingDirectoryMove::Moved
        );
        let page = reading
            .await
            .expect("the read finishes")
            .expect("the conversation is read");
        assert!(
            !page.turns.is_empty(),
            "the session moved to {WORKTREE} and what it wrote moved with it"
        );
    }

    #[tokio::test]
    async fn a_missing_transcript_is_empty_but_an_unverifiable_page_is_an_error() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, _runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());

        let missing = client
            .read_turns(SESSION, CWD, None, None, 8)
            .await
            .expect("the agent has not written this transcript yet");
        assert!(missing.turns.is_empty());

        client.write_test_transcript(
            CWD,
            SESSION,
            &serde_json::json!({
                "type": "user",
                "uuid": "prompt-1",
                "promptSource": "sdk",
                "message": {"role": "user", "content": "hello"},
            })
            .to_string(),
        );
        let error = client
            .read_turns(SESSION, CWD, None, Some("a turn id is not a cursor"), 8)
            .await
            .expect_err("the cursor cannot be verified");

        assert!(
            matches!(error, ClaudeError::History(ref message) if message.contains("cursor is invalid"))
        );
    }

    #[tokio::test]
    async fn transcript_io_failure_does_not_become_empty_agent_history() {
        let projects = tempfile::tempdir().expect("a projects directory");
        let (client, _runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        client.write_test_transcript(
            CWD,
            SESSION,
            &serde_json::json!({
                "type": "user",
                "uuid": "prompt-1",
                "promptSource": "sdk",
                "message": {"role": "user", "content": "hello"},
            })
            .to_string(),
        );
        let path = transcript::locate(projects.path(), CWD, SESSION).expect("the transcript path");
        std::fs::remove_file(&path).expect("replace the transcript fixture");
        std::fs::create_dir(&path).expect("an unreadable transcript stand-in");

        let error = client
            .read_turns(SESSION, CWD, None, None, 8)
            .await
            .expect_err("the canonical source is unavailable");

        assert!(matches!(error, ClaudeError::History(_)));
    }

    #[tokio::test]
    async fn an_unknown_transcript_root_is_not_an_empty_transcript() {
        let (runner, _handle) = RunnerClient::mock();
        let client = ClaudeClient::with_runner_and_projects(
            runner,
            None,
            config_dir::ConfigDirSetting::unsaved(),
        );

        let error = client
            .read_turns(SESSION, CWD, None, None, 8)
            .await
            .expect_err("there is no canonical location to read");

        assert!(
            matches!(error, ClaudeError::History(ref message) if message.contains("cannot work out where"))
        );
    }

    #[tokio::test]
    async fn a_conversation_under_another_config_dir_is_read_and_erased_there() {
        let default = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let work_dir = work.path().to_str().unwrap();
        transcript::plant(
            &work.path().join("projects"),
            CWD,
            SESSION,
            include_str!("claude/transcript/a-session-claude-wrote.jsonl"),
        );
        let (client, _runner) = ClaudeClient::mock_writing_to(default.path().to_path_buf());

        assert!(client.was_written_down(CWD, Some(work_dir), SESSION).await);
        assert!(!client.was_written_down(CWD, None, SESSION).await);
        assert!(
            client
                .recorded_conversation_exists(CWD, Some(work_dir), SESSION)
                .await
                .unwrap()
        );
        let page = client
            .read_turns(SESSION, CWD, Some(work_dir), None, 8)
            .await
            .unwrap();
        assert!(!page.turns.is_empty());
        let recorded = client
            .read_recorded_history(SESSION, CWD, Some(work_dir), None)
            .await
            .unwrap();
        assert!(!recorded.page.turns.is_empty());

        client.erase(SESSION, CWD, Some(work_dir)).await.unwrap();

        assert!(!client.was_written_down(CWD, Some(work_dir), SESSION).await);
    }

    #[tokio::test]
    async fn another_config_dir_forgets_the_model_list_and_the_same_one_keeps_it() {
        let (client, _runner) = ClaudeClient::mock();
        *client.inner.models.lock().await = Some(Vec::new());

        client.keep_config_dir(None).await.unwrap();
        assert!(client.inner.models.lock().await.is_some());

        client
            .keep_config_dir(Some("/Volumes/work/.claude".to_string()))
            .await
            .unwrap();
        assert!(client.inner.models.lock().await.is_none());
        assert_eq!(
            client.config_dir().unwrap().as_deref(),
            Some("/Volumes/work/.claude")
        );

        *client.inner.models.lock().await = Some(Vec::new());
        client
            .keep_config_dir(Some("/Volumes/work/.claude".to_string()))
            .await
            .unwrap();
        assert!(client.inner.models.lock().await.is_some());
    }
}
