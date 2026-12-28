//! Read-only fork sources and native child creation. A snapshot is evidence
//! for one request, never a second store of provider conversation history.

use super::{AgentError, Conversation, Driver, TurnOptions, TurnPage};
use super::{antigravity, claude, codex, copilot, goose, grok, muse};

/// A managed fork follows the Task's current session. A native fork keeps the supplied
/// session ID, including one left behind by a worktree switch.
#[derive(Clone, Copy)]
pub(crate) enum ForkSourceId<'a> {
    Task(&'a str),
    Native { id: &'a str, owner: Option<&'a str> },
}

impl<'a> ForkSourceId<'a> {
    pub(crate) fn id(self) -> &'a str {
        match self {
            Self::Task(id) | Self::Native { id, .. } => id,
        }
    }
}

pub(crate) struct ForkSource {
    pub(crate) conversation: Conversation,
    pub(crate) turns_page: Option<TurnPage>,
    pub(crate) settings: TurnOptions,
    pub(super) revision: ForkRevision,
}

#[derive(Debug, PartialEq)]
pub(super) enum ForkRevision {
    Codex(codex::Revision),
    Antigravity(antigravity::Revision),
    Goose(goose::Revision),
    Copilot(copilot::Revision),
    Muse(muse::Revision),
    Claude(claude::Revision),
    Grok(grok::Revision),
}

impl ForkSource {
    pub(crate) fn same_revision(&self, other: &Self) -> bool {
        self.conversation.id == other.conversation.id
            && self.conversation.cwd == other.conversation.cwd
            && self.revision == other.revision
    }
}

pub(crate) struct ForkedConversation {
    pub(crate) conversation: Conversation,
    pub(crate) turns_page: TurnPage,
    pub(crate) settings: TurnOptions,
}

impl Driver {
    pub(crate) async fn owns_fork_source(
        &self,
        task: &str,
        native: &str,
    ) -> Result<bool, AgentError> {
        match self {
            Self::Claude(_) | Self::Codex(_) => Ok(task == native),
            Self::Grok(client) => Ok(client.owns_fork_source(task, native).await?),
            Self::Goose(client) => Ok(client.owns_fork_source(task, native).await?),
            Self::Antigravity(client) => Ok(client.owns_fork_source(task, native).await?),
            Self::Copilot(client) => client.owns_fork_source(task, native).await,
            Self::Muse(client) => client.owns_fork_source(task, native).await,
        }
    }

    pub(crate) async fn read_fork_source(
        &self,
        source: ForkSourceId<'_>,
        with_turns: bool,
    ) -> Result<ForkSource, AgentError> {
        let id = source.id();
        match self {
            Self::Codex(client) => client.read_fork_source(id, with_turns).await,
            Self::Claude(claude) => {
                claude
                    .client
                    .read_fork_source(id, claude.config_dir.as_deref())
                    .await
            }
            Self::Copilot(client) => client.read_fork_source(source, with_turns).await,
            Self::Muse(client) => client.read_fork_source(source, with_turns).await,
            Self::Grok(client) => client.read_fork_source(source).await,
            Self::Goose(client) => Ok(client.read_fork_source(source, with_turns).await?),
            Self::Antigravity(client) => Ok(client.read_fork_source(source, with_turns).await?),
        }
    }

    /// The provider verifies and cleans up its own unclaimed child. No caller
    /// deletes an unrecognised ID returned by a faulty native response.
    pub(crate) async fn create_fork(
        &self,
        source: &ForkSource,
        cwd: &str,
        title: &str,
        options: &TurnOptions,
    ) -> Result<ForkedConversation, AgentError> {
        match self {
            Self::Codex(client) => client.create_fork(source, cwd).await,
            Self::Claude(claude) => {
                claude
                    .client
                    .create_fork(source, cwd, claude.config_dir.as_deref(), title, options)
                    .await
            }
            Self::Copilot(client) => client.create_fork(source, cwd, title, options).await,
            Self::Muse(client) => client.create_fork(source, cwd, title, options).await,
            Self::Grok(client) => client.create_fork(source, cwd, title).await,
            Self::Goose(client) => client.create_fork(source, cwd, title, options).await,
            Self::Antigravity(client) => {
                Ok(client.create_fork(source, cwd, title, options).await?)
            }
        }
    }

    /// Codex defers history and naming, and Goose defers naming until the source recheck.
    /// Claude must name its child to persist it; Grok verifies its loaded child
    /// during creation. This never creates another native conversation.
    pub(crate) async fn finish_fork(
        &self,
        child: &mut ForkedConversation,
        title: &str,
    ) -> Result<(), AgentError> {
        match self {
            Self::Codex(client) => client.finish_fork(child, title).await,
            Self::Goose(client) => Ok(client.rename(&child.conversation.id, title).await?),
            Self::Claude(_)
            | Self::Grok(_)
            | Self::Antigravity(_)
            | Self::Copilot(_)
            | Self::Muse(_) => Ok(()),
        }
    }
}
