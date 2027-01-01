//! The agents Caffold can drive, and the questions it asks one.
//!
//! The set is closed on purpose. Caffold supports the agents it was built
//! against and loads nothing at run time, so an agent is a variant rather than
//! something reached behind a pointer. That choice is what turns a capability
//! one agent has and another lacks into a missing match arm — an error at every
//! place that has to decide — instead of a default quietly standing in.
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

mod settings;

pub(crate) use settings::Setting;
pub(crate) use settings::SettingsChange;

use crate::agent::role::ConversationRole;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
#[cfg(test)]
use serde_json::Value;

use super::antigravity::AntigravityClient;
use super::claude::{ClaudeConversation, ClaudeTurnOptions};
use super::codex::{CodexThreadClient, CodexTurnOptions, codex_models, service_tier_for_speed};
use super::goose::{GooseClient, GooseTurnOptions};
use super::grok::{GrokClient, GrokTurnOptions};
use super::{
    ActivityStatus, AgentCommand, Conversation, ConversationItem, ItemKind, MessageContent,
    ThreadStatus, TurnPage, TurnState,
};
use super::{
    ApprovalDecision,
    approval::{ApprovalResolveError, ApprovalSource},
};

/// A complete command artifact streamed directly from its owning session.
pub(crate) struct CommandOutput {
    pub(crate) byte_len: u64,
    pub(crate) chunks: futures_util::stream::BoxStream<'static, Result<Vec<u8>, AgentError>>,
}

/// How many turns come back with a conversation that has just been opened.
///
/// Only Claude needs this said: Codex has its own idea of a first page and
/// answers with one, while a transcript is a file and will hand back as much of
/// itself as it is asked for.
pub(super) const INITIAL_TURNS_PAGE: usize = 8;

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
    /// The stable API code for the Codex readiness repair flow.
    #[error("{0}")]
    CodexReadiness(String),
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
    Goose(GooseClient),
    Copilot(super::copilot::CopilotClient),
    Muse(super::muse::MuseClient),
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
    pub(crate) settings: TurnOptions,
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
    #[serde(flatten)]
    pub(crate) reasoning: ModelReasoning,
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

/// An empty list is conclusive only after the agent has answered for this model.
/// The wire format keeps the model's levels and default alongside that distinction.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelReasoning {
    effort_status: EffortStatus,
    efforts: Vec<String>,
    default_effort: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum EffortStatus {
    Available,
    Unsupported,
    Deferred,
}

impl ModelReasoning {
    pub(crate) fn known(efforts: Vec<String>, default: Option<String>) -> Self {
        if efforts.is_empty() {
            return Self::unsupported();
        }

        Self {
            effort_status: EffortStatus::Available,
            default_effort: default.filter(|level| efforts.contains(level)),
            efforts,
        }
    }

    pub(crate) fn unsupported() -> Self {
        Self {
            effort_status: EffortStatus::Unsupported,
            efforts: vec![],
            default_effort: None,
        }
    }

    pub(crate) fn deferred() -> Self {
        Self {
            effort_status: EffortStatus::Deferred,
            efforts: vec![],
            default_effort: None,
        }
    }

    pub(crate) fn efforts(&self) -> &[String] {
        &self.efforts
    }

    pub(crate) fn default_effort(&self) -> Option<&str> {
        self.default_effort.as_deref()
    }

    pub(crate) fn is_deferred(&self) -> bool {
        self.effort_status == EffortStatus::Deferred
    }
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
    pub(super) agreed: AgreedTurnOptions,
}

/// The same agreement, in the agent's own terms.
pub(super) enum AgreedTurnOptions {
    Codex(CodexTurnOptions),
    Claude(ClaudeTurnOptions),
    Grok(GrokTurnOptions),
    Antigravity(TurnOptions),
    Goose(GooseTurnOptions),
    Copilot(TurnOptions),
    Muse(TurnOptions),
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

/// Use the identity acknowledged by the driver when projecting a submitted
/// message so later observations refer to that exact item.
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

/// Receipt for a new prompt. A queue entry has no running turn yet.
pub(crate) enum TurnAdmission {
    Started(Box<StartedTurn>),
    Queued {
        turn_id: String,
        user_message_id: String,
        applied: TurnOptions,
    },
}

impl TurnAdmission {
    pub(crate) fn turn_id(&self) -> &str {
        match self {
            Self::Started(turn) => &turn.turn.id,
            Self::Queued { turn_id, .. } => turn_id,
        }
    }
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

pub(super) async fn image_data_urls(images: &[PromptImage]) -> Result<Vec<String>, AgentError> {
    let mut urls = Vec::with_capacity(images.len());
    for image in images {
        urls.push(image.data_url().await?);
    }
    Ok(urls)
}

pub(super) fn image_paths(images: &[PromptImage]) -> Vec<String> {
    images.iter().map(|image| image.path.clone()).collect()
}

/// Some providers cannot rule out a writer for an unloaded session.
pub(super) fn loaded_handoff_source(
    source: Conversation,
) -> Result<Option<Conversation>, AgentError> {
    if matches!(source.status, ThreadStatus::NotLoaded) {
        return Err(busy_handoff_source());
    }

    Ok(Some(source))
}

pub(super) fn unknown_writer() -> AgentError {
    AgentError::Failed(
        "Open the source Task and wait for its live status before continuing its worktree.".into(),
    )
}

fn busy_handoff_source() -> AgentError {
    AgentError::Failed("Finish the source Task's work before handing off its worktree.".into())
}

impl Driver {
    /// The config directory a Claude Task's conversation is kept in. No other
    /// agent is started under one.
    pub(crate) fn claude_config_dir(&self) -> Option<&str> {
        match self {
            Self::Claude(claude) => claude.config_dir.as_deref(),
            Self::Codex(_)
            | Self::Grok(_)
            | Self::Antigravity(_)
            | Self::Goose(_)
            | Self::Copilot(_)
            | Self::Muse(_) => None,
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
            Self::Muse(client) => {
                let accepted = client.accept_options(options).await?;
                Ok(AcceptedTurnOptions {
                    applied: accepted.clone(),
                    agreed: AgreedTurnOptions::Muse(accepted),
                })
            }
            Self::Antigravity(client) => {
                let accepted = client.accept_options(options).await?;
                Ok(AcceptedTurnOptions {
                    applied: accepted.clone(),
                    agreed: AgreedTurnOptions::Antigravity(accepted),
                })
            }
            Self::Goose(client) => {
                let accepted = client.accept_options(options).await?;
                Ok(AcceptedTurnOptions {
                    applied: accepted.applied(),
                    agreed: AgreedTurnOptions::Goose(accepted),
                })
            }
            Self::Codex(client) => client.accept_options(options).await,
            Self::Claude(claude) => claude.accept_options(options).await,
            Self::Grok(client) => client.accept_options(options).await,
        }
    }

    /// The commands the agent last said this conversation offers, for the
    /// Composer's menu. Later changes arrive as
    /// [`SessionEventKind::CommandsReported`](super::SessionEventKind::CommandsReported).
    pub(crate) async fn commands_of(&self, conversation_id: &str) -> Vec<AgentCommand> {
        match self {
            // Their harnesses list no commands to a client.
            Self::Codex(_) | Self::Copilot(_) | Self::Muse(_) | Self::Antigravity(_) => Vec::new(),
            Self::Goose(client) => client.commands_of(conversation_id).await,
            Self::Claude(claude) => claude.client.commands_of(conversation_id).await,
            Self::Grok(client) => client.commands_of(conversation_id).await,
        }
    }

    /// Models offered in the agent’s order.
    pub(crate) async fn models(&self) -> Result<Vec<ModelOption>, AgentError> {
        match self {
            Self::Copilot(client) => client.models().await,
            Self::Muse(client) => client.models().await,
            Self::Antigravity(client) => Ok(client.models().await?),
            Self::Goose(client) => Ok(client.models().await?),
            Self::Codex(client) => Ok(codex_models(client).await?),
            Self::Claude(claude) => Ok(claude.client.models().await?),
            Self::Grok(client) => Ok(client.models().await?),
        }
    }

    /// Resolve a selected model, scoped to the Task that owns the picker.
    pub(crate) async fn model_reasoning(
        &self,
        task: Option<&str>,
        model: &str,
    ) -> Result<Option<ModelReasoning>, AgentError> {
        match self {
            Self::Goose(client) => Ok(Some(client.model_reasoning(task, model).await?)),
            Self::Codex(_)
            | Self::Claude(_)
            | Self::Grok(_)
            | Self::Antigravity(_)
            | Self::Copilot(_)
            | Self::Muse(_) => Ok(self
                .models()
                .await?
                .into_iter()
                .find(|entry| entry.model == model)
                .map(|entry| entry.reasoning)),
        }
    }

    /// Begin a conversation for work in `cwd`.
    pub(crate) async fn start_conversation(
        &self,
        role: ConversationRole,
        cwd: &str,
        options: &AcceptedTurnOptions,
    ) -> Result<StartedConversation, AgentError> {
        match self {
            Self::Codex(client) => {
                let AgreedTurnOptions::Codex(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                client.begin_conversation(role, cwd, agreed).await
            }
            Self::Claude(client) => {
                let AgreedTurnOptions::Claude(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                client
                    .begin_conversation(role, cwd, agreed, &options.applied)
                    .await
            }
            Self::Grok(client) => {
                let AgreedTurnOptions::Grok(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                client
                    .begin_conversation(role, cwd, agreed, &options.applied)
                    .await
            }
            Self::Antigravity(client) => {
                let AgreedTurnOptions::Antigravity(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };

                Ok(client.start_conversation_for(role, cwd, agreed).await?)
            }
            Self::Goose(client) => {
                let AgreedTurnOptions::Goose(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };

                Ok(client.start_conversation_for(role, cwd, agreed).await?)
            }
            Self::Copilot(client) => {
                let AgreedTurnOptions::Copilot(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                client.start_conversation_for(role, cwd, agreed).await
            }
            Self::Muse(client) => {
                let AgreedTurnOptions::Muse(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                client.start_conversation_for(role, cwd, agreed).await
            }
        }
    }

    /// The caller has ruled out a reused handoff source ID. Only now may
    /// initialization rename the conversation or clean it up on failure.
    pub(crate) async fn initialize_created_conversation(
        &self,
        conversation: &mut Conversation,
        name: &str,
        speed: &str,
    ) -> Result<Option<TurnPage>, AgentError> {
        match self {
            Self::Codex(client) => {
                client
                    .initialize_conversation(conversation, name, speed)
                    .await
            }
            Self::Copilot(client) => client.initialize_conversation(&conversation.id, name).await,
            Self::Goose(client) => client.initialize_conversation(&conversation.id, name).await,
            // These agents keep their native naming behavior on the first turn.
            Self::Claude(_) | Self::Grok(_) | Self::Antigravity(_) | Self::Muse(_) => Ok(None),
        }
    }

    /// Clean up a failed creation without hiding the error that prevented the claim.
    pub(crate) async fn discard_unclaimed_conversation(&self, id: &str) {
        self.forget_role(id);
        let result = match self {
            Self::Codex(client) => client.archive_thread(id).await.map_err(AgentError::from),
            Self::Claude(claude) => claude
                .client
                .close_conversation(id)
                .await
                .map_err(AgentError::from),
            Self::Grok(client) => client.erase(id).await.map_err(AgentError::from),
            Self::Antigravity(client) => client.erase(id).await.map_err(AgentError::from),
            Self::Goose(client) => client.erase(id).await.map_err(AgentError::from),
            Self::Copilot(client) => client.erase(id).await,
            Self::Muse(client) => client.erase(id).await,
        };

        if let Err(error) = result {
            eprintln!("failed to clean up unclaimed conversation {id}: {error}");
        }
    }

    /// A managed workspace may move only after live work is ruled out.
    pub(crate) async fn handoff_source(
        &self,
        task: &str,
    ) -> Result<Option<Conversation>, AgentError> {
        let source = match self {
            Self::Codex(client) => client.handoff_source(task).await?,
            Self::Claude(claude) => claude.handoff_source(task).await?,
            Self::Grok(client) => client.handoff_source(task).await?,
            Self::Antigravity(client) => client.handoff_source(task).await?,
            Self::Goose(client) => client.handoff_source(task).await?,
            Self::Copilot(client) => client.handoff_source(task).await?,
            Self::Muse(client) => client.handoff_source(task).await?,
        };

        if source.as_ref().is_some_and(|c| {
            c.background_work.is_active() || matches!(c.status, ThreadStatus::Active { .. })
        }) {
            return Err(busy_handoff_source());
        }

        Ok(source)
    }

    /// The original Task must remain readable at its former directory.
    pub(crate) async fn release_for_handoff(
        &self,
        task: &str,
        cwd: &str,
    ) -> Result<(), AgentError> {
        match self {
            Self::Codex(client) => {
                client.unsubscribe_thread(task).await?;

                Ok(())
            }
            Self::Claude(claude) => Ok(claude.client.close_conversation(task).await?),
            Self::Grok(client) => Ok(client.close_for_handoff(task).await?),
            Self::Antigravity(client) => client.release_for_handoff(task, cwd).await,
            Self::Goose(client) => client.release_for_handoff(task, cwd).await,
            Self::Copilot(client) => client.release_for_handoff(task, cwd).await,
            Self::Muse(client) => client.close_conversation(task).await,
        }
    }

    /// Bring a live agent that may still hold the tools of an earlier Caffold to
    /// the tools served now. Between turns only.
    ///
    /// Codex asks the session owner to refresh its subscription. Other
    /// drivers handle any native reload within their existing subscription.
    pub(crate) async fn refresh_stale_caffold_tools(
        &self,
        conversation_id: &str,
    ) -> Result<ToolRefresh, AgentError> {
        match self {
            Self::Codex(client) => return Ok(client.tool_refresh(conversation_id).await?),
            // Claude verifies its HTTP server at turn submission. A failure must
            // reach the sender before a prompt can leave Caffold.
            Self::Claude(_) => {}
            Self::Copilot(client) => client.refresh_stale_caffold_tools(conversation_id).await?,
            Self::Muse(client) => client.refresh_stale_caffold_tools(conversation_id).await?,
            Self::Antigravity(client) => {
                client.refresh_stale_caffold_tools(conversation_id).await?;
            }
            Self::Goose(client) => {
                client.refresh_stale_caffold_tools(conversation_id).await?;
            }
            // Grok lists the tools on the new bridge's session/load.
            Self::Grok(_) => {}
        }
        Ok(ToolRefresh::KeepSubscription)
    }

    /// Begin a turn on options the agent has already agreed to.
    ///
    /// Codex opens an image file itself; Claude, Grok, Antigravity and Goose receive the
    /// picture inside the prompt.
    pub(crate) async fn start_turn(
        &self,
        conversation_id: &str,
        cwd: &str,
        prompt: &str,
        images: &[PromptImage],
        options: &AcceptedTurnOptions,
    ) -> Result<TurnAdmission, AgentError> {
        let started = match self {
            Self::Codex(client) => {
                let AgreedTurnOptions::Codex(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                client
                    .begin_turn(
                        conversation_id,
                        cwd,
                        prompt,
                        images,
                        agreed,
                        &options.applied,
                    )
                    .await?
            }
            Self::Claude(client) => {
                let AgreedTurnOptions::Claude(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                client
                    .begin_turn(
                        conversation_id,
                        cwd,
                        prompt,
                        images,
                        agreed,
                        &options.applied,
                    )
                    .await?
            }
            Self::Grok(client) => {
                let AgreedTurnOptions::Grok(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                client
                    .begin_turn(
                        conversation_id,
                        cwd,
                        prompt,
                        images,
                        agreed,
                        &options.applied,
                    )
                    .await?
            }
            Self::Antigravity(client) => {
                let AgreedTurnOptions::Antigravity(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                client
                    .start_turn(conversation_id, cwd, prompt, images, agreed)
                    .await?
            }
            Self::Goose(client) => {
                let AgreedTurnOptions::Goose(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                client
                    .start_turn(conversation_id, cwd, prompt, images, agreed)
                    .await?
            }
            Self::Copilot(client) => {
                let AgreedTurnOptions::Copilot(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                client
                    .start_turn(conversation_id, cwd, prompt, images, agreed)
                    .await?
            }
            Self::Muse(client) => {
                let AgreedTurnOptions::Muse(agreed) = &options.agreed else {
                    return Err(mismatched_agent());
                };
                return client
                    .start_turn(conversation_id, cwd, prompt, images, agreed)
                    .await;
            }
        };

        Ok(TurnAdmission::Started(Box::new(started)))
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
            Self::Muse(client) => {
                client
                    .steer_turn(conversation_id, turn_id, prompt, images)
                    .await
            }
            Self::Antigravity(client) => Ok(client
                .steer_turn(conversation_id, turn_id, prompt, images)
                .await?),
            Self::Goose(client) => Ok(client
                .steer_turn(conversation_id, turn_id, prompt, images)
                .await?),
            Self::Codex(client) => {
                client
                    .steer_prompt(conversation_id, turn_id, prompt, images)
                    .await
            }
            Self::Claude(claude) => {
                claude
                    .steer_prompt(conversation_id, turn_id, prompt, images)
                    .await
            }
            Self::Grok(client) => {
                client
                    .steer_prompt(conversation_id, turn_id, prompt, images)
                    .await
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
            Self::Muse(client) => client.interrupt(conversation_id, turn_id).await,
            Self::Antigravity(client) => {
                client.interrupt(conversation_id).await?;
                Ok(Vec::new())
            }
            Self::Goose(client) => {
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

    /// Cancel exactly one queued input. A missing queue entry must never stop
    /// the foreground turn, even if the requested input has since started.
    pub(crate) async fn cancel_queued_input(
        &self,
        task: &str,
        turn: &str,
    ) -> Result<(), AgentError> {
        match self {
            Self::Muse(client) => client.unqueue(task, turn).await,
            Self::Codex(_)
            | Self::Claude(_)
            | Self::Grok(_)
            | Self::Antigravity(_)
            | Self::Goose(_)
            | Self::Copilot(_) => Err(AgentError::TurnGone(
                "This Task has no such queued input.".into(),
            )),
        }
    }

    pub(crate) async fn answer_approval(
        &self,
        task: &str,
        id: &str,
        decision: ApprovalDecision,
        source: ApprovalSource,
    ) -> Result<(), ApprovalResolveError> {
        match self {
            Self::Codex(client) => client.answer_approval(id, decision).await,
            Self::Claude(claude) => claude.answer_approval(task, id, decision, source).await,
            Self::Grok(client) => client.answer_approval(task, id, decision).await,
            Self::Antigravity(client) => client
                .resolve_approval(task, id, decision)
                .await
                .map_err(|e| ApprovalResolveError::Agent(e.into())),
            Self::Goose(client) => client
                .resolve_approval(task, id, decision)
                .await
                .map_err(|e| ApprovalResolveError::Agent(e.into())),
            Self::Copilot(client) => client.answer_approval(task, id, decision, source).await,
            Self::Muse(client) => client.answer_approval(task, id, decision).await,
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
        task: Option<&str>,
    ) -> Result<PermissionModes, AgentError> {
        match self {
            Self::Copilot(client) => client.permission_modes(cwd).await,
            Self::Muse(client) => client.permission_modes(cwd).await,
            Self::Antigravity(client) => Ok(client.permission_modes().await?),
            Self::Goose(client) => Ok(client.modes_for(task).await?),
            Self::Codex(client) => client.workspace_modes(cwd).await,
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
            Self::Codex(_)
            | Self::Grok(_)
            | Self::Antigravity(_)
            | Self::Goose(_)
            | Self::Copilot(_)
            | Self::Muse(_) => self.describe(conversation_id).await,
        }
    }

    pub(crate) async fn rename_task(&self, task: &str, name: &str) -> Result<(), String> {
        match self {
            Self::Codex(client) => client
                .set_thread_name(task, name)
                .await
                .map_err(|e| format!("Caffold could not rename the current task: {e}")),
            Self::Grok(client) => client
                .rename_conversation(task, name)
                .await
                .map_err(|e| format!("Caffold could not rename the current task: {e}")),
            Self::Copilot(client) => client.rename(task, name).await.map_err(|e| e.to_string()),
            Self::Muse(client) => client.rename(task, name).await.map_err(|e| e.to_string()),
            Self::Goose(client) => client.rename(task, name).await.map_err(|e| e.to_string()),
            Self::Antigravity(_) => Ok(()),
            Self::Claude(claude) => claude
                .client
                .rename_conversation(task, name)
                .await
                .map_err(|e| format!("Caffold could not rename the current task: {e}")),
        }
    }

    pub(crate) async fn rename_failed(&self, task: &str, previous: &str, error: String) -> String {
        match self {
            Self::Codex(client) => client.rename_failed(task, previous, error).await,
            Self::Grok(client) => client.rename_failed(task, previous, error).await,
            Self::Claude(claude) => {
                if let Err(rollback) = claude.client.rename_conversation(task, previous).await {
                    tracing::warn!(%rollback, "Could not restore Claude session title");
                }
                format!(
                    "Caffold renamed the agent's session but could not persist the Task name: {error}"
                )
            }
            Self::Goose(client) => client.rename_failed(task, previous, error).await,
            Self::Copilot(_) | Self::Muse(_) | Self::Antigravity(_) => error,
        }
    }

    pub(crate) fn reserves_isolation_queue(&self) -> bool {
        match self {
            Self::Copilot(_) => true,
            Self::Codex(_)
            | Self::Claude(_)
            | Self::Grok(_)
            | Self::Antigravity(_)
            | Self::Goose(_)
            | Self::Muse(_) => false,
        }
    }

    pub(crate) async fn prepare_isolation(
        &self,
        task: &str,
        title: String,
    ) -> Result<(String, String), String> {
        match self {
            Self::Codex(client) => client.isolation_source(task).await,
            Self::Grok(client) => client.isolation_source(task, &title).await,
            Self::Copilot(client) => client
                .isolation_source(task, title)
                .await
                .map_err(|e| e.to_string()),
            Self::Muse(client) => Ok((
                client
                    .working_directory(task)
                    .await
                    .map_err(|e| e.to_string())?,
                title,
            )),
            Self::Antigravity(client) => Ok((
                client
                    .working_directory(task)
                    .await
                    .map_err(|e| e.to_string())?,
                title,
            )),
            Self::Goose(client) => Ok((
                client
                    .working_directory(task)
                    .await
                    .map_err(|e| e.to_string())?,
                title,
            )),
            Self::Claude(claude) => Ok((claude.cwd.clone(), title)),
        }
    }

    pub(crate) async fn finish_isolation(
        &self,
        task: &str,
        destination: Option<&str>,
    ) -> Result<(), String> {
        match self {
            Self::Grok(client) => client.finish_isolation(task, destination).await,
            Self::Copilot(client) => client
                .finish_isolation(task, destination.map(str::to_owned))
                .await
                .map_err(|e| e.to_string()),
            Self::Claude(claude) => claude.client.finish_isolation(task, destination).await,
            Self::Codex(_) | Self::Muse(_) | Self::Antigravity(_) | Self::Goose(_) => Ok(()),
        }
    }

    /// Live provider directory only. Callers decide if an unavailable
    /// directory may fall back to the one recorded by Caffold.
    pub(crate) async fn working_directory(&self, task: &str) -> Result<Option<String>, AgentError> {
        Ok(Some(match self {
            Self::Codex(client) => client.read_thread(task).await?.cwd,
            Self::Claude(claude) => return Ok(claude.client.working_directory(task).await),
            Self::Grok(client) => client.working_directory(task).await?,
            Self::Antigravity(client) => client.working_directory(task).await?,
            Self::Goose(client) => client.working_directory(task).await?,
            Self::Copilot(client) => client.working_directory(task).await?,
            Self::Muse(client) => client.working_directory(task).await?,
        }))
    }

    pub(crate) async fn move_working_directory(
        &self,
        conversation_id: &str,
        destination: &str,
        speed: &str,
    ) -> Result<Conversation, AgentError> {
        match self {
            Self::Copilot(client) => client.move_directory(conversation_id, destination).await,
            Self::Muse(client) => client.move_directory(conversation_id, destination).await,
            Self::Antigravity(client) => {
                Ok(client.move_directory(conversation_id, destination).await?)
            }
            Self::Goose(client) => Ok(client.move_directory(conversation_id, destination).await?),
            Self::Codex(client) => Ok(client
                .move_working_directory(conversation_id, destination, service_tier_for_speed(speed))
                .await?),
            Self::Claude(claude) => claude.move_directory(conversation_id, destination).await,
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
                client
                    .reconnect_archived_directory(conversation_id, destination, speed)
                    .await
            }
            Self::Claude(claude) => {
                claude
                    .reconnect_archived_directory(conversation_id, destination)
                    .await
            }
            Self::Grok(_)
            | Self::Antigravity(_)
            | Self::Goose(_)
            | Self::Copilot(_)
            | Self::Muse(_) => {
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
            Self::Muse(client) => client.open_conversation(conversation_id, with_turns).await,
            Self::Antigravity(client) => Ok(client
                .open_conversation(conversation_id, with_turns)
                .await?),
            Self::Goose(client) => Ok(client
                .open_conversation(conversation_id, with_turns)
                .await?),
            Self::Codex(client) => {
                client
                    .open_for_task(conversation_id, with_turns, speed)
                    .await
            }
            Self::Claude(claude) => {
                claude
                    .open_for_task(conversation_id, with_turns, speed)
                    .await
            }
            Self::Grok(client) => client.open_for_task(conversation_id, with_turns).await,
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
            Self::Muse(client) => client.read_turns(conversation_id, cursor, limit).await,
            Self::Antigravity(client) => {
                Ok(client.read_turns(conversation_id, cursor, limit).await?)
            }
            Self::Goose(client) => Ok(client.read_turns(conversation_id, cursor, limit).await?),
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

    /// Losing contact with these writers cannot count as releasing their workspace.
    pub(crate) fn requires_confirmed_archive(&self) -> bool {
        match self {
            Self::Antigravity(_) | Self::Goose(_) | Self::Copilot(_) | Self::Muse(_) => true,
            Self::Codex(_) | Self::Claude(_) | Self::Grok(_) => false,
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
            Self::Claude(_)
            | Self::Grok(_)
            | Self::Antigravity(_)
            | Self::Goose(_)
            | Self::Copilot(_)
            | Self::Muse(_) => self.archive_conversation(conversation_id).await,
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
            Self::Muse(client) => client.close_conversation(conversation_id).await,
            Self::Antigravity(client) => Ok(client.close_conversation(conversation_id).await?),
            Self::Goose(client) => Ok(client.close_conversation(conversation_id).await?),
            Self::Codex(client) => Ok(client.archive_thread(conversation_id).await?),
            Self::Claude(claude) => Ok(claude.client.close_conversation(conversation_id).await?),
            // Grok closes a session and keeps its files, which is the same
            // shape as Claude's: the row Caffold keeps remembers the Task.
            Self::Grok(client) => Ok(client.close_conversation(conversation_id).await?),
        }
    }

    /// Return the conversation when available and whether this request
    /// took it out of a native archive. Only that change can be rolled back.
    ///
    /// Nothing was done to Claude that has to be undone: the session ended, and
    /// a session that ended resumes by name the next time the Task is opened.
    /// That is also what makes this the way to roll an archive back — there is
    /// no state to put right, only a Task that goes on being active.
    pub(crate) async fn restore_conversation(
        &self,
        conversation_id: &str,
        retry: bool,
    ) -> Result<(Option<Conversation>, bool), AgentError> {
        match self {
            Self::Codex(client) => {
                let (thread, unarchived) = client.restore_thread(conversation_id, retry).await?;
                Ok((Some(Conversation::from(&thread)), unarchived))
            }
            Self::Claude(_)
            | Self::Grok(_)
            | Self::Copilot(_)
            | Self::Antigravity(_)
            | Self::Goose(_)
            | Self::Muse(_) => {
                if self.conversation_exists(conversation_id).await? {
                    Ok((None, false))
                } else {
                    Err(AgentError::ConversationGone(format!(
                        "the agent no longer has conversation {conversation_id}"
                    )))
                }
            }
        }
    }

    /// A discarded fork has no Task row, so any retained binding can go immediately.
    pub(crate) async fn delete_conversation(&self, id: &str) -> Result<(), AgentError> {
        if let Some(retained) = self.begin_conversation_deletion(id).await? {
            retained.forget_deleted_conversation(id).await?;
        }

        Ok(())
    }

    /// Return the driver whose private reference must survive until the Task row
    /// is gone. A retry needs Muse's original directory identity even after the
    /// files have been removed.
    pub(crate) async fn begin_conversation_deletion(
        &self,
        id: &str,
    ) -> Result<Option<&Self>, AgentError> {
        match self {
            Self::Codex(client) => client.delete_thread(id).await?,
            Self::Claude(claude) => {
                claude
                    .client
                    .erase(id, &claude.cwd, claude.config_dir.as_deref())
                    .await?
            }
            Self::Grok(client) => client.erase(id).await?,
            Self::Antigravity(client) => client.erase(id).await?,
            Self::Goose(client) => client.erase(id).await?,
            Self::Copilot(client) => client.erase(id).await?,
            Self::Muse(client) => {
                client.erase_contents(id).await?;

                return Ok(Some(self));
            }
        }
        Ok(None)
    }

    /// Delete native contents while retaining driver-owned references needed
    /// to retry a broken Task's remaining filesystem/store cleanup.
    pub(crate) async fn delete_conversation_contents(
        &self,
        conversation_id: &str,
    ) -> Result<(), AgentError> {
        match self {
            Self::Copilot(client) => client.erase_contents(conversation_id).await,
            Self::Muse(client) => client.erase_contents(conversation_id).await,
            Self::Antigravity(client) => Ok(client.erase_contents(conversation_id).await?),
            Self::Goose(client) => Ok(client.erase_contents(conversation_id).await?),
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

    pub(crate) fn forget_role(&self, id: &str) {
        match self {
            Self::Codex(client) => client.forget_role(id),
            Self::Copilot(client) => client.forget_role(id),
            Self::Antigravity(client) => client.forget_role(id),
            Self::Goose(client) => client.forget_role(id),
            Self::Claude(client) => client.client.bots.forget(id),
            Self::Grok(client) => client.forget_role(id),
            Self::Muse(client) => client.forget_role(id),
        }
    }

    pub(crate) async fn forget_deleted_conversation(
        &self,
        conversation_id: &str,
    ) -> Result<(), AgentError> {
        match self {
            Self::Copilot(client) => client.forget_erased_binding(conversation_id).await,
            Self::Muse(client) => client.forget_erased_binding(conversation_id).await,
            Self::Antigravity(client) => Ok(client.forget_erased_binding(conversation_id).await?),
            Self::Goose(client) => Ok(client.forget_erased_binding(conversation_id).await?),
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
            Self::Muse(client) => client.conversation_exists(conversation_id).await?,
            Self::Antigravity(client) => client.conversation_exists(conversation_id).await?,
            Self::Goose(client) => client.conversation_exists(conversation_id).await?,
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
            Self::Muse(client) => client.describe(conversation_id).await,
            Self::Antigravity(client) => Ok(client.describe(conversation_id).await?),
            Self::Goose(client) => Ok(client.describe(conversation_id).await?),
            Self::Codex(client) => Ok(client
                .read_thread(conversation_id)
                .await
                .map(|thread| Some(Conversation::from(&thread)))?),
            Self::Claude(claude) => Ok(claude.client.watched_conversation(conversation_id).await),
            Self::Grok(client) => Ok(client.watched_conversation(conversation_id).await),
        }
    }

    /// Stop watching a conversation. It carries on without an audience.
    pub(crate) async fn stop_watching(&self, conversation_id: &str) -> Result<(), AgentError> {
        match self {
            Self::Antigravity(_) | Self::Goose(_) | Self::Copilot(_) | Self::Muse(_) => Ok(()),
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

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::agent::{BackgroundWork, codex::MockCodexResponse};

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

    #[test]
    fn a_handoff_requiring_a_loaded_source_rejects_unknown_status() {
        let mut source = Conversation {
            id: "source".into(),
            title: None,
            preview: String::new(),
            status: ThreadStatus::NotLoaded,
            background_work: BackgroundWork::None,
            cwd: "/workspace".into(),
            transcript_path: None,
            created_at_ms: 1,
            updated_at_ms: 1,
            recency_at_ms: None,
            turns: Vec::new(),
        };

        let error = loaded_handoff_source(source.clone()).unwrap_err();
        assert!(error.to_string().contains("Finish the source Task's work"));

        source.status = ThreadStatus::Idle;
        let observed = loaded_handoff_source(source.clone()).unwrap();
        assert_eq!(observed, Some(source));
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

    #[tokio::test]
    async fn options_cannot_be_reused_with_another_driver() {
        let accepted = AcceptedTurnOptions {
            applied: TurnOptions::default(),
            agreed: AgreedTurnOptions::Muse(TurnOptions::default()),
        };
        let client = codex(Vec::new());

        let error = client
            .driver()
            .start_conversation(ConversationRole::Task, "/tmp", &accepted)
            .await
            .err()
            .unwrap();

        assert!(
            error
                .to_string()
                .contains("one agent's turn options to another")
        );

        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn a_driver_without_a_queue_does_not_interrupt_a_turn_for_a_queued_id() {
        let client = codex(vec![]);
        let error = client
            .driver()
            .cancel_queued_input("thread", "queued")
            .await
            .unwrap_err();

        assert!(matches!(error, AgentError::TurnGone(_)));
        assert!(client.mock_requests().await.is_empty());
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
        assert_eq!(opened.settings.model.as_deref(), Some("gpt-5.6-sol"));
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
}
