//! Native thread identity, preview and child finalization.

use super::{CodexThreadClient, codex_mode_id};
use crate::agent::{
    AgentError, Conversation, TurnOptions, TurnPage,
    fork::{ForkRevision, ForkSource, ForkedConversation},
};

pub(crate) fn fork_source_id(value: &str) -> Option<&str> {
    let id = value
        .strip_prefix("codex://threads/")
        .unwrap_or(value)
        .trim();
    (!id.is_empty()
        && id.len() <= 256
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
    .then_some(id)
}

#[derive(Debug, PartialEq)]
pub(in crate::agent) struct Revision(f64);

impl CodexThreadClient {
    pub(in crate::agent) async fn read_fork_source(
        &self,
        id: &str,
        with_turns: bool,
    ) -> Result<ForkSource, AgentError> {
        let thread = self.read_thread(id).await?;

        let turns_page = if with_turns && thread.id == id {
            Some(TurnPage::from(&self.list_thread_turns(id, None, 4).await?))
        } else {
            None
        };

        Ok(ForkSource {
            conversation: Conversation::from(&thread),
            turns_page,
            settings: TurnOptions::default(),
            revision: ForkRevision::Codex(Revision(thread.updated_at)),
        })
    }

    pub(in crate::agent) async fn create_fork(
        &self,
        source: &ForkSource,
        cwd: &str,
    ) -> Result<ForkedConversation, AgentError> {
        let child = self.fork_thread(&source.conversation.id, cwd).await?;

        Ok(ForkedConversation {
            conversation: Conversation::from(&child.thread),
            turns_page: TurnPage::default(),
            settings: TurnOptions {
                model: child.model,
                effort: child.reasoning_effort,
                speed: child.speed,
                permission_mode: child.permission_mode.map(codex_mode_id),
            },
        })
    }

    pub(in crate::agent) async fn finish_fork(
        &self,
        child: &mut ForkedConversation,
        title: &str,
    ) -> Result<(), AgentError> {
        child.turns_page = TurnPage::from(
            &self
                .list_thread_turns(&child.conversation.id, None, 8)
                .await?,
        );

        self.set_thread_name(&child.conversation.id, title).await?;
        child.conversation.title = Some(title.to_string());
        Ok(())
    }
}
