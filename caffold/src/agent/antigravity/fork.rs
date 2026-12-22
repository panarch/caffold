//! Use native history for the source and start the fork in its own ACP child.

use super::{
    AntigravityClient, AntigravityError, SessionStart, ThreadStatus, TurnOptions, settings,
};
use crate::agent::fork::{ForkRevision, ForkSource, ForkSourceId, ForkedConversation};
use uuid::Uuid;

pub(crate) fn fork_source_id(value: &str) -> Option<&str> {
    super::record::validate_session(value).ok().map(|()| value)
}

#[derive(Debug, PartialEq)]
pub(in crate::agent) struct Revision {
    native_id: String,
    record: [u8; 32],
}

impl AntigravityClient {
    pub(crate) async fn read_fork_source(
        &self,
        source: ForkSourceId<'_>,
        with_turns: bool,
    ) -> Result<ForkSource, AntigravityError> {
        let (native_id, cwd, status, settings) = match source {
            ForkSourceId::Task(task)
            | ForkSourceId::Native {
                owner: Some(task), ..
            } => {
                let binding = self.binding(task).await?;
                if let ForkSourceId::Native { id, .. } = source
                    && id != binding.native_id
                {
                    return Err(AntigravityError::ConversationGone(
                        "The native session is no longer bound to this Task".into(),
                    ));
                }
                let (status, settings) = self.fork_source_activity(task).await?;
                (binding.native_id, binding.cwd, status, settings)
            }
            ForkSourceId::Native { id, owner: None } => (
                id.to_owned(),
                String::new(),
                ThreadStatus::NotLoaded,
                TurnOptions::default(),
            ),
        };

        let records = self.inner.records.clone();
        let session = native_id.clone();
        let (snapshot, revision, path) = tokio::task::spawn_blocking(move || {
            let (snapshot, revision) = records.read_fork_source(&session, with_turns)?;
            Ok::<_, AntigravityError>((snapshot, revision, records.path(&session)?))
        })
        .await
        .map_err(|error| AntigravityError::Record(error.to_string()))??;

        Ok(ForkSource {
            conversation: snapshot.conversation(source.id(), &cwd, status, &path),
            turns_page: with_turns.then_some(snapshot.page),
            settings,
            revision: ForkRevision::Antigravity(Revision {
                native_id,
                record: revision,
            }),
        })
    }

    pub(crate) async fn create_fork(
        &self,
        source: &ForkSource,
        cwd: &str,
        title: &str,
        options: &TurnOptions,
    ) -> Result<ForkedConversation, AntigravityError> {
        let ForkRevision::Antigravity(Revision { native_id, .. }) = &source.revision else {
            return Err(AntigravityError::Protocol(
                "Unexpected Antigravity fork source".into(),
            ));
        };

        let task = Uuid::new_v4().to_string();
        let result = async {
            let session = self
                .open_for(
                    &task,
                    Some(cwd),
                    SessionStart::Fork { source: native_id },
                    true,
                    options.permission_mode.as_deref() == Some(settings::BYPASS),
                )
                .await?;
            let settings = self.apply_options(&session, options).await?;
            let mut conversation = self.read_conversation(&task, ThreadStatus::Idle).await?;
            conversation.title = Some(title.to_string());
            let turns_page = self.read_turns(&task, None, 8).await?;
            Ok(ForkedConversation {
                conversation,
                turns_page,
                settings,
            })
        }
        .await;
        if result.is_err()
            && let Err(error) = self.erase(&task).await
        {
            eprintln!("failed to clean up Antigravity fork {task}: {error}");
        }
        result
    }

    pub(crate) async fn owns_fork_source(
        &self,
        task: &str,
        native_id: &str,
    ) -> Result<bool, AntigravityError> {
        match self.binding(task).await {
            Ok(binding) => Ok(binding.native_id == native_id),
            Err(AntigravityError::ConversationGone(_)) => Ok(false),
            Err(error) => Err(error),
        }
    }

    async fn fork_source_activity(
        &self,
        task: &str,
    ) -> Result<(ThreadStatus, TurnOptions), AntigravityError> {
        let slot = self.inner.sessions.lock().await.get(task).cloned();
        if let Some(slot) = slot {
            let slot = slot.lock().await;
            if let Some(session) = &slot.session
                && let Some(status) = session.observation().await.activity
            {
                let options = settings::settings(
                    &session.options().await,
                    session.reviewed().await,
                    session.bypass().await,
                )?;
                return Ok((status, options));
            }
        }

        if self.has_unobserved_writer(task).await? {
            return Err(AntigravityError::Unreachable(
                "The Antigravity source has a live process whose activity is unavailable".into(),
            ));
        }
        Ok((ThreadStatus::Idle, TurnOptions::default()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::antigravity::{Binding, record::fixture};
    use crate::agent::http_mcp::new_binding_value;
    use std::fs;

    #[tokio::test]
    async fn managed_source_reads_its_bound_native_id_and_effective_directory() {
        let root = tempfile::tempdir().unwrap();
        let native_home = root.path().join("native");
        let records = native_home.join("antigravity-cli/conversations");
        fs::create_dir_all(&records).unwrap();
        let data = fixture::parse(include_str!("record/fixtures/single-turn.json"));
        let native = &data.identity.cascade;
        drop(fixture::write(&records.join(format!("{native}.db")), &data));
        let driver = AntigravityClient::at_paths(root.path(), native_home);
        let task = Uuid::new_v4().to_string();
        let cwd = root.path().join("working-copy").display().to_string();
        driver
            .inner
            .bindings
            .write(&Binding {
                version: 1,
                task_id: task.clone(),
                native_id: native.to_owned(),
                cwd: cwd.clone(),
                mcp_binding: new_binding_value(),
            })
            .unwrap();

        let source = driver
            .read_fork_source(ForkSourceId::Task(&task), false)
            .await
            .unwrap();
        assert_eq!(source.conversation.id, task);
        assert_eq!(source.conversation.cwd, cwd);
        assert_eq!(source.conversation.status, ThreadStatus::Idle);
        assert!(source.turns_page.is_none());
        assert!(
            matches!(source.revision, ForkRevision::Antigravity(Revision { native_id, .. }) if native_id == *native)
        );
    }

    #[tokio::test]
    async fn external_source_reads_saved_history_without_opening_or_claiming_it() {
        let root = tempfile::tempdir().unwrap();
        let native_home = root.path().join("native");
        let records = native_home.join("antigravity-cli/conversations");
        fs::create_dir_all(&records).unwrap();
        let data = fixture::parse(include_str!("record/fixtures/single-turn.json"));
        let native = &data.identity.cascade;
        drop(fixture::write(&records.join(format!("{native}.db")), &data));
        let driver = AntigravityClient::at_paths(root.path(), native_home);

        let source = driver
            .read_fork_source(
                ForkSourceId::Native {
                    id: native,
                    owner: None,
                },
                true,
            )
            .await
            .unwrap();
        assert_eq!(source.conversation.id, *native);
        assert_eq!(source.conversation.status, ThreadStatus::NotLoaded);
        assert!(source.conversation.cwd.is_empty());
        assert_eq!(source.turns_page.unwrap().turns.len(), 1);
        assert!(!driver.inner.data.join("bindings").exists());
        assert!(!driver.inner.data.join("runner.sock").exists());
    }
}
