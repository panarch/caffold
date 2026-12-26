//! Ordinary Task archive and restore shared by the browser and Bot tools.
use super::{
    ActiveTaskTopPlacement, TaskLifecycle, now_ms, task_store_worker_error, worktree_api_error,
};
use crate::agent::{AgentError, Conversation, Driver, ThreadStatus};
use crate::app::error::ApiError;
use crate::app::tasks::{
    TaskRuntime,
    active_list::{ActiveTask, isolates_task},
    archived::ArchivedTaskRecord,
    bots,
    presence::{active_record, archived_record, moved_refusal},
    projection::{apply_managed_task_metadata, conversation_from_row, managed_task_record},
    worktrees::{ArchiveOutcome, RestoreOutcome},
};
use crate::task_store::ManagedTask;

impl TaskLifecycle {
    pub(in crate::app::tasks) async fn archive_task(
        &self,
        runtime: &TaskRuntime,
        task_id: &str,
    ) -> Result<ArchivedTaskRecord, ApiError> {
        bots::require_regular(&self.store, task_id).await?;
        active_record(&self.store, task_id).await?;

        let _mutation = self.sessions.reserve_mutation(task_id).await;
        let managed = active_record(&self.store, task_id).await?;
        self.preflight_archive_worktree(task_id.to_owned()).await?;

        let driver = match runtime
            .resolve_task_agent(&managed)
            .await
            .map_err(ApiError::Internal)?
        {
            Ok(agent) => Some(agent.driver()),
            Err(error) => {
                eprintln!(
                    "failed to acquire the provider while archiving Task {task_id}; continuing with Caffold archive: {error}"
                );
                None
            }
        };

        let task = match &driver {
            Some(driver) => match driver.describe(&managed.task_id).await {
                Ok(described) => {
                    let active = described.as_ref().is_some_and(blocks_archive);
                    let task = ArchivedTaskRecord::described(
                        &self.fs,
                        &self.store,
                        driver,
                        &managed,
                        described,
                    )
                    .await?;
                    if active {
                        return Err(ApiError::BadRequest {
                            code: "task_active",
                            message: "active tasks cannot be archived".to_string(),
                        });
                    }
                    Some(task)
                }
                Err(error) => {
                    eprintln!(
                        "failed to describe the provider conversation while archiving Task {task_id}; continuing with Caffold archive: {error}"
                    );
                    None
                }
            },
            None => None,
        };

        self.preflight_archive_worktree(task_id.to_owned()).await?;
        self.close_terminal(task_id);
        let provider_archived = archive_provider(driver.as_ref(), task_id).await?;
        let worktree = match self.archive_worktree(task_id.to_owned()).await {
            Ok(worktree) => worktree,
            Err(error) => {
                rollback_provider_archive(driver.as_ref(), task_id, provider_archived).await;
                return Err(error);
            }
        };
        let archived = match self.archive_record(task_id).await {
            Ok(Some(archived)) => archived,
            Ok(None) => {
                self.rollback_task_archive(driver.as_ref(), task_id, provider_archived, &worktree)
                    .await;
                return Err(moved_refusal(&self.store, task_id).await);
            }
            Err(error) => {
                self.rollback_task_archive(driver.as_ref(), task_id, provider_archived, &worktree)
                    .await;
                return Err(error);
            }
        };

        self.sessions.forget_thread(task_id).await;
        self.notify_task_removed(runtime, task_id, "archived").await;
        Ok(task.unwrap_or_else(|| ArchivedTaskRecord::unavailable(&archived)))
    }

    pub(in crate::app::tasks) async fn restore_task(
        &self,
        runtime: &TaskRuntime,
        task_id: &str,
    ) -> Result<(ActiveTask, ActiveTaskTopPlacement), ApiError> {
        bots::require_regular(&self.store, task_id).await?;
        let _mutation = self.sessions.reserve_mutation(task_id).await;
        let archived = archived_record(&self.store, task_id).await?;
        let ready = self
            .worktrees
            .preflight_restore(task_id.to_owned())
            .await
            .map_err(worktree_api_error)?;

        let agent = runtime.agent_for(&archived).await?;
        let driver = agent.driver();
        let (restored, took_it_back_out) = driver
            .restore_conversation(task_id, ready.is_some())
            .await?;
        let worktree = if let Some(record) = ready {
            RestoreOutcome::AlreadyReady(record)
        } else {
            match self.restore_worktree(task_id.to_owned()).await {
                Ok(worktree) => worktree,
                Err(error) => {
                    rollback_restored_conversation(&driver, task_id, took_it_back_out).await;
                    return Err(error);
                }
            }
        };

        let described = match restored {
            Some(conversation) => {
                self.sessions
                    .observe_thread_metadata(conversation.clone())
                    .await;
                Some(conversation)
            }
            None => driver.describe(task_id).await?,
        };
        let mut task = match described {
            Some(conversation) => {
                if conversation.id != task_id {
                    return Err(AgentError::Failed(format!(
                        "The agent returned a different conversation while restoring Task {task_id}."
                    )).into());
                }
                managed_task_record(&self.fs, &self.store, conversation)?
            }
            None => {
                // A dormant session can have a retained transcript and no live observation.
                if !driver.conversation_exists(task_id).await? {
                    return Err(AgentError::ConversationGone(format!(
                        "the agent no longer has conversation {task_id}"
                    ))
                    .into());
                }
                managed_task_record(&self.fs, &self.store, conversation_from_row(&archived)?)?
            }
        };
        apply_managed_task_metadata(&mut task, &archived);

        if let RestoreOutcome::AlreadyReady(expected) = &worktree {
            let current = self
                .worktrees
                .preflight_restore(task_id.to_owned())
                .await
                .map_err(worktree_api_error)?;
            if current.as_ref() != Some(expected) {
                return Err(ApiError::Conflict {
                    code: "managed_worktree_ownership_changed",
                    message: "The managed worktree changed during restore.".into(),
                });
            }
        }

        let placement = match self.restore_active_task(&task).await {
            Ok(Some(placement)) => placement,
            Ok(None) => {
                self.rollback_task_restore(&driver, task_id, took_it_back_out, &worktree)
                    .await;
                return Err(moved_refusal(&self.store, task_id).await);
            }
            Err(error) => {
                self.rollback_task_restore(&driver, task_id, took_it_back_out, &worktree)
                    .await;
                return Err(error);
            }
        };

        let isolated = match &worktree {
            RestoreOutcome::NotManaged => false,
            RestoreOutcome::Restored(record) | RestoreOutcome::AlreadyReady(record) => {
                isolates_task(record)
            }
        };
        let task = ActiveTask::of(&task, isolated);
        self.list_events.place(task.clone(), placement.clone());
        // Restoring picks the Section again, so the one it was in may be empty.
        self.list_events.refresh();
        Ok((task, placement))
    }

    pub(in crate::app::tasks) async fn archive_record(
        &self,
        task_id: &str,
    ) -> Result<Option<ManagedTask>, ApiError> {
        let store = self.store.clone();
        let task_id = task_id.to_string();
        tokio::task::spawn_blocking(move || {
            store.transaction(|tables| {
                let archived = tables.archive_managed_task(&task_id, now_ms())?;
                if archived.is_some() {
                    tables.remove_task_subscriptions(&task_id)?;
                }
                Ok(archived)
            })
        })
        .await
        .map_err(task_store_worker_error)?
        .map_err(|error| ApiError::Internal(error.to_string()))
    }

    pub(in crate::app::tasks) async fn notify_task_removed(
        &self,
        runtime: &TaskRuntime,
        task_id: &str,
        reason: &'static str,
    ) {
        if let Some(browser) = &runtime.browser {
            browser.retire(task_id).await;
        }

        runtime.forget_worktree_continuation(task_id);
        self.list_events.remove(task_id, reason);
    }

    async fn rollback_task_archive(
        &self,
        driver: Option<&Driver>,
        task_id: &str,
        provider_archived: bool,
        worktree: &ArchiveOutcome,
    ) {
        rollback_provider_archive(driver, task_id, provider_archived).await;
        self.rollback_archived_worktree(task_id, worktree).await;
    }

    async fn rollback_task_restore(
        &self,
        driver: &Driver,
        task_id: &str,
        took_it_back_out: bool,
        worktree: &RestoreOutcome,
    ) {
        rollback_restored_conversation(driver, task_id, took_it_back_out).await;
        self.rollback_restored_worktree(task_id, worktree).await;
    }
}

pub(in crate::app::tasks) fn blocks_archive(conversation: &Conversation) -> bool {
    matches!(conversation.status, ThreadStatus::Active { .. })
        || conversation.background_work.blocks_archive()
}

async fn archive_provider(driver: Option<&Driver>, task_id: &str) -> Result<bool, ApiError> {
    let Some(driver) = driver else {
        return Ok(false);
    };
    match driver.archive_conversation(task_id).await {
        Ok(()) => Ok(true),
        Err(error) if driver.requires_confirmed_archive() => Err(error.into()),
        Err(error) => {
            eprintln!(
                "failed to archive the provider conversation for Task {task_id}; continuing with Caffold archive: {error}"
            );
            Ok(false)
        }
    }
}

async fn rollback_provider_archive(
    driver: Option<&Driver>,
    task_id: &str,
    provider_archived: bool,
) {
    if !provider_archived {
        return;
    }
    let Some(driver) = driver else {
        return;
    };
    if let Err(error) = driver.restore_conversation(task_id, false).await {
        eprintln!("failed to take a conversation back out while rolling back archive: {error}");
    }
}

/// Put back a conversation a restore took out, and leave alone one it did not.
///
/// Only an agent that has an archive of its own took anything out. For one that
/// has none the restore did nothing to the agent, and undoing it by closing the
/// session would end a process the restore never started — a destructive undo
/// of something inert.
async fn rollback_restored_conversation(driver: &Driver, task_id: &str, took_it_back_out: bool) {
    if !took_it_back_out {
        return;
    }
    if let Err(error) = driver.archive_conversation(task_id).await {
        eprintln!("failed to put a conversation back while rolling back restore: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::codex::{CodexThreadClient, CodexThreadError, MockCodexResponse};
    use crate::app::tasks::test_support::task_thread_list;
    use serde_json::json;

    #[tokio::test]
    async fn provider_rollback_runs_only_after_provider_archive_succeeds() {
        let thread_id = "thread-provider-archive-rollback";
        let failed_client = CodexThreadClient::mock(vec![MockCodexResponse::error(
            "thread/archive",
            CodexThreadError::ProcessUnavailable,
        )]);
        let failed_driver = failed_client.driver();

        let provider_archived = archive_provider(Some(&failed_driver), thread_id)
            .await
            .unwrap();
        rollback_provider_archive(Some(&failed_driver), thread_id, provider_archived).await;

        assert!(!provider_archived);
        assert_eq!(
            failed_client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/archive"],
            "a failed provider archive has nothing to unarchive"
        );

        let root = tempfile::tempdir().unwrap();
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let successful_client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/archive", json!({})),
            MockCodexResponse::ok("thread/unarchive", json!({ "thread": thread })),
        ]);
        let successful_driver = successful_client.driver();

        let provider_archived = archive_provider(Some(&successful_driver), thread_id)
            .await
            .unwrap();
        rollback_provider_archive(Some(&successful_driver), thread_id, provider_archived).await;

        assert!(provider_archived);
        assert_eq!(
            successful_client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, _)| method)
                .collect::<Vec<_>>(),
            ["thread/archive", "thread/unarchive"]
        );
    }
}
