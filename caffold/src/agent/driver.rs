//! The agents Caffold can drive, and the questions it asks one.
//!
//! The set is closed on purpose. Caffold supports the agents it was built
//! against and loads nothing at run time, so an agent is a variant rather than
//! something reached behind a pointer. That choice is what turns a capability
//! one agent has and another lacks into a missing match arm — an error at every
//! place that has to decide — instead of a default quietly standing in.
//!
//! What is here is what a Task needs of an agent: begin a conversation, open
//! one and watch it, page back through its turns, stop watching, begin a turn,
//! add to a running one, stop it, and say how the agent can be allowed to work.
//! The commands an agent runs from a prompt that starts with `/` are here too:
//! Claude and Grok both list theirs, and Caffold offers them as written.
//! Whether an agent is installed is here too, because every driver already
//! checks its own executable before a Task runs it. Answering an approval, the
//! rest of readiness, and settings are still each agent's own, because Caffold
//! has not yet watched two agents do them and would be guessing at the shared
//! shape.
//!
//! This module holds the vocabulary and the choosing. What a choice means to an
//! agent belongs to that agent — `codex::contract` for Codex, `claude` for
//! Claude, `grok` for Grok — so that another agent adds a match arm here rather
//! than another pile of internals.
//!
//! The failures speak this vocabulary too. Each driver keeps its own rich
//! error — Codex's app-server protocol, Claude's runner — and answers the
//! application in [`AgentError`], which says only what the application has
//! ever asked of a failure.

use std::collections::BTreeMap;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::antigravity::AntigravityClient;
use super::claude::{
    ClaudeClient, ClaudeTurnOptions, WorkingDirectoryMove, claude_runs_fast, claude_speed,
    claude_turn_options,
};
use super::codex::{
    CodexThreadClient, CodexTurnOptions, codex_mode_id, codex_models, codex_permission_mode_name,
    codex_permission_modes, codex_turn_options, service_tier_for_speed, speed_from_service_tier,
};
use super::grok::{GrokClient, GrokTurnOptions, grok_turn_options};
use super::{
    ActivityStatus, AgentCommand, Conversation, ConversationItem, ItemKind, MessageContent,
    ThreadStatus, TurnPage, TurnState,
};

/// How many turns come back with a conversation that has just been opened.
///
/// Only Claude needs this said: Codex has its own idea of a first page and
/// answers with one, while a transcript is a file and will hand back as much of
/// itself as it is asked for.
const INITIAL_TURNS_PAGE: usize = 8;

/// What asking an agent can fail as, in words every agent shares.
///
/// The application asks three questions of a failure — is the conversation
/// gone, is the turn gone, can the agent not be reached — and HTTP answers
/// two more kinds in their own way: an agent held by its own readiness, and
/// waiting that ran out. Everything else is carried as what happened, said in
/// the words of whichever agent said it. A driver's own vocabulary is richer
/// than this on purpose, and stays behind its boundary.
#[derive(Debug, thiserror::Error, Clone)]
pub(crate) enum AgentError {
    /// The conversation is not there to be asked about.
    #[error("{0}")]
    ConversationGone(String),
    /// The turn asked about is no longer running.
    #[error("{0}")]
    TurnGone(String),
    /// A turn was asked for while the agent is already running one.
    #[error("{0}")]
    TurnRunning(String),
    /// The agent cannot be reached at all.
    #[error("{0}")]
    Unreachable(String),
    /// The agent is held by its own readiness, and this is why.
    #[error("{0}")]
    Held(String),
    /// Waiting on the agent ran out.
    #[error("{0}")]
    TimedOut(String),
    /// What happened, in the agent's own words.
    #[error("{0}")]
    Failed(String),
}

/// One agent, reached the way that agent is reached.
#[derive(Clone)]
pub(crate) enum Driver {
    Codex(CodexThreadClient),
    Claude(ClaudeConversation),
    /// Grok carries where a Task works in its own binding, so the client is
    /// the whole of the driver.
    Grok(GrokClient),
    Antigravity(AntigravityClient),
    Copilot(super::copilot::CopilotClient),
}

/// Claude, and where the Task being asked about works.
///
/// Codex holds a thread's working directory and answers for it. Claude does
/// not: a session is a process, resuming one starts a new process, and the new
/// process works wherever it was started. So a driver for a Claude Task carries
/// where that Task works, which is why the store keeps it — and the config
/// directory its conversation is kept in, `None` for Claude's default.
#[derive(Clone)]
pub(crate) struct ClaudeConversation {
    pub(crate) client: ClaudeClient,
    pub(crate) cwd: String,
    pub(crate) config_dir: Option<String>,
}

/// A conversation as it stands, and the most recent of its turns.
///
/// An agent answers both in one exchange, because a conversation without its
/// last turns is not yet something a person can read.
pub(crate) struct OpenedConversation {
    pub(crate) conversation: Conversation,
    /// Absent when the turns were not asked for.
    pub(crate) turns_page: Option<TurnPage>,
    /// Where the agent is working, as the agent reports it.
    pub(crate) cwd: String,
    /// What the agent says its settings for this conversation are, in its own
    /// words. Caffold has not decided what a setting means across agents, so
    /// this crosses unread and the agent's own reader takes it from here.
    pub(crate) settings: BTreeMap<String, Value>,
}

/// One model an agent offers, in Caffold's words.
///
/// Every agent describes a model the same way once its own parts are set
/// aside: something to send back, something to show, whether it is the one
/// chosen by default, the depths it works at, and the faster speeds it offers.
/// Everything else — modalities, adaptive thinking — is the agent's own and
/// stays there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelOption {
    /// What to send back when this one is chosen. The agent's own name for it.
    pub(crate) model: String,
    pub(crate) display_name: String,
    pub(crate) description: Option<String>,
    /// True for the one the agent would choose if nobody did.
    pub(crate) is_default: bool,
    pub(crate) default_effort: Option<String>,
    /// The depths this model works at, in the agent's own words. Empty when it
    /// offers no choice.
    pub(crate) efforts: Vec<String>,
    /// The speeds this model offers beyond [`NORMAL_SPEED`], in the agent's own
    /// words and order. Empty when it offers none.
    pub(crate) speeds: Vec<SpeedOption>,
    /// Whether this model can decide permissions for itself.
    ///
    /// A capability of the model rather than of the agent: Claude offers a mode
    /// where the model classifies each request, and only some models can. It is
    /// carried here because the ways a person can let an agent work then depend
    /// on which model they chose.
    pub(crate) supports_auto_mode: bool,
}

/// A speed a model offers beyond [`NORMAL_SPEED`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SpeedOption {
    /// What to send back when this one is chosen. The agent's own name for it.
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) description: Option<String>,
}

/// The speed a turn runs at when nothing faster was chosen.
///
/// Every other speed is an agent's own name, carried back unread; this one is
/// Caffold's, and each driver decides what its agent's ordinary speed is.
pub(crate) const NORMAL_SPEED: &str = "default";

/// The ways a person can let an agent work, as that agent offers them.
///
/// No agent hands this over ready to show. Codex has permission profiles
/// and a separate reviewer setting, and the choices worth offering are
/// combinations of the two; Claude names its modes outright but calls one of
/// them `bypassPermissions`; Grok takes exclusive session/new flags and
/// cannot change them after the conversation starts. The assembling and the
/// naming are the driver's, because knowing what a mode does to an agent is
/// knowing that agent.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PermissionModes {
    /// What this installation works under when nobody chooses.
    pub(crate) default_mode: String,
    pub(crate) options: Vec<PermissionModeOption>,
    /// True when this agent takes a permission mode only as a
    /// conversation-create choice.
    pub(crate) fixed_when_conversation_starts: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PermissionModeOption {
    /// The agent's own name for it. Caffold carries this back verbatim when a
    /// turn starts rather than translating it, so a mode an agent adds needs
    /// nothing from Caffold to become choosable. The one exception is
    /// [`REVIEWED_PERMISSION_MODE`], which is Caffold's own name for a mode no
    /// agent offers.
    pub(crate) mode: String,
    pub(crate) label: String,
    pub(crate) description: String,
    /// False when this installation cannot offer it — a profile the workspace
    /// forbids, say. The choice is still shown, so that it reads as withheld
    /// rather than missing.
    pub(crate) allowed: bool,
    /// Why it is withheld, when it is. Written by the driver, because the
    /// reason belongs to the agent: a profile a workspace forbids and a model
    /// that cannot manage its own permissions are not the same sentence.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) unavailable_reason: Option<String>,
    /// True when choosing it gives up a protection.
    pub(crate) dangerous: bool,
}

/// The one permission mode Caffold names itself.
///
/// Every other mode in a list is an agent's own, and Caffold hands it back
/// unread. This one says something Caffold does rather than something an agent
/// does: the agent runs under whichever of its modes asks the most, and Caffold
/// answers the requests nothing warrants asking about before they are shown.
/// Each driver maps it to its own most-confirming mode, because which mode that
/// is remains the agent's knowledge.
pub(crate) const REVIEWED_PERMISSION_MODE: &str = "caffold:decides";

const REVIEWED_PERMISSION_LABEL: &str = "Caffold decides";

const REVIEWED_PERMISSION_UNAVAILABLE: &str = "Add a key in Settings \u{2192} Approval Model.";

/// The reviewed mode, offered the same way in every agent's list.
///
/// Its wording is written once because it means the same thing everywhere,
/// unlike the modes beside it: what "Automatic" gives up is Claude's to say and
/// what "Approve for me" reviews is Codex's, while this one is Caffold's in
/// every list. Its name says who decides, as "Grok decides" does for Grok's own
/// mode, and its description names the approval model `reviewer` that answers
/// for Caffold. It is offered even with nothing configured, because a mode
/// that disappeared would be a feature nobody could find.
pub(crate) fn reviewed_permission_option(reviewer: &str, available: bool) -> PermissionModeOption {
    PermissionModeOption {
        mode: REVIEWED_PERMISSION_MODE.to_string(),
        label: REVIEWED_PERMISSION_LABEL.to_string(),
        description: format!("Asks about everything. {reviewer} allows the routine ones."),
        allowed: available,
        unavailable_reason: (!available).then(|| REVIEWED_PERMISSION_UNAVAILABLE.to_string()),
        dangerous: false,
    }
}

/// Whether an agent's executable is on this machine and can run, with the
/// version it answered.
///
/// Each driver answers from the executable it would start for a Task, found
/// and checked the way that start finds and checks it, and asks it nothing
/// that signs in, opens a session, or wakes a daemon. That is what makes it
/// cheap enough to ask every time a menu opens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub(crate) enum AgentInstallation {
    /// Found, answered `--version`, and fit to run a Task.
    Ready {
        version: String,
    },
    NotInstalled,
    /// Found but not fit to run a Task: it would not answer, it is older than
    /// Caffold supports, or it is an installation Caffold does not run.
    Unavailable {
        #[serde(skip_serializing_if = "Option::is_none")]
        version: Option<String>,
    },
}

/// What a person chose for a turn.
///
/// Every field is Caffold's word for something, and what each one means to an
/// agent is the agent's to work out — which model answers to that name, what
/// that speed is, what that permission mode does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnOptions {
    pub(crate) model: Option<String>,
    pub(crate) effort: Option<String>,
    /// [`NORMAL_SPEED`], or a faster speed under the agent's own name for it.
    pub(crate) speed: String,
    /// A mode the agent itself offered, carried back under the agent's own name
    /// for it. Caffold reads only one value here, its own
    /// [`REVIEWED_PERMISSION_MODE`]; every other name means nothing to it.
    pub(crate) permission_mode: Option<String>,
}

impl Default for TurnOptions {
    fn default() -> Self {
        Self {
            model: None,
            effort: None,
            speed: NORMAL_SPEED.to_string(),
            permission_mode: None,
        }
    }
}

/// A value a person typed, or nothing when they typed nothing.
///
/// `None` from an absent or blank choice means "whatever the agent prefers".
/// A value too long or carrying control characters never came from the choices
/// the agent offered, and is refused before it reaches one.
pub(super) fn bounded(value: Option<&str>, limit: usize) -> Option<Option<String>> {
    let Some(value) = value.map(str::trim) else {
        return Some(None);
    };
    if value.is_empty() {
        return Some(None);
    }
    if value.len() > limit || value.chars().any(char::is_control) {
        return None;
    }
    Some(Some(value.to_string()))
}

/// Options an agent has agreed to.
///
/// Agreeing is a question asked of the agent — which model answers to that
/// name, what depths it works at — so it happens once, before anything is
/// created, and the answer is carried to whatever needs it. Starting a
/// conversation and then discovering the model was never real would leave the
/// conversation behind.
pub(crate) struct AcceptedTurnOptions {
    /// What the agent settled on, which is what the interface should report.
    pub(crate) applied: TurnOptions,
    agreed: AgreedTurnOptions,
}

/// The same agreement, in the agent's own terms.
enum AgreedTurnOptions {
    Codex(CodexTurnOptions),
    Claude(ClaudeTurnOptions),
    Grok(GrokTurnOptions),
    Antigravity(TurnOptions),
    Copilot(TurnOptions),
}

impl AcceptedTurnOptions {
    fn codex(&self) -> Result<&CodexTurnOptions, AgentError> {
        match &self.agreed {
            AgreedTurnOptions::Codex(codex) => Ok(codex),
            AgreedTurnOptions::Claude(_)
            | AgreedTurnOptions::Grok(_)
            | AgreedTurnOptions::Copilot(_)
            | AgreedTurnOptions::Antigravity(_) => Err(mismatched_agent()),
        }
    }

    fn claude(&self) -> Result<&ClaudeTurnOptions, AgentError> {
        match &self.agreed {
            AgreedTurnOptions::Claude(claude) => Ok(claude),
            AgreedTurnOptions::Codex(_)
            | AgreedTurnOptions::Grok(_)
            | AgreedTurnOptions::Copilot(_)
            | AgreedTurnOptions::Antigravity(_) => Err(mismatched_agent()),
        }
    }

    fn grok(&self) -> Result<&GrokTurnOptions, AgentError> {
        match &self.agreed {
            AgreedTurnOptions::Grok(grok) => Ok(grok),
            AgreedTurnOptions::Codex(_)
            | AgreedTurnOptions::Claude(_)
            | AgreedTurnOptions::Copilot(_)
            | AgreedTurnOptions::Antigravity(_) => Err(mismatched_agent()),
        }
    }
    fn copilot(&self) -> Result<&TurnOptions, AgentError> {
        match &self.agreed {
            AgreedTurnOptions::Copilot(options) => Ok(options),
            _ => Err(mismatched_agent()),
        }
    }
    fn antigravity(&self) -> Result<&TurnOptions, AgentError> {
        match &self.agreed {
            AgreedTurnOptions::Antigravity(options) => Ok(options),
            AgreedTurnOptions::Copilot(_) => Err(mismatched_agent()),
            AgreedTurnOptions::Codex(_)
            | AgreedTurnOptions::Claude(_)
            | AgreedTurnOptions::Grok(_) => Err(mismatched_agent()),
        }
    }
}

/// Options one agent agreed to, carried to another.
///
/// Nothing in the application can produce this: options are agreed and used
/// within one request, against one Task, whose agent does not change. It is a
/// programming error rather than something a person can cause, so it is
/// reported rather than guessed past.
fn mismatched_agent() -> AgentError {
    AgentError::Failed(
        "Caffold offered one agent's turn options to another. This is a defect.".to_string(),
    )
}

/// The user item Codex will report for one submitted prompt.
///
/// Codex accepts the item identity with the request and returns that identity
/// on every projection of the user message. Constructing the shared item here
/// keeps the application from inventing another placeholder identity or
/// matching later by presentation text.
pub(super) fn submitted_user_message(
    id: &str,
    text: &str,
    image_paths: &[String],
) -> ConversationItem {
    let content = (!text.is_empty())
        .then(|| MessageContent::Text {
            text: text.to_string(),
        })
        .into_iter()
        .chain(
            image_paths
                .iter()
                .cloned()
                .map(|path| MessageContent::LocalImage { path }),
        )
        .collect();
    ConversationItem {
        id: id.to_string(),
        observed_at_ms: None,
        status: ActivityStatus::Completed,
        kind: ItemKind::UserMessage {
            text: text.to_string(),
            content,
        },
    }
}

/// A conversation the agent has just begun, and what it begins under.
///
/// An agent settles the settings at the same moment it makes the conversation,
/// and what it settled on is not always what was asked for, so it says.
pub(crate) struct StartedConversation {
    pub(crate) conversation: Conversation,
    pub(crate) settings: TurnOptions,
}

/// Only the session owner can replace a subscription while keeping its leases.
pub(crate) enum ToolRefresh {
    KeepSubscription,
    RefreshStatus,
    Resubscribe,
}

/// A turn the agent has begun.
pub(crate) struct StartedTurn {
    pub(crate) turn: TurnState,
    /// The prompt under the stable identity used by this display conversation.
    /// A driver may replace that conversation with native history on reconstruction.
    pub(crate) user_message: ConversationItem,
    /// What the agent settled on, which is not always what was asked for: a
    /// model without a faster tier answers a request for speed with its normal
    /// one, and the person should be told what they got.
    pub(crate) applied: TurnOptions,
}

/// Why an agent would not start a turn as asked.
#[derive(Debug)]
pub(crate) enum TurnRejected {
    /// No such model, by that name, for this agent.
    Model,
    /// The chosen model does not work at that depth.
    Effort,
    /// The agent could not be reached to find out.
    Unavailable(AgentError),
}

/// A message added to a running turn that stopping the turn cancelled before
/// the agent took it in, as its words were sent.
///
/// The words already name every file the message carried, so they are what
/// comes back; a picture it also showed the agent is not shown again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CancelledPrompt {
    pub(crate) prompt: String,
}

/// A picture a prompt shows the agent, as the file it was uploaded to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PromptImage {
    /// Absolute, so an agent that reads the file itself finds it from any
    /// directory.
    pub(crate) path: String,
    pub(crate) media_type: &'static str,
}

impl PromptImage {
    /// The picture carried inside the prompt, for an agent that has no way to
    /// be pointed at a file.
    async fn data_url(&self) -> Result<String, AgentError> {
        let bytes = tokio::fs::read(&self.path).await.map_err(|error| {
            AgentError::Failed(format!("could not read image {}: {error}", self.path))
        })?;
        Ok(format!(
            "data:{};base64,{}",
            self.media_type,
            STANDARD.encode(bytes)
        ))
    }
}

async fn image_data_urls(images: &[PromptImage]) -> Result<Vec<String>, AgentError> {
    let mut urls = Vec::with_capacity(images.len());
    for image in images {
        urls.push(image.data_url().await?);
    }
    Ok(urls)
}

fn image_paths(images: &[PromptImage]) -> Vec<String> {
    images.iter().map(|image| image.path.clone()).collect()
}

impl Driver {
    /// The config directory a Claude Task's conversation is kept in. No other
    /// agent is started under one.
    pub(crate) fn claude_config_dir(&self) -> Option<&str> {
        match self {
            Self::Claude(claude) => claude.config_dir.as_deref(),
            Self::Codex(_) | Self::Grok(_) | Self::Antigravity(_) | Self::Copilot(_) => None,
        }
    }

    pub(crate) async fn accept_turn_options(
        &self,
        options: &TurnOptions,
    ) -> Result<AcceptedTurnOptions, TurnRejected> {
        match self {
            Self::Copilot(client) => {
                let accepted = client.accept_options(options).await?;
                Ok(AcceptedTurnOptions {
                    applied: accepted.clone(),
                    agreed: AgreedTurnOptions::Copilot(accepted),
                })
            }
            Self::Antigravity(client) => {
                let accepted = client.accept_options(options).await?;
                Ok(AcceptedTurnOptions {
                    applied: accepted.clone(),
                    agreed: AgreedTurnOptions::Antigravity(accepted),
                })
            }
            Self::Codex(client) => {
                let codex = codex_turn_options(client, options).await?;
                Ok(AcceptedTurnOptions {
                    applied: TurnOptions {
                        model: codex.model.clone(),
                        effort: codex.effort.clone(),
                        speed: speed_from_service_tier(codex.service_tier.as_deref()),
                        permission_mode: options.permission_mode.clone(),
                    },
                    agreed: AgreedTurnOptions::Codex(codex),
                })
            }
            Self::Claude(claude) => {
                let accepted = claude_turn_options(&claude.client, options).await?;
                Ok(AcceptedTurnOptions {
                    applied: TurnOptions {
                        model: accepted.model.clone(),
                        effort: accepted.effort.clone(),
                        speed: claude_speed(accepted.fast_mode),
                        // What was applied is the mode that was chosen. A
                        // driver running [`REVIEWED_PERMISSION_MODE`] under one
                        // of its own is doing that privately, and a composer
                        // told the agent's name for it would show a mode nobody
                        // picked.
                        permission_mode: options.permission_mode.clone(),
                    },
                    agreed: AgreedTurnOptions::Claude(accepted),
                })
            }
            Self::Grok(client) => {
                let accepted = grok_turn_options(client, options).await?;
                Ok(AcceptedTurnOptions {
                    applied: TurnOptions {
                        model: accepted.model.clone(),
                        effort: accepted.effort.clone(),
                        // Grok has no faster tier; a request for speed is
                        // answered with the ordinary one, and the person is
                        // told what they got.
                        speed: NORMAL_SPEED.to_string(),
                        permission_mode: options.permission_mode.clone(),
                    },
                    agreed: AgreedTurnOptions::Grok(accepted),
                })
            }
        }
    }

    /// The commands the agent last said this conversation offers, for the
    /// Composer's menu. Later changes arrive as
    /// [`SessionEventKind::CommandsReported`](super::SessionEventKind::CommandsReported).
    pub(crate) async fn commands_of(&self, conversation_id: &str) -> Vec<AgentCommand> {
        match self {
            // Their harnesses list no commands to a client.
            Self::Codex(_) | Self::Copilot(_) | Self::Antigravity(_) => Vec::new(),
            Self::Claude(claude) => claude.client.commands_of(conversation_id).await,
            Self::Grok(client) => client.commands_of(conversation_id).await,
        }
    }

    /// Read back what the agent said its settings are.
    ///
    /// The settings crossed the boundary unread, in the agent's own keys, so
    /// the agent is what reads them: Codex resolves a permission mode from five
    /// configuration values and names a service tier, Claude names its mode
    /// outright and says whether fast mode is on. Only the four values the
    /// composer shows come back.
    pub(crate) fn read_settings(&self, settings: &BTreeMap<String, Value>) -> TurnOptions {
        match self {
            Self::Antigravity(_) | Self::Copilot(_) => TurnOptions {
                model: settings
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                effort: settings
                    .get("reasoningEffort")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                speed: NORMAL_SPEED.to_string(),
                permission_mode: settings
                    .get("permissionMode")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            },
            Self::Codex(_) => TurnOptions {
                model: settings
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                effort: settings
                    .get("reasoningEffort")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                speed: speed_from_service_tier(settings.get("serviceTier").and_then(Value::as_str)),
                permission_mode: codex_permission_mode_name(settings),
            },
            Self::Claude(_) => TurnOptions {
                model: settings
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                effort: settings
                    .get("reasoningEffort")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                speed: claude_speed(
                    settings
                        .get("fastMode")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                ),
                permission_mode: settings
                    .get("permissionMode")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            },
            Self::Grok(_) => TurnOptions {
                model: settings
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                effort: settings
                    .get("reasoningEffort")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                speed: NORMAL_SPEED.to_string(),
                permission_mode: settings
                    .get("permissionMode")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            },
        }
    }

    /// The models this agent offers, in the order to show them.
    pub(crate) async fn models(&self) -> Result<Vec<ModelOption>, AgentError> {
        match self {
            Self::Copilot(client) => client.models().await,
            Self::Antigravity(client) => Ok(client.models().await?),
            Self::Codex(client) => Ok(codex_models(client).await?),
            Self::Claude(claude) => Ok(claude.client.models().await?),
            Self::Grok(client) => Ok(client.models().await?),
        }
    }

    /// Begin a conversation for work in `cwd`.
    pub(crate) async fn start_conversation(
        &self,
        cwd: &str,
        options: &AcceptedTurnOptions,
    ) -> Result<StartedConversation, AgentError> {
        match self {
            Self::Copilot(client) => client.start_conversation(cwd, options.copilot()?).await,
            Self::Antigravity(client) => Ok(client
                .start_conversation(cwd, options.antigravity()?)
                .await?),
            Self::Codex(client) => {
                let codex = options.codex()?;
                let started = client
                    .start_thread(
                        cwd,
                        codex.permission_mode,
                        codex
                            .service_tier
                            .as_deref()
                            .unwrap_or_else(|| service_tier_for_speed(NORMAL_SPEED)),
                    )
                    .await?;
                Ok(StartedConversation {
                    settings: TurnOptions {
                        model: started.model.clone(),
                        effort: started.reasoning_effort.clone(),
                        speed: started.speed,
                        permission_mode: started.permission_mode.map(codex_mode_id),
                    },
                    conversation: Conversation::from(&started.thread),
                })
            }
            Self::Claude(claude) => {
                let agreed = options.claude()?;
                let conversation = claude
                    .client
                    .start_conversation(cwd, claude.config_dir.as_deref(), agreed)
                    .await?;
                Ok(StartedConversation {
                    conversation,
                    settings: options.applied.clone(),
                })
            }
            Self::Grok(client) => {
                let conversation = client.start_conversation(cwd, options.grok()?).await?;
                Ok(StartedConversation {
                    conversation,
                    settings: options.applied.clone(),
                })
            }
        }
    }

    /// Bring a live agent that may still hold the tools of an earlier Caffold to
    /// the tools served now. Between turns only.
    ///
    /// Each driver decides from what it recorded when it attached. Only a
    /// stale Codex subscription requires a fresh check that it is safe to close.
    pub(crate) async fn refresh_stale_caffold_tools(
        &self,
        conversation_id: &str,
    ) -> Result<ToolRefresh, AgentError> {
        match self {
            Self::Codex(client) => return Ok(client.tool_refresh(conversation_id).await?),
            Self::Claude(claude) => {
                claude
                    .client
                    .refresh_stale_caffold_tools(conversation_id)
                    .await?;
            }
            Self::Copilot(client) => client.refresh_stale_caffold_tools(conversation_id).await?,
            Self::Antigravity(client) => {
                client.refresh_stale_caffold_tools(conversation_id).await?;
            }
            // Grok lists the tools on the new bridge's session/load.
            Self::Grok(_) => {}
        }
        Ok(ToolRefresh::KeepSubscription)
    }

    /// Begin a turn on options the agent has already agreed to.
    ///
    /// Codex opens an image file itself; Claude, Grok, and Antigravity receive the
    /// picture inside the prompt.
    pub(crate) async fn start_turn(
        &self,
        conversation_id: &str,
        cwd: &str,
        prompt: &str,
        images: &[PromptImage],
        options: &AcceptedTurnOptions,
    ) -> Result<StartedTurn, AgentError> {
        match self {
            Self::Copilot(client) => {
                client
                    .start_turn(conversation_id, cwd, prompt, images, options.copilot()?)
                    .await
            }
            Self::Antigravity(client) => Ok(client
                .start_turn(conversation_id, cwd, prompt, images, options.antigravity()?)
                .await?),
            Self::Codex(client) => {
                let paths = image_paths(images);
                let started = client
                    .start_turn(
                        conversation_id,
                        cwd,
                        prompt,
                        &paths,
                        options.codex()?.clone(),
                    )
                    .await?;
                Ok(StartedTurn {
                    turn: TurnState::from(&started.turn),
                    user_message: submitted_user_message(&started.user_message_id, prompt, &paths),
                    applied: options.applied.clone(),
                })
            }
            Self::Claude(claude) => {
                claude
                    .client
                    .ensure_prompt_directory(conversation_id, cwd)
                    .await?;
                let urls = image_data_urls(images).await?;
                let turn = claude
                    .client
                    .start_turn(conversation_id, prompt, &urls, options.claude()?)
                    .await?;
                let user_message = turn
                    .items
                    .first()
                    .filter(|item| matches!(item.kind, ItemKind::UserMessage { .. }))
                    .cloned()
                    .ok_or_else(|| {
                        AgentError::Failed(format!(
                            "Claude began turn {} without identifying its user message",
                            turn.id
                        ))
                    })?;
                Ok(StartedTurn {
                    turn: TurnState::from(&turn),
                    user_message,
                    applied: options.applied.clone(),
                })
            }
            Self::Grok(client) => {
                let urls = image_data_urls(images).await?;
                let turn = client
                    .start_turn(conversation_id, cwd, prompt, &urls, options.grok()?)
                    .await?;
                let user_message = turn
                    .items
                    .first()
                    .filter(|item| matches!(item.kind, ItemKind::UserMessage { .. }))
                    .cloned()
                    .ok_or_else(|| {
                        AgentError::Failed(format!(
                            "Grok began turn {} without identifying its user message",
                            turn.id
                        ))
                    })?;
                Ok(StartedTurn {
                    turn: TurnState::from(&turn),
                    user_message,
                    applied: options.applied.clone(),
                })
            }
        }
    }

    /// Add to a turn already running, without starting another.
    pub(crate) async fn steer_turn(
        &self,
        conversation_id: &str,
        turn_id: &str,
        prompt: &str,
        images: &[PromptImage],
    ) -> Result<ConversationItem, AgentError> {
        match self {
            Self::Copilot(client) => {
                client
                    .steer_turn(conversation_id, turn_id, prompt, images)
                    .await
            }
            Self::Antigravity(client) => Ok(client
                .steer_turn(conversation_id, turn_id, prompt, images)
                .await?),
            Self::Codex(client) => {
                let paths = image_paths(images);
                let steered = client
                    .steer_turn(conversation_id, turn_id, prompt, &paths)
                    .await?;
                if steered.turn_id != turn_id {
                    return Err(AgentError::Failed(format!(
                        "Codex steered turn {} when Caffold asked for {turn_id}",
                        steered.turn_id
                    )));
                }
                Ok(submitted_user_message(
                    &steered.user_message_id,
                    prompt,
                    &paths,
                ))
            }
            Self::Claude(claude) => {
                let urls = image_data_urls(images).await?;
                Ok(claude
                    .client
                    .steer_turn(conversation_id, turn_id, prompt, &urls)
                    .await?)
            }
            Self::Grok(client) => {
                let urls = image_data_urls(images).await?;
                Ok(client
                    .steer_turn(conversation_id, turn_id, prompt, &urls)
                    .await?)
            }
        }
    }

    /// Stop what the agent is working on, the running `turn_id` when there is
    /// one, and answer the messages added to it that the stop cancelled
    /// before the agent took them in.
    pub(crate) async fn interrupt_turn(
        &self,
        conversation_id: &str,
        turn_id: Option<&str>,
    ) -> Result<Vec<CancelledPrompt>, AgentError> {
        match self {
            Self::Copilot(client) => client.interrupt(conversation_id).await,
            Self::Antigravity(client) => {
                client.interrupt(conversation_id).await?;
                Ok(Vec::new())
            }
            // Codex and Grok stop a turn by its identity, so without one there
            // is nothing of theirs to stop. Codex answers a stop with nothing,
            // and Grok is told one without answering at all, so neither says of
            // any message that it was cancelled.
            Self::Codex(client) => {
                let turn_id = turn_id.ok_or_else(|| nothing_to_stop(conversation_id))?;
                client.interrupt_turn(conversation_id, turn_id).await?;
                Ok(Vec::new())
            }
            // Claude stops its session's work with or without a turn open.
            Self::Claude(claude) => Ok(claude.client.interrupt_turn(conversation_id).await?),
            Self::Grok(client) => {
                let turn_id = turn_id.ok_or_else(|| nothing_to_stop(conversation_id))?;
                client.interrupt_turn(conversation_id, turn_id).await?;
                Ok(Vec::new())
            }
        }
    }

    /// The ways a person can let this agent work, here, with this model.
    ///
    /// Codex resolves the modes from the profiles a workspace allows and who
    /// reviews. Claude has one mode — the model deciding for itself — that
    /// only some models can do. Grok names no list; the driver names the
    /// exclusive session/new flags it accepts, and that a later turn cannot
    /// change them.
    pub(crate) async fn permission_modes(
        &self,
        cwd: &str,
        model: Option<&str>,
    ) -> Result<PermissionModes, AgentError> {
        match self {
            Self::Copilot(client) => client.permission_modes(cwd).await,
            Self::Antigravity(client) => Ok(client.permission_modes().await?),
            Self::Codex(client) => {
                let (default_mode, options) = codex_permission_modes(client, cwd).await?;
                Ok(PermissionModes {
                    default_mode,
                    options,
                    fixed_when_conversation_starts: false,
                })
            }
            Self::Claude(claude) => Ok(claude.client.permission_modes(model).await),
            // Grok takes its mode when a session starts and names no list of
            // its own; the driver names the exclusive session/new flags it
            // accepts.
            Self::Grok(client) => Ok(client.permission_modes()),
        }
    }

    /// Observe a direct Task before its missing folder is reconnected. Claude
    /// can resume from an existing parent without losing its old history path.
    pub(crate) async fn prepare_directory_reconnection(
        &self,
        conversation_id: &str,
        destination: &str,
    ) -> Result<Option<Conversation>, AgentError> {
        match self {
            Self::Claude(claude) => Ok(Some(
                claude
                    .client
                    .prepare_directory_reconnection(
                        conversation_id,
                        &claude.cwd,
                        claude.config_dir.as_deref(),
                        destination,
                    )
                    .await?,
            )),
            Self::Codex(_) | Self::Grok(_) | Self::Antigravity(_) | Self::Copilot(_) => {
                self.describe(conversation_id).await
            }
        }
    }

    pub(crate) async fn move_working_directory(
        &self,
        conversation_id: &str,
        destination: &str,
        speed: &str,
    ) -> Result<Conversation, AgentError> {
        match self {
            Self::Copilot(client) => client.move_directory(conversation_id, destination).await,
            Self::Antigravity(client) => {
                Ok(client.move_directory(conversation_id, destination).await?)
            }
            Self::Codex(client) => Ok(client
                .move_working_directory(conversation_id, destination, service_tier_for_speed(speed))
                .await?),
            Self::Claude(claude) => {
                match claude
                    .client
                    .move_working_directory(conversation_id, destination)
                    .await?
                {
                    WorkingDirectoryMove::Moved => {}
                    WorkingDirectoryMove::TurnRunning => {
                        return Err(AgentError::TurnRunning(
                            "Finish the running Task before reconnecting its folder.".to_string(),
                        ));
                    }
                }
                claude
                    .client
                    .watched_conversation(conversation_id)
                    .await
                    .ok_or_else(|| {
                        AgentError::Failed(
                            "Claude's conversation disappeared during reconnection.".to_string(),
                        )
                    })
            }
            Self::Grok(client) => Ok(client
                .reconnect_directory(conversation_id, destination)
                .await?),
        }
    }

    /// Reconnect a retained conversation without leaving it running or native-
    /// unarchived. Caffold's Archived membership remains unchanged throughout.
    pub(crate) async fn reconnect_archived_directory(
        &self,
        conversation_id: &str,
        destination: &str,
        speed: &str,
    ) -> Result<Conversation, AgentError> {
        match self {
            Self::Codex(client) => {
                client.unarchive_thread(conversation_id).await?;
                let moved = self
                    .move_working_directory(conversation_id, destination, speed)
                    .await;
                let archived = client.archive_thread(conversation_id).await;
                match (moved, archived) {
                    (Ok(conversation), Ok(())) => Ok(conversation),
                    (Err(error), archived) => {
                        if let Err(archive_error) = archived {
                            eprintln!(
                                "could not rearchive Codex Task {conversation_id}: {archive_error}"
                            );
                        }
                        Err(error)
                    }
                    (Ok(_), Err(error)) => Err(error.into()),
                }
            }
            Self::Claude(_) => {
                let prepared = self
                    .prepare_directory_reconnection(conversation_id, destination)
                    .await?;
                if prepared.is_some_and(|conversation| {
                    matches!(conversation.status, ThreadStatus::Active { .. })
                }) {
                    return Err(AgentError::TurnRunning(
                        "Finish the running Task before reconnecting its folder.".into(),
                    ));
                }
                let conversation = self
                    .move_working_directory(conversation_id, destination, speed)
                    .await?;
                self.archive_conversation(conversation_id).await?;
                Ok(conversation)
            }
            Self::Grok(_) | Self::Antigravity(_) | Self::Copilot(_) => {
                let conversation = self
                    .move_working_directory(conversation_id, destination, speed)
                    .await?;
                self.archive_conversation(conversation_id).await?;
                Ok(conversation)
            }
        }
    }

    /// Open a conversation, and watch it from here on.
    ///
    /// Opening is what starts the watching; there is no separate step, and
    /// [`Driver::stop_watching`] is what ends it. `with_turns` asks for the most
    /// recent turns in the same answer, which a reader about to show the
    /// conversation wants and a caller about to send a prompt does not.
    ///
    /// How fast the agent should work is Caffold's word for it. What that means
    /// to the agent — a service tier, a model, nothing at all — the agent
    /// decides.
    pub(crate) async fn open_conversation(
        &self,
        conversation_id: &str,
        with_turns: bool,
        speed: &str,
    ) -> Result<OpenedConversation, AgentError> {
        match self {
            Self::Copilot(client) => client.open_conversation(conversation_id, with_turns).await,
            Self::Antigravity(client) => Ok(client
                .open_conversation(conversation_id, with_turns)
                .await?),
            Self::Codex(client) => {
                let response = client
                    .resume_thread_with_page(
                        conversation_id,
                        with_turns,
                        service_tier_for_speed(speed),
                    )
                    .await?;
                Ok(OpenedConversation {
                    conversation: Conversation::from(&response.thread),
                    turns_page: response.initial_turns_page.as_ref().map(TurnPage::from),
                    cwd: response.cwd,
                    settings: response.extra,
                })
            }
            Self::Claude(claude) => {
                let options = ClaudeTurnOptions {
                    fast_mode: claude_runs_fast(speed),
                    ..ClaudeTurnOptions::default()
                };
                let conversation = claude
                    .client
                    .open_conversation(
                        conversation_id,
                        &claude.cwd,
                        claude.config_dir.as_deref(),
                        &options,
                    )
                    .await?;
                let turns_page = match with_turns {
                    true => Some(
                        claude
                            .client
                            .read_turns(
                                conversation_id,
                                &claude.cwd,
                                claude.config_dir.as_deref(),
                                None,
                                INITIAL_TURNS_PAGE,
                            )
                            .await?,
                    ),
                    false => None,
                };
                Ok(OpenedConversation {
                    settings: claude.client.settings_of(conversation_id).await,
                    cwd: conversation.cwd.clone(),
                    conversation,
                    turns_page,
                })
            }
            Self::Grok(client) => {
                let conversation = client.open_conversation(conversation_id).await?;
                let turns_page = match with_turns {
                    true => Some(
                        client
                            .read_turns(conversation_id, None, INITIAL_TURNS_PAGE)
                            .await?,
                    ),
                    false => None,
                };
                Ok(OpenedConversation {
                    settings: client.settings_of(conversation_id).await,
                    cwd: conversation.cwd.clone(),
                    conversation,
                    turns_page,
                })
            }
        }
    }

    /// Read a page of turns, continuing from a cursor the agent gave out.
    pub(crate) async fn read_turns(
        &self,
        conversation_id: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<TurnPage, AgentError> {
        match self {
            Self::Copilot(client) => client.read_turns(conversation_id, cursor, limit).await,
            Self::Antigravity(client) => {
                Ok(client.read_turns(conversation_id, cursor, limit).await?)
            }
            Self::Codex(client) => Ok(TurnPage::from(
                &client
                    .list_thread_turns(conversation_id, cursor, limit)
                    .await?,
            )),
            Self::Claude(claude) => claude
                .client
                .read_turns(
                    conversation_id,
                    &claude.cwd,
                    claude.config_dir.as_deref(),
                    cursor,
                    limit,
                )
                .await
                .map_err(Into::into),
            Self::Grok(client) => client
                .read_turns(conversation_id, cursor, limit)
                .await
                .map_err(Into::into),
        }
    }

    /// Confirm native closure before removing its checkout, including a retry
    /// whose earlier request already closed the conversation.
    pub(crate) async fn ensure_conversation_archived(
        &self,
        conversation_id: &str,
    ) -> Result<(), AgentError> {
        match self {
            Self::Codex(client) => Ok(client.ensure_thread_archived(conversation_id).await?),
            Self::Claude(_) | Self::Grok(_) | Self::Antigravity(_) | Self::Copilot(_) => {
                self.archive_conversation(conversation_id).await
            }
        }
    }

    /// Put a conversation away.
    ///
    /// Codex has an archive of its own and this asks for it. Claude has none —
    /// a local session is a process and a file, and neither has a state between
    /// kept and gone — so Caffold's archive is the only one there is, and what
    /// the agent is asked for is simply to stop: the process ends and the row
    /// Caffold keeps is what remembers the Task.
    pub(crate) async fn archive_conversation(
        &self,
        conversation_id: &str,
    ) -> Result<(), AgentError> {
        match self {
            Self::Copilot(client) => client.close_conversation(conversation_id).await,
            Self::Antigravity(client) => Ok(client.close_conversation(conversation_id).await?),
            Self::Codex(client) => Ok(client.archive_thread(conversation_id).await?),
            Self::Claude(claude) => Ok(claude.client.close_conversation(conversation_id).await?),
            // Grok closes a session and keeps its files, which is the same
            // shape as Claude's: the row Caffold keeps remembers the Task.
            Self::Grok(client) => Ok(client.close_conversation(conversation_id).await?),
        }
    }

    /// Take a conversation back out, and answer with it when the agent knows
    /// what it is.
    ///
    /// Nothing was done to Claude that has to be undone: the session ended, and
    /// a session that ended resumes by name the next time the Task is opened.
    /// That is also what makes this the way to roll an archive back — there is
    /// no state to put right, only a Task that goes on being active.
    pub(crate) async fn restore_conversation(
        &self,
        conversation_id: &str,
    ) -> Result<Option<Conversation>, AgentError> {
        match self {
            Self::Copilot(client) => {
                if client.conversation_exists(conversation_id).await? {
                    Ok(None)
                } else {
                    Err(AgentError::ConversationGone(
                        "Copilot session is missing.".into(),
                    ))
                }
            }
            Self::Antigravity(client) => {
                if client.conversation_exists(conversation_id).await? {
                    Ok(None)
                } else {
                    Err(AgentError::ConversationGone(
                        "Antigravity native conversation is missing".into(),
                    ))
                }
            }
            Self::Codex(client) => Ok(client
                .unarchive_thread(conversation_id)
                .await
                .map(|thread| Some(Conversation::from(&thread)))?),
            // Codex refuses to take back out a thread it no longer has, and a
            // Task restored onto a conversation that is gone is one that can
            // never be opened again. So the same refusal is made here, by
            // looking — which is the only way this agent can be asked.
            Self::Claude(claude) => match claude
                .client
                .recorded_conversation_exists(
                    &claude.cwd,
                    claude.config_dir.as_deref(),
                    conversation_id,
                )
                .await?
            {
                true => Ok(None),
                false => Err(AgentError::ConversationGone(format!(
                    "the agent no longer has conversation {conversation_id}"
                ))),
            },
            Self::Grok(client) => match client.conversation_exists(conversation_id).await {
                true => Ok(None),
                false => Err(AgentError::ConversationGone(format!(
                    "the agent no longer has conversation {conversation_id}"
                ))),
            },
        }
    }

    /// Remove a conversation for good.
    ///
    /// For Claude this is the whole of it: the file the agent wrote and the
    /// directory beside it, with no server holding a copy and nothing to come
    /// back from.
    pub(crate) async fn delete_conversation(
        &self,
        conversation_id: &str,
    ) -> Result<(), AgentError> {
        match self {
            Self::Copilot(client) => client.erase(conversation_id).await,
            Self::Antigravity(client) => Ok(client.erase(conversation_id).await?),
            Self::Codex(client) => Ok(client.delete_thread(conversation_id).await?),
            Self::Claude(claude) => Ok(claude
                .client
                .erase(conversation_id, &claude.cwd, claude.config_dir.as_deref())
                .await?),
            Self::Grok(client) => Ok(client.erase(conversation_id).await?),
        }
    }

    /// Delete native contents while retaining driver-owned references needed
    /// to retry a broken Task's remaining filesystem/store cleanup.
    pub(crate) async fn delete_conversation_contents(
        &self,
        conversation_id: &str,
    ) -> Result<(), AgentError> {
        match self {
            Self::Copilot(client) => client.erase_contents(conversation_id).await,
            Self::Antigravity(client) => Ok(client.erase_contents(conversation_id).await?),
            Self::Codex(client) => match client
                .delete_thread(conversation_id)
                .await
                .map_err(AgentError::from)
            {
                Ok(()) | Err(AgentError::ConversationGone(_)) => Ok(()),
                Err(error) => Err(error),
            },
            Self::Claude(claude) => Ok(claude
                .client
                .erase(conversation_id, &claude.cwd, claude.config_dir.as_deref())
                .await?),
            Self::Grok(client) => Ok(client.erase_sessions(conversation_id).await?),
        }
    }

    pub(crate) async fn forget_deleted_conversation(
        &self,
        conversation_id: &str,
    ) -> Result<(), AgentError> {
        match self {
            Self::Copilot(client) => client.forget_erased_binding(conversation_id).await,
            Self::Antigravity(client) => Ok(client.forget_erased_binding(conversation_id).await?),
            Self::Codex(_) | Self::Claude(_) => Ok(()),
            Self::Grok(client) => Ok(client.forget_erased_binding(conversation_id).await?),
        }
    }

    /// Whether the agent still has this conversation to go back to.
    ///
    /// Asked of an archived Task, where the answer decides whether restoring is
    /// offered at all. Nothing is started to find out: Codex holds its archive
    /// and answers from it, Claude's answer is whether the transcript is there,
    /// and Grok's whether the session's directory is.
    pub(crate) async fn conversation_exists(
        &self,
        conversation_id: &str,
    ) -> Result<bool, AgentError> {
        Ok(match self {
            Self::Copilot(client) => client.conversation_exists(conversation_id).await?,
            Self::Antigravity(client) => client.conversation_exists(conversation_id).await?,
            Self::Codex(client) => client.read_thread(conversation_id).await.is_ok(),
            Self::Claude(claude) => {
                claude
                    .client
                    .recorded_conversation_exists(
                        &claude.cwd,
                        claude.config_dir.as_deref(),
                        conversation_id,
                    )
                    .await?
            }
            Self::Grok(client) => client.conversation_exists(conversation_id).await,
        })
    }

    /// A conversation as the agent has it, without starting anything.
    ///
    /// Codex answers from its own store, so it always answers. Claude answers
    /// only about a session already being watched: a Task about to be put away
    /// is not one to start a process for, and a list of archived Tasks is not a
    /// reason to start one each.
    ///
    /// `None` is therefore not "no such conversation" but "nobody here can say
    /// without going and looking", which is the caller's cue to describe the
    /// Task from what Caffold itself wrote down.
    pub(crate) async fn describe(
        &self,
        conversation_id: &str,
    ) -> Result<Option<Conversation>, AgentError> {
        match self {
            Self::Copilot(client) => client.describe(conversation_id).await,
            Self::Antigravity(client) => Ok(client.describe(conversation_id).await?),
            Self::Codex(client) => Ok(client
                .read_thread(conversation_id)
                .await
                .map(|thread| Some(Conversation::from(&thread)))?),
            Self::Claude(claude) => Ok(claude.client.watched_conversation(conversation_id).await),
            Self::Grok(client) => Ok(client.watched_conversation(conversation_id).await),
        }
    }

    /// A managed workspace may move only after live work is ruled out.
    pub(crate) async fn handoff_source(
        &self,
        task: &str,
    ) -> Result<Option<Conversation>, AgentError> {
        let conversation = self.describe(task).await?;
        if let Some(conversation) = &conversation {
            if !(matches!(
                conversation.status,
                ThreadStatus::Idle | ThreadStatus::SystemError
            ) || matches!(self, Self::Codex(_))
                && matches!(conversation.status, ThreadStatus::NotLoaded))
                || conversation.background_work
            {
                return Err(AgentError::Failed(
                    "Finish the source Task's work before handing off its worktree.".into(),
                ));
            }
        } else {
            let unobserved = match self {
                Self::Copilot(client) => client.has_unobserved_writer(task).await?,
                Self::Codex(_) | Self::Grok(_) => true,
                Self::Claude(claude) => claude.client.has_unobserved_writer(task).await?,
                Self::Antigravity(client) => client.has_unobserved_writer(task).await?,
            };
            if unobserved {
                return Err(AgentError::Failed("Open the source Task and wait for its live status before continuing its worktree.".into()));
            }
        }
        Ok(conversation)
    }

    /// Stop watching a conversation. It carries on without an audience.
    pub(crate) async fn stop_watching(&self, conversation_id: &str) -> Result<(), AgentError> {
        match self {
            Self::Antigravity(_) | Self::Copilot(_) => Ok(()),
            Self::Codex(client) => {
                client.unsubscribe_thread(conversation_id).await?;
                Ok(())
            }
            Self::Claude(claude) => Ok(claude.client.stop_watching(conversation_id).await?),
            // The leader keeps the session loaded either way; nothing is
            // asked of it.
            Self::Grok(_) => Ok(()),
        }
    }
}

/// The answer of an agent that stops only a running turn, asked to stop with
/// none running.
fn nothing_to_stop(conversation_id: &str) -> AgentError {
    AgentError::TurnGone(format!(
        "no turn is running on conversation {conversation_id} to stop"
    ))
}

/// What Codex will accept for a turn, given what the person asked for.
///
/// Codex answers depth and speed per model — a model has its own reasoning
/// efforts and its own faster tier, or none — so the model list has to be read
/// before either can be honoured. Nothing is asked of Codex when there is
/// nothing to check.
impl CodexThreadClient {
    /// This client as the agent it drives.
    pub(crate) fn driver(&self) -> Driver {
        Driver::Codex(self.clone())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::agent::codex::MockCodexResponse;

    fn conversation_answer() -> Value {
        json!({
            "cwd": "/Users/example/project",
            "thread": {
                "id": "thread_1",
                "preview": "Task",
                "status": { "type": "idle" },
                "cwd": "/Users/example/project",
                "createdAt": 1.0,
                "updatedAt": 2.0,
                "turns": []
            },
            "initialTurnsPage": {
                "data": [{
                    "id": "turn_1",
                    "items": [],
                    "itemsView": "full",
                    "status": "completed",
                    "startedAt": 1.0
                }],
                "nextCursor": "older-1",
                "backwardsCursor": null
            },
            "model": "gpt-5.6-sol"
        })
    }

    fn codex(responses: Vec<MockCodexResponse>) -> CodexThreadClient {
        CodexThreadClient::mock(responses)
    }

    #[tokio::test]
    async fn how_fast_to_work_reaches_the_agent_in_the_agents_own_terms() {
        // A speed is Caffold's word. Codex answers it with a service tier,
        // and deciding that is the driver's job rather than the caller's.
        for (speed, tier) in [
            ("ultrafast", "ultrafast"),
            ("priority", "priority"),
            (NORMAL_SPEED, "default"),
        ] {
            let client = codex(vec![MockCodexResponse::ok(
                "thread/resume",
                conversation_answer(),
            )]);

            client
                .driver()
                .open_conversation("thread_1", true, speed)
                .await
                .expect("the conversation opens");

            let requests = client.mock_requests().await;
            assert_eq!(requests[0].0, "thread/resume");
            assert_eq!(
                requests[0].1["serviceTier"], tier,
                "speed {speed} must reach Codex as the tier Codex calls it"
            );
        }
    }

    #[test]
    fn each_agent_reads_back_its_own_speed() {
        let (claude, _runner) = ClaudeClient::mock();
        let claude = claude.driver("/tmp/project", None);
        let codex = codex(Vec::new()).driver();
        let read = |driver: &Driver, key: &str, value: Value| {
            driver
                .read_settings(&BTreeMap::from([(key.to_string(), value)]))
                .speed
        };

        assert_eq!(read(&claude, "fastMode", Value::Bool(true)), "fast");
        assert_eq!(read(&claude, "fastMode", Value::Bool(false)), NORMAL_SPEED);
        assert_eq!(read(&codex, "serviceTier", json!("ultrafast")), "ultrafast");
        assert_eq!(read(&codex, "serviceTier", json!("default")), NORMAL_SPEED);
    }

    #[tokio::test]
    async fn a_caller_with_nothing_to_show_does_not_ask_for_the_turns() {
        // Sending a prompt needs the conversation, not its history. Asking for
        // turns nobody will read costs the person waiting for the prompt.
        let mut answer = conversation_answer();
        answer["initialTurnsPage"] = Value::Null;
        let client = codex(vec![MockCodexResponse::ok("thread/resume", answer)]);

        let opened = client
            .driver()
            .open_conversation("thread_1", false, NORMAL_SPEED)
            .await
            .expect("the conversation opens");

        let requests = client.mock_requests().await;
        assert_eq!(requests[0].1["initialTurnsPage"], Value::Null);
        assert!(opened.turns_page.is_none());
    }

    #[tokio::test]
    async fn an_opened_conversation_arrives_in_caffolds_shape() {
        let client = codex(vec![MockCodexResponse::ok(
            "thread/resume",
            conversation_answer(),
        )]);

        let opened = client
            .driver()
            .open_conversation("thread_1", true, NORMAL_SPEED)
            .await
            .expect("the conversation opens");

        assert_eq!(opened.conversation.id, "thread_1");
        assert_eq!(opened.cwd, "/Users/example/project");
        let page = opened.turns_page.expect("the turns were asked for");
        assert_eq!(page.turns.len(), 1);
        assert_eq!(page.next_cursor.as_deref(), Some("older-1"));
        // Settings cross unread: what a model or a permission mode means across
        // agents is not Caffold's to say yet.
        assert_eq!(opened.settings["model"], json!("gpt-5.6-sol"));
    }

    #[tokio::test]
    async fn reading_older_turns_carries_the_cursor_the_agent_gave_out() {
        let client = codex(vec![MockCodexResponse::ok(
            "thread/turns/list",
            json!({ "data": [], "nextCursor": null, "backwardsCursor": null }),
        )]);

        let page = client
            .driver()
            .read_turns("thread_1", Some("older-1"), 8)
            .await
            .expect("the turns are read");

        let requests = client.mock_requests().await;
        assert_eq!(requests[0].0, "thread/turns/list");
        assert_eq!(requests[0].1["cursor"], json!("older-1"));
        assert!(page.turns.is_empty());
    }

    #[tokio::test]
    async fn giving_up_the_audience_reaches_the_agent() {
        let client = codex(vec![MockCodexResponse::ok(
            "thread/unsubscribe",
            json!({ "status": "unsubscribed" }),
        )]);

        client
            .driver()
            .stop_watching("thread_1")
            .await
            .expect("watching stops");

        let requests = client.mock_requests().await;
        assert_eq!(requests[0].0, "thread/unsubscribe");
        assert_eq!(requests[0].1["threadId"], json!("thread_1"));
    }

    #[tokio::test]
    async fn handoff_checks_native_activity_without_prompting_and_accepts_an_ended_error() {
        for (status, allowed) in [
            ("idle", true),
            ("systemError", true),
            ("notLoaded", true),
            ("active", false),
        ] {
            let client = codex(vec![MockCodexResponse::ok(
                "thread/read",
                json!({
                    "thread": { "id":"source", "preview":"Source goal", "status":{"type":status,"activeFlags":[]}, "cwd":"/workspace", "createdAt":1.0,"updatedAt":1.0,"turns":[] }
                }),
            )]);
            assert_eq!(
                client.driver().handoff_source("source").await.is_ok(),
                allowed,
                "{status}"
            );
            let requests = client.mock_requests().await;
            assert_eq!(requests.len(), 1);
            assert_eq!(requests[0].0, "thread/read");
            assert_eq!(requests[0].1["includeTurns"], false);
        }
    }
}
