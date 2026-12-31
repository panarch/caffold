use super::TaskRuntime;
use crate::{
    agent::AgentError,
    app::{
        error::ApiError,
        tasks::{bots, sessions::SessionSnapshot},
    },
    task_store::ManagedTask,
};

impl TaskRuntime {
    /// Look up a Task's directory for navigation and workspace access checks.
    /// Prefer the Bot's workspace or the Task's managed worktree. Otherwise
    /// ask the driver. Only `Ok(None)` permits using the Task's recorded cwd.
    ///
    /// For operations tied to a session snapshot, use [`managed_or_session_cwd`].
    pub(in crate::app::tasks) async fn working_directory(
        &self,
        managed: &ManagedTask,
    ) -> Result<String, AgentError> {
        if let Some(cwd) = bots::fixed_cwd(&self.task_store, self.lifecycle.as_ref(), managed)
            .await
            .map_err(|e| AgentError::Failed(e.to_string()))?
        {
            return Ok(cwd);
        }

        let store = self.task_store.clone();
        let id = managed.task_id.clone();
        let owned = tokio::task::spawn_blocking(move || store.worktree_for_task(&id))
            .await
            .map_err(|error| AgentError::Failed(error.to_string()))?
            .map_err(|error| AgentError::Failed(error.to_string()))?;
        if let Some(worktree) = owned {
            return Ok(worktree.worktree_path);
        }

        let driver = self.agent_for(managed).await?.driver();
        driver
            .working_directory(&managed.task_id)
            .await?
            .or_else(|| managed.run_by.cwd().map(str::to_owned))
            .ok_or_else(|| AgentError::Failed("The Task has no working directory.".into()))
    }
}

/// Choose the directory for uploads, prompt images and settings changes.
/// Use the fixed Bot workspace or verified worktree supplied by the caller.
/// Otherwise require the conversation's cwd from this snapshot. The Task's
/// recorded cwd can still point to the original checkout after isolation.
pub(in crate::app::tasks) fn managed_or_session_cwd(
    managed_cwd: Option<&str>,
    snapshot: Option<&SessionSnapshot>,
) -> Result<String, ApiError> {
    if let Some(cwd) = managed_cwd {
        return Ok(cwd.to_string());
    }
    snapshot
        .and_then(|snapshot| snapshot.conversation.as_ref())
        .map(|conversation| conversation.cwd.clone())
        .filter(|cwd| !cwd.is_empty())
        .ok_or_else(|| ApiError::Conflict {
            code: "task_directory_unavailable",
            message: "the task's conversation is not open, so where its agent works is unknown; \
                      reopen the task and try again"
                .to_string(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        agent::codex::CodexThreadClient,
        app::tasks::test_support::{cache_and_manage_test_thread, task_state_with_codex_client},
        fs::RootedFs,
        task_store::RunBy,
    };

    #[tokio::test]
    async fn only_general_lookup_uses_the_recorded_cwd_without_a_session() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let cwd = root.path().display().to_string();
        let task = ManagedTask::new(
            "closed",
            RunBy::Claude {
                cwd: cwd.clone(),
                config_dir: None,
            },
            None,
            None,
            None,
        );

        assert_eq!(
            state.task_runtime.working_directory(&task).await.unwrap(),
            cwd
        );
        let snapshot = state.task_sessions.snapshot(&task.task_id).await;
        assert!(matches!(
            managed_or_session_cwd(None, snapshot.as_ref()),
            Err(ApiError::Conflict {
                code: "task_directory_unavailable",
                ..
            })
        ));
    }

    #[tokio::test]
    async fn general_lookup_propagates_driver_errors_even_with_a_recorded_cwd() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let task = ManagedTask::new(
            "missing-binding",
            RunBy::Grok {
                cwd: root.path().display().to_string(),
            },
            None,
            None,
            None,
        );

        assert!(matches!(
            state.task_runtime.working_directory(&task).await,
            Err(AgentError::Failed(_))
        ));
    }

    #[tokio::test]
    async fn a_managed_directory_takes_precedence_over_the_conversation_cwd() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        cache_and_manage_test_thread(&state, "worker", root.path()).await;
        let snapshot = state.task_sessions.snapshot("worker").await;

        assert_eq!(
            managed_or_session_cwd(Some("/worktrees/one"), snapshot.as_ref()).unwrap(),
            "/worktrees/one"
        );
        assert_eq!(
            managed_or_session_cwd(None, snapshot.as_ref()).unwrap(),
            root.path().display().to_string()
        );
    }
}
