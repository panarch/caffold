//! Read the source without attaching to it. Only the new Task runs session/fork.

use super::{
    Binding, Creation, GooseClient, GooseError, Records, ThreadStatus, TurnOptions, record,
    settings,
};
use crate::agent::{
    AgentError,
    driver::TurnRejected,
    fork::{ForkRevision, ForkSource, ForkSourceId, ForkedConversation},
};
use rusqlite::{Connection, OptionalExtension};
use sha2::{Digest, Sha256};

pub(crate) fn fork_source_id(value: &str) -> Option<&str> {
    record::validate_native(value).ok().map(|()| value)
}

#[derive(Debug, PartialEq)]
pub(in crate::agent) struct Revision {
    native_id: String,
    record: [u8; 32],
}

impl GooseClient {
    pub(crate) async fn owns_fork_source(
        &self,
        task: &str,
        native: &str,
    ) -> Result<bool, GooseError> {
        match self.binding(task).await {
            Ok(binding) => Ok(binding.native_id == native),
            Err(GooseError::ConversationGone(_)) => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub(crate) async fn read_fork_source(
        &self,
        source: ForkSourceId<'_>,
        with_turns: bool,
    ) -> Result<ForkSource, GooseError> {
        let (binding, status) = match source {
            ForkSourceId::Task(task)
            | ForkSourceId::Native {
                owner: Some(task), ..
            } => {
                let binding = self.binding(task).await?;
                if let ForkSourceId::Native { id, .. } = source
                    && id != binding.native_id
                {
                    return Err(GooseError::ConversationGone(
                        "This Task no longer owns the requested Goose session".into(),
                    ));
                }
                (Some(binding), self.fork_status(task).await?)
            }
            ForkSourceId::Native { id, owner: None } => {
                record::validate_native(id)?;
                (None, ThreadStatus::NotLoaded)
            }
        };

        let records = self.inner.records.clone();
        let id = source.id().to_owned();
        tokio::task::spawn_blocking(move || {
            records.fork_source(&id, binding.as_ref(), status, with_turns)
        })
        .await
        .map_err(|e| GooseError::Record(e.to_string()))?
    }

    pub(crate) async fn create_fork(
        &self,
        source: &ForkSource,
        cwd: &str,
        title: &str,
        options: &TurnOptions,
    ) -> Result<ForkedConversation, AgentError> {
        let ForkRevision::Goose(Revision { native_id, .. }) = &source.revision else {
            return Err(AgentError::Failed("Unexpected Goose fork source".into()));
        };

        let options = self.accept_options(options).await.map_err(|e| match e {
            TurnRejected::Unavailable(error) => error,
            TurnRejected::Model | TurnRejected::Effort => settings::unavailable().into(),
        })?;
        let (child, turns_page) = self
            .create(Creation::Fork(native_id), cwd, &options)
            .await?;
        let mut conversation = child.conversation;
        conversation.title = Some(title.to_owned());
        Ok(ForkedConversation {
            conversation,
            turns_page,
            settings: child.settings,
        })
    }

    async fn fork_status(&self, task: &str) -> Result<ThreadStatus, GooseError> {
        if let Ok(session) = self.current(task).await
            && let Some(activity) = session.observation().await.activity
        {
            return Ok(activity);
        }
        if self.has_unobserved_writer(task).await? {
            return Err(GooseError::Unreachable(
                "The source Goose process has no known activity state".into(),
            ));
        }
        Ok(ThreadStatus::Idle)
    }
}

impl Records {
    fn fork_source(
        &self,
        id: &str,
        binding: Option<&Binding>,
        status: ThreadStatus,
        with_turns: bool,
    ) -> Result<ForkSource, GooseError> {
        let mut db = self.open()?;
        let tx = db.transaction()?;
        let native = if let Some(binding) = binding {
            Self::check_owner(&tx, binding)?;
            &binding.native_id
        } else {
            id
        };
        let (name, cwd) = tx
            .query_row(
                "SELECT name,working_dir FROM sessions WHERE id=?1",
                [native],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?
            .ok_or_else(|| GooseError::ConversationGone("Goose session no longer exists".into()))?;
        let cwd = binding.map_or(cwd.as_str(), |b| &b.cwd);
        let snapshot = Self::snapshot(
            &tx,
            id,
            native,
            cwd.to_owned(),
            None,
            if with_turns { 12 } else { 1 },
        )?;
        let mut conversation = snapshot.conversation(id, cwd, status);
        conversation.title = Some(name);
        Ok(ForkSource {
            conversation,
            settings: snapshot.settings(),
            turns_page: with_turns.then_some(snapshot.page),
            revision: ForkRevision::Goose(Revision {
                native_id: native.to_owned(),
                record: revision(&tx, native)?,
            }),
        })
    }
}

/// Second-resolution timestamps and the visible page alone miss edits to
/// older or hidden context. Hash the rows in order within this same snapshot.
fn revision(db: &Connection, native: &str) -> Result<[u8; 32], GooseError> {
    let mut digest = Sha256::new();
    for sql in [
        "SELECT json_array(name, working_dir, created_at, updated_at, provider_name,
             model_config_json, goose_mode, extension_data) FROM sessions WHERE id=?1",
        "SELECT json_array(id, role, created_timestamp, message_id, content_json, metadata_json)
             FROM messages WHERE session_id=?1 ORDER BY id",
    ] {
        let mut stmt = db.prepare(sql)?;
        let mut rows = stmt.query([native])?;
        while let Some(row) = rows.next()? {
            let text = row
                .get_ref(0)?
                .as_str()
                .map_err(|e| GooseError::Record(e.to_string()))?;
            digest.update((text.len() as u64).to_le_bytes());
            digest.update(text.as_bytes());
        }
    }
    Ok(digest.finalize().into())
}
