mod browser;
mod management;

use std::{fmt::Display, path::PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use uuid::Uuid;

use super::TaskRuntime;
use crate::agent::browser_tools;
use crate::agent::codex::CodexThreadClient;
use crate::agent::history::{HistoryArguments, READ_TASK_HISTORY_TOOL_NAME};
use crate::agent::http_mcp::{
    ISOLATE_CURRENT_TASK_TOOL_NAME, IsolateCurrentTaskArguments,
    READ_CURRENT_TASK_AGENT_SETTINGS_TOOL_NAME, READ_CURRENT_TASK_NAME_TOOL_NAME,
    RENAME_CURRENT_TASK_TOOL_NAME,
};
use crate::agent::notes_tools::{NotesToolCall, notes_tool_call};
use crate::agent::task_management_tools::task_management_call;
use crate::app::notes;
use crate::app::tasks::worktrees::{IsolateOutcome, inspect_ready_worktree};
use crate::task_store::{ManagedTask, ManagedWorktreeState, RunBy, TaskProvider};

impl TaskRuntime {
    pub(in crate::app::tasks) async fn execute_http_mcp_tool(
        &self,
        required_provider: Option<TaskProvider>,
        task: &str,
        tool: &str,
        arguments: JsonValue,
    ) -> Result<String, String> {
        let origin = if tool == ISOLATE_CURRENT_TASK_TOOL_NAME {
            self.continuation_origin(task)
        } else {
            None
        };
        if let Some(provider) = required_provider {
            let managed = self
                .managed_task(task)
                .await?
                .ok_or_else(|| "Caffold does not manage this Task".to_string())?;
            if managed.run_by.provider() != provider {
                return Err("This MCP endpoint belongs to another agent".into());
            }
        }
        if tool == ISOLATE_CURRENT_TASK_TOOL_NAME
            && arguments
                .get("continueWith")
                .and_then(JsonValue::as_str)
                .is_some_and(|prompt| !prompt.trim().is_empty())
        {
            // Finish the registered isolation if the MCP transport disconnects.
            let runtime = self.clone();
            let task = task.to_owned();
            return tokio::spawn(async move {
                runtime
                    .execute_task_tool(&task, ISOLATE_CURRENT_TASK_TOOL_NAME, arguments, origin)
                    .await
            })
            .await
            .map_err(|error| error.to_string())?;
        }
        self.execute_task_tool(task, tool, arguments, origin).await
    }

    #[cfg(test)]
    pub(in crate::app::tasks) async fn execute_mcp_tool(
        &self,
        thread_id: &str,
        tool: &str,
        arguments: JsonValue,
    ) -> Result<String, String> {
        self.execute_http_mcp_tool(None, thread_id, tool, arguments)
            .await
    }

    /// Run a Caffold tool for the Task named by the session. Its recorded
    /// agent handles any operation on the native session.
    async fn execute_task_tool(
        &self,
        thread_id: &str,
        tool: &str,
        arguments: JsonValue,
        origin: Option<Uuid>,
    ) -> Result<String, String> {
        if let Some(call) = browser_tools::parse(tool, &arguments) {
            return self.execute_browser_tool(thread_id, call?).await;
        }
        if let Some(call) = task_management_call(tool, &arguments) {
            return self.execute_task_management(thread_id, call?).await;
        }
        if tool == READ_TASK_HISTORY_TOOL_NAME {
            return self
                .read_task_history(thread_id, &HistoryArguments::parse(arguments)?)
                .await;
        }
        if let Some(call) = notes_tool_call(tool, &arguments) {
            return self.execute_notes_tool(thread_id, call?).await;
        }
        if tool == READ_CURRENT_TASK_NAME_TOOL_NAME {
            takes_no_arguments(tool, &arguments)?;
            return self.current_task_name(thread_id).await;
        }
        if tool == READ_CURRENT_TASK_AGENT_SETTINGS_TOOL_NAME {
            takes_no_arguments(tool, &arguments)?;
            return self.current_task_agent_settings(thread_id).await;
        }
        let tool = mcp_task_tool(tool)?;
        let Some(managed) = self.managed_task(thread_id).await? else {
            return Err(unmanaged_task_error(tool));
        };
        match &managed.run_by {
            RunBy::Codex => {
                let connection = self
                    .connection()
                    .await
                    .map_err(|error| format!("Caffold could not reach Codex: {error}"))?;
                self.execute_caffold_tool(&connection.client, &managed, tool, arguments, origin)
                    .await
            }
            RunBy::Grok { .. } => {
                self.execute_grok_tool(&managed, tool, arguments, origin)
                    .await
            }
            RunBy::Copilot { .. } => {
                self.execute_copilot_tool(&managed, tool, arguments, origin)
                    .await
            }
            RunBy::Antigravity { .. } => {
                self.execute_antigravity_tool(&managed, tool, arguments, origin)
                    .await
            }
            RunBy::Claude { .. } => Err(
                "Claude Tasks reach Caffold's tools through their own session, not this endpoint."
                    .to_string(),
            ),
        }
    }

    async fn execute_caffold_tool(
        &self,
        client: &CodexThreadClient,
        managed: &ManagedTask,
        tool: CaffoldTaskTool,
        arguments: JsonValue,
        origin: Option<Uuid>,
    ) -> Result<String, String> {
        let thread_id = managed.task_id.as_str();
        if matches!(tool, CaffoldTaskTool::RenameCurrentTask) {
            let name = RenameCurrentTaskArguments::parse(arguments)?;
            client
                .set_thread_name(thread_id, &name)
                .await
                .map_err(|error| format!("Caffold could not rename the current task: {error}"))?;
            if let Err(error) = self.persist_display_name(thread_id, &name).await {
                if let Err(rollback_error) = client
                    .set_thread_name(thread_id, &managed.display_name)
                    .await
                {
                    eprintln!(
                        "failed to roll back Codex Task rename after local projection failure: {rollback_error}"
                    );
                }
                return Err(format!(
                    "Caffold renamed Codex but could not persist the Task name: {error}"
                ));
            }
            if let Some(lifecycle) = &self.lifecycle {
                lifecycle.refresh_task_list();
            }
            return Ok(format!("Renamed the current Caffold task to `{name}`."));
        }

        let mut args = IsolateCurrentTaskArguments::parse(arguments)?;
        let include_changes = args.include_changes;
        let isolation = self
            .reserve_worktree_isolation(thread_id, origin, args.continue_with.take())
            .await?;
        let thread = client
            .read_thread(thread_id)
            .await
            .map_err(|error| format!("Caffold could not read the current task: {error}"))?;
        let task_name = thread
            .name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .or_else(|| {
                let preview = thread.preview.trim();
                (!preview.is_empty()).then_some(preview)
            })
            .unwrap_or("task")
            .to_string();
        let lifecycle = self
            .lifecycle
            .as_ref()
            .ok_or_else(|| "Caffold task lifecycle is unavailable.".to_string())?;
        let isolated = isolation
            .prepare_worktree(lifecycle, thread.cwd.into(), task_name, args)
            .await
            .map_err(|error| format!("Caffold could not isolate the current task: {error}"))?;
        let registered = isolation.prepared(&isolated);
        Ok(isolated_answer(isolated, include_changes, registered))
    }

    /// The Grok half of the same two tools.
    ///
    /// A Task's name is kept in Caffold's store and on the leader's session
    /// both, so a rename lands on both or on neither. Isolation prepares the
    /// worktree the way every agent's does; the session follows by being
    /// forked there once the turn that asked has ended, and that intent is
    /// what gets written down here.
    async fn execute_grok_tool(
        &self,
        managed: &ManagedTask,
        tool: CaffoldTaskTool,
        arguments: JsonValue,
        origin: Option<Uuid>,
    ) -> Result<String, String> {
        let thread_id = managed.task_id.as_str();
        match tool {
            CaffoldTaskTool::RenameCurrentTask => {
                let name = RenameCurrentTaskArguments::parse(arguments)?;
                self.grok
                    .rename_conversation(thread_id, &name)
                    .await
                    .map_err(|error| {
                        format!("Caffold could not rename the current task: {error}")
                    })?;
                if let Err(error) = self.persist_display_name(thread_id, &name).await {
                    if let Err(rollback_error) = self
                        .grok
                        .rename_conversation(thread_id, &managed.display_name)
                        .await
                    {
                        eprintln!(
                            "failed to roll back Grok Task rename after local projection failure: {rollback_error}"
                        );
                    }
                    return Err(format!(
                        "Caffold renamed Grok but could not persist the Task name: {error}"
                    ));
                }
                if let Some(lifecycle) = &self.lifecycle {
                    lifecycle.refresh_task_list();
                }
                Ok(format!("Renamed the current Caffold task to `{name}`."))
            }
            CaffoldTaskTool::IsolateCurrentTask => {
                let mut args = IsolateCurrentTaskArguments::parse(arguments)?;
                let include_changes = args.include_changes;
                let isolation = self
                    .reserve_worktree_isolation(thread_id, origin, args.continue_with.take())
                    .await?;
                let source = self
                    .grok
                    .working_directory(thread_id)
                    .await
                    .map_err(|error| format!("Caffold could not read the current task: {error}"))?;
                let task_name = {
                    let name = managed.display_name.trim();
                    if name.is_empty() { "task" } else { name }.to_string()
                };
                let lifecycle = self
                    .lifecycle
                    .as_ref()
                    .ok_or_else(|| "Caffold task lifecycle is unavailable.".to_string())?;
                let isolated = isolation
                    .prepare_worktree(lifecycle, source.into(), task_name, args)
                    .await
                    .map_err(|error| {
                        format!("Caffold could not isolate the current task: {error}")
                    })?;
                let worktree_path = match &isolated {
                    IsolateOutcome::AlreadyReady { worktree, .. }
                    | IsolateOutcome::Isolated { worktree, .. } => worktree.worktree_path.clone(),
                };
                self.grok
                    .plan_switch(thread_id, &worktree_path)
                    .await
                    .map_err(|error| {
                        format!(
                            "Caffold prepared the worktree at `{worktree_path}` but could not \
                             write down the move there: {error} Reopen the Task to continue in \
                             the worktree."
                        )
                    })?;
                let registered = isolation.prepared(&isolated);
                Ok(isolated_answer(isolated, include_changes, registered))
            }
        }
    }

    async fn execute_copilot_tool(
        &self,
        managed: &ManagedTask,
        tool: CaffoldTaskTool,
        arguments: JsonValue,
        origin: Option<Uuid>,
    ) -> Result<String, String> {
        let id = &managed.task_id;
        match tool {
            CaffoldTaskTool::RenameCurrentTask => {
                let name = RenameCurrentTaskArguments::parse(arguments)?;
                self.copilot
                    .rename(id, &name)
                    .await
                    .map_err(|e| e.to_string())?;
                self.persist_display_name(id, &name).await?;
                if let Some(lifecycle) = &self.lifecycle {
                    lifecycle.refresh_task_list();
                }
                Ok(format!("Renamed the current Caffold task to `{name}`."))
            }
            CaffoldTaskTool::IsolateCurrentTask => {
                let mut args = IsolateCurrentTaskArguments::parse(arguments)?;
                let include_changes = args.include_changes;
                let lifecycle = self
                    .lifecycle
                    .clone()
                    .ok_or_else(|| "Caffold Task lifecycle is unavailable".to_string())?;
                let runtime = self.clone();
                let copilot = self.copilot.clone();
                let id = id.clone();
                let title = managed.display_name.clone();
                // Finish the SDK queue handoff even if the MCP caller loses its HTTP connection.
                tokio::spawn(async move {
                    let isolation = runtime
                        .reserve_worktree_isolation(&id, origin, args.continue_with.take())
                        .await?;
                    let source = copilot
                        .working_directory(&id)
                        .await
                        .map_err(|e| e.to_string())?;
                    copilot
                        .prepare_isolation(&id)
                        .await
                        .map_err(|e| e.to_string())?;
                    let result = isolation
                        .prepare_worktree(&lifecycle, source.into(), title, args)
                        .await;
                    let destination = result.as_ref().ok().map(|result| match result {
                        IsolateOutcome::AlreadyReady { worktree, .. }
                        | IsolateOutcome::Isolated { worktree, .. } => {
                            worktree.worktree_path.clone()
                        }
                    });
                    copilot
                        .finish_isolation(&id, destination)
                        .await
                        .map_err(|e| e.to_string())?;
                    let isolated = result.map_err(|e| e.to_string())?;
                    let registered = isolation.prepared(&isolated);
                    Ok(isolated_answer(isolated, include_changes, registered))
                })
                .await
                .map_err(|e| e.to_string())?
            }
        }
    }

    async fn execute_antigravity_tool(
        &self,
        managed: &ManagedTask,
        tool: CaffoldTaskTool,
        arguments: JsonValue,
        origin: Option<Uuid>,
    ) -> Result<String, String> {
        let task = &managed.task_id;
        match tool {
            CaffoldTaskTool::RenameCurrentTask => {
                let name = RenameCurrentTaskArguments::parse(arguments)?;
                // ACP has no native rename operation. The Task display name
                // is Caffold metadata and stays with its existing owner.
                self.persist_display_name(task, &name).await?;
                if let Some(lifecycle) = &self.lifecycle {
                    lifecycle.refresh_task_list();
                }
                Ok(format!("Renamed the current Caffold task to `{name}`."))
            }
            CaffoldTaskTool::IsolateCurrentTask => {
                let mut args = IsolateCurrentTaskArguments::parse(arguments)?;
                let include_changes = args.include_changes;
                let isolation = self
                    .reserve_worktree_isolation(task, origin, args.continue_with.take())
                    .await?;
                let source = self
                    .antigravity
                    .working_directory(task)
                    .await
                    .map_err(|e| e.to_string())?;
                let lifecycle = self
                    .lifecycle
                    .as_ref()
                    .ok_or_else(|| "Caffold Task lifecycle is unavailable".to_string())?;
                let isolated = isolation
                    .prepare_worktree(lifecycle, source.into(), managed.display_name.clone(), args)
                    .await
                    .map_err(|e| e.to_string())?;
                let registered = isolation.prepared(&isolated);
                Ok(isolated_answer(isolated, include_changes, registered))
            }
        }
    }

    async fn persist_display_name(&self, thread_id: &str, name: &str) -> Result<(), String> {
        let store = self.task_store.clone();
        let thread_id = thread_id.to_string();
        let name = name.to_string();
        tokio::task::spawn_blocking(move || store.update_display_name(&thread_id, &name))
            .await
            .map_err(|error| format!("Task-store worker failed: {error}"))
            .and_then(|result| result.map_err(|error| error.to_string()))
            .and_then(|thread| {
                thread.ok_or_else(|| "renamed Task is no longer managed".to_string())
            })
            .map(|_| ())
    }

    /// The name Caffold keeps for the Task that asked. The name is Caffold's
    /// own, so every agent is answered from the same row and none is asked.
    pub(super) async fn current_task_name(&self, thread_id: &str) -> Result<String, String> {
        match self.managed_task(thread_id).await? {
            Some(managed) => Ok(managed.display_name),
            None => Err("Caffold can only read the name of a task that it manages.".to_string()),
        }
    }

    /// The agent and the settings Caffold recorded for the Task that asked,
    /// as its latest started turn left them. Like the name, they are Caffold's
    /// own record, so no agent is asked and an unreachable one changes nothing.
    pub(super) async fn current_task_agent_settings(
        &self,
        thread_id: &str,
    ) -> Result<String, String> {
        let Some(managed) = self.managed_task(thread_id).await? else {
            return Err(
                "Caffold can only read the agent settings of a task that it manages.".to_string(),
            );
        };
        serde_json::to_string(&TaskAgentSettings {
            agent: managed.run_by.provider().as_str(),
            model: managed.model,
            reasoning_effort: managed.reasoning_effort,
            speed: managed.speed,
            permission_mode: managed.permission_mode,
        })
        .map_err(|error| error.to_string())
    }

    /// Read the requested managed source, without opening its conversation.
    pub(super) async fn read_task_history(
        &self,
        caller: &str,
        arguments: &HistoryArguments,
    ) -> Result<String, String> {
        if self.managed_task(caller).await?.is_none() {
            return Err("Caffold only serves history to a Task it manages.".into());
        }
        let store = self.task_store.clone();
        let source = arguments.task_id.clone();
        let managed = tokio::task::spawn_blocking(move || store.find(&source))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "Caffold does not manage the requested source Task.".to_string())?;
        let agent = self
            .agent_for(&managed)
            .await
            .map_err(|error| error.to_string())?;
        let history = agent
            .driver()
            .read_history(arguments)
            .await
            .map_err(|error| error.to_string())?;
        serde_json::to_string(&history).map_err(|error| error.to_string())
    }

    /// Carry out a Notes tool call. Notes belong to no agent, so every agent's
    /// call is answered the same way, as long as a Task Caffold manages made it.
    pub(super) async fn execute_notes_tool(
        &self,
        thread_id: &str,
        call: NotesToolCall,
    ) -> Result<String, String> {
        let Some(managed) = self.managed_task(thread_id).await? else {
            return Err("Caffold only serves Notes to a task that it manages.".to_string());
        };
        let cwd = if call.needs_working_directory() {
            Some(self.notes_working_directory(&managed).await?)
        } else {
            None
        };
        notes::execute_tool(
            self.task_store.clone(),
            thread_id.to_string(),
            call,
            self.fs.clone(),
            cwd,
        )
        .await
    }

    /// Relative Note input follows the Task's effective cwd, while RootedFs
    /// separately owns the server-wide file access boundary.
    async fn notes_working_directory(&self, managed: &ManagedTask) -> Result<PathBuf, String> {
        let store = self.task_store.clone();
        let thread_id = managed.task_id.clone();
        let worktree = tokio::task::spawn_blocking(move || {
            let Some(worktree) = store
                .worktree_for_task(&thread_id)
                .map_err(|error| error.to_string())?
            else {
                return Ok(None);
            };
            if worktree.state != ManagedWorktreeState::Ready {
                return Err("the managed worktree is not ready".to_string());
            }
            inspect_ready_worktree(&worktree)
                .map(|checkout| Some(checkout.path))
                .map_err(|error| error.to_string())
        })
        .await
        .map_err(notes_cwd_unavailable)?
        .map_err(notes_cwd_unavailable)?;
        if let Some(path) = worktree {
            return Ok(path);
        }
        let cwd = match &managed.run_by {
            RunBy::Codex => {
                let connection = self.connection().await.map_err(notes_cwd_unavailable)?;
                connection
                    .client
                    .read_thread(&managed.task_id)
                    .await
                    .map(|thread| thread.cwd)
                    .map_err(|error| error.to_string())
            }
            RunBy::Claude { .. } => self
                .claude
                .working_directory(&managed.task_id)
                .await
                .ok_or_else(|| "the Claude session's directory is unavailable".to_string()),
            RunBy::Grok { .. } => self
                .grok
                .working_directory(&managed.task_id)
                .await
                .map_err(|error| error.to_string()),
            RunBy::Copilot { .. } => self
                .copilot
                .working_directory(&managed.task_id)
                .await
                .map_err(|e| e.to_string()),
            RunBy::Antigravity { .. } => self
                .antigravity
                .working_directory(&managed.task_id)
                .await
                .map_err(|e| e.to_string()),
        }
        .map_err(notes_cwd_unavailable)?;
        let cwd = PathBuf::from(cwd);
        tokio::task::spawn_blocking(move || {
            if cwd.is_absolute() && cwd.is_dir() {
                Ok(cwd)
            } else {
                Err(notes_cwd_unavailable(
                    "the Task directory is not an available absolute directory",
                ))
            }
        })
        .await
        .map_err(notes_cwd_unavailable)?
    }

    async fn managed_task(&self, task_id: &str) -> Result<Option<ManagedTask>, String> {
        let store = self.task_store.clone();
        let task_id = task_id.to_string();
        tokio::task::spawn_blocking(move || store.get(&task_id))
            .await
            .map_err(|error| format!("Caffold could not verify the current task: {error}"))?
            .map_err(|error| format!("Caffold could not verify the current task: {error}"))
    }
}

#[derive(Clone, Copy)]
enum CaffoldTaskTool {
    RenameCurrentTask,
    IsolateCurrentTask,
}

fn mcp_task_tool(tool: &str) -> Result<CaffoldTaskTool, String> {
    match tool {
        RENAME_CURRENT_TASK_TOOL_NAME => Ok(CaffoldTaskTool::RenameCurrentTask),
        ISOLATE_CURRENT_TASK_TOOL_NAME => Ok(CaffoldTaskTool::IsolateCurrentTask),
        _ => Err(format!("Caffold does not serve the tool `{tool}`.")),
    }
}

fn unmanaged_task_error(tool: CaffoldTaskTool) -> String {
    match tool {
        CaffoldTaskTool::RenameCurrentTask => {
            "Caffold can only rename tasks that it manages.".to_string()
        }
        CaffoldTaskTool::IsolateCurrentTask => {
            "Caffold can only isolate a task that it manages.".to_string()
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RenameCurrentTaskArguments {
    name: String,
}

impl RenameCurrentTaskArguments {
    /// The name asked for, trimmed.
    fn parse(arguments: JsonValue) -> Result<String, String> {
        let Self { name } = serde_json::from_value(arguments)
            .map_err(|_| "The new task name must be a non-empty string.".to_string())?;
        let name = name.trim();
        if name.is_empty() {
            return Err("The new task name must be a non-empty string.".to_string());
        }
        Ok(name.to_string())
    }
}

/// What the agent is told once its Task stands in a worktree.
pub(super) fn isolated_answer(
    isolated: IsolateOutcome,
    include_changes: bool,
    registered: bool,
) -> String {
    let next = if registered {
        "End this turn. Caffold will automatically submit the requested follow-up in the managed worktree."
    } else {
        "End this turn; the user's next request will continue there."
    };
    match isolated {
        IsolateOutcome::AlreadyReady { worktree, checkout } => format!(
            "The current Caffold task is already isolated on branch `{}` at `{}`. {next}",
            checkout.branch_name, worktree.worktree_path
        ),
        IsolateOutcome::Isolated {
            worktree,
            checkout,
            source_warning,
        } => {
            let warning = source_warning
                .map(|warning| format!(" The original checkout could not be switched to its default branch and remains detached: {warning}"))
                .unwrap_or_default();
            let result = if include_changes {
                format!(
                    "Moved the current Caffold task to branch `{}` at `{}` and preserved its tracked and untracked changes.",
                    checkout.branch_name, worktree.worktree_path
                )
            } else {
                format!(
                    "Prepared the current Caffold task on branch `{}` at `{}`. Source checkout changes were left in place.",
                    checkout.branch_name, worktree.worktree_path
                )
            };
            format!("{result} {next}{warning}")
        }
    }
}

/// What `read_current_task_agent_settings` answers, in the order an agent
/// reads it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskAgentSettings {
    agent: &'static str,
    model: Option<String>,
    reasoning_effort: Option<String>,
    /// `default`, or the agent's own name for the faster speed it ran at.
    speed: String,
    permission_mode: Option<String>,
}

fn takes_no_arguments(tool: &str, arguments: &JsonValue) -> Result<(), String> {
    match arguments {
        JsonValue::Null => Ok(()),
        JsonValue::Object(given) if given.is_empty() => Ok(()),
        _ => Err(format!("`{tool}` takes no arguments.")),
    }
}

fn notes_cwd_unavailable(reason: impl Display) -> String {
    format!(
        "Caffold could not determine this Task's working directory for `contentPath`: {reason}. Restore the Task directory or use an absolute path inside the server's filesystem root."
    )
}

#[cfg(test)]
mod tests {
    use std::{fs, path::Path, process::Command, sync::Arc, time::Duration};

    use serde_json::json;
    use tokio::sync::broadcast;

    use super::*;
    use crate::agent::{
        antigravity::AntigravityClient,
        claude::ClaudeClient,
        codex::{CodexThreadError, MockCodexResponse},
        copilot::CopilotClient,
        grok::GrokClient,
    };
    use crate::app::tasks::{
        events::TaskEvents, lifecycle::TaskLifecycle, routes::TaskListEvents,
        runtime::test_runtime, sessions::TaskSessions, worktrees::ManagedWorktrees,
    };
    use crate::app::terminal::TaskTerminals;
    use crate::fs::RootedFs;
    use crate::task_store::{CheckoutAnchor, ManagedWorktree, TaskStore};

    #[tokio::test]
    async fn unknown_mcp_tools_are_rejected_by_name() {
        let runtime = test_runtime(TaskStore::memory().unwrap());
        let error = runtime
            .execute_mcp_tool("thread_1", "future_tool", json!({}))
            .await
            .unwrap_err();
        assert_eq!(error, "Caffold does not serve the tool `future_tool`.");
    }

    #[tokio::test]
    async fn rename_mcp_tool_rejects_threads_outside_caffold_management() {
        let client = CodexThreadClient::mock(Vec::new());
        let runtime = test_runtime(TaskStore::memory().unwrap());

        runtime.install_test_client(1, client.clone()).await;
        let error = runtime
            .execute_mcp_tool(
                "external_thread",
                RENAME_CURRENT_TASK_TOOL_NAME,
                json!({"name":"Must not change"}),
            )
            .await
            .unwrap_err();

        assert_eq!(error, "Caffold can only rename tasks that it manages.");
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn isolate_tool_rejects_threads_outside_caffold_management() {
        let runtime = test_runtime(TaskStore::memory().unwrap());
        let client = CodexThreadClient::mock(Vec::new());

        runtime.install_test_client(1, client.clone()).await;
        let error = runtime
            .execute_mcp_tool("external_thread", ISOLATE_CURRENT_TASK_TOOL_NAME, json!({}))
            .await
            .unwrap_err();
        assert_eq!(error, "Caffold can only isolate a task that it manages.");
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn the_http_isolation_tool_keeps_claude_on_its_own_mcp_transport() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new(
                    "claude_task",
                    RunBy::Claude {
                        cwd: "/checkout".into(),
                        config_dir: None,
                    },
                    None,
                    None,
                    None,
                ),
                1_750_000_000_000,
            )
            .unwrap();
        let runtime = test_runtime(store);

        let error = runtime
            .execute_mcp_tool(
                "claude_task",
                ISOLATE_CURRENT_TASK_TOOL_NAME,
                json!({"continueWith": "Write the plan."}),
            )
            .await
            .unwrap_err();

        assert_eq!(
            error,
            "Claude Tasks reach Caffold's tools through their own session, not this endpoint."
        );
    }

    #[tokio::test]
    async fn rename_mcp_tool_rejects_an_empty_name() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let runtime = test_runtime(store);
        let client = CodexThreadClient::mock(Vec::new());
        runtime.install_test_client(1, client.clone()).await;

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                RENAME_CURRENT_TASK_TOOL_NAME,
                json!({"name":"   "}),
            )
            .await
            .unwrap_err();
        assert_eq!(error, "The new task name must be a non-empty string.");
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn rename_mcp_tool_returns_a_failed_result_when_app_server_rejects_the_name() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let runtime = test_runtime(store);
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(
            "thread/name/set",
            CodexThreadError::InvalidParams("name rejected".to_string()),
        )]);

        runtime.install_test_client(1, client.clone()).await;
        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                RENAME_CURRENT_TASK_TOOL_NAME,
                json!({"name":"Rejected name"}),
            )
            .await
            .unwrap_err();
        assert_eq!(client.mock_requests().await.len(), 1);
        assert_eq!(
            error,
            "Caffold could not rename the current task: Codex app-server rejected invalid parameters: name rejected"
        );
    }

    #[tokio::test]
    async fn rename_mcp_tool_rolls_codex_back_when_the_local_row_disappears() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        store
            .update_display_name("thread_1", "Previous stable name")
            .unwrap();
        let runtime = test_runtime(store.clone());
        let (rename, release) = MockCodexResponse::gated_ok("thread/name/set", json!({}));
        let client = CodexThreadClient::mock(vec![
            rename,
            MockCodexResponse::ok_for(
                "thread/name/set",
                json!({
                    "threadId": "thread_1",
                    "name": "Previous stable name",
                }),
                json!({}),
            ),
        ]);
        runtime.install_test_client(1, client.clone()).await;
        let request = tokio::spawn(async move {
            runtime
                .execute_mcp_tool(
                    "thread_1",
                    RENAME_CURRENT_TASK_TOOL_NAME,
                    json!({"name":"New name"}),
                )
                .await
        });
        tokio::time::timeout(Duration::from_secs(2), async {
            while client.mock_requests().await.is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("native rename started");
        assert!(store.delete("thread_1").unwrap());
        release.send(()).unwrap();
        let error = request.await.unwrap().unwrap_err();
        assert!(error.contains("could not persist the Task name"), "{error}");

        assert_eq!(
            client.mock_requests().await,
            [
                (
                    "thread/name/set".to_string(),
                    json!({"threadId": "thread_1", "name": "New name"}),
                ),
                (
                    "thread/name/set".to_string(),
                    json!({"threadId": "thread_1", "name": "Previous stable name"}),
                ),
            ]
        );
    }

    #[tokio::test]
    async fn rename_mcp_tool_updates_only_the_current_managed_task() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1_750_000_000_000,
            )
            .unwrap();
        let runtime = test_runtime(store);
        let client =
            CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/name/set", json!({}))]);

        runtime.install_test_client(1, client.clone()).await;
        let result = runtime
            .execute_mcp_tool(
                "thread_1",
                RENAME_CURRENT_TASK_TOOL_NAME,
                json!({"name": "  Whisper voice input  "}),
            )
            .await
            .unwrap();

        assert_eq!(
            client.mock_requests().await,
            [(
                "thread/name/set".to_string(),
                json!({
                    "threadId": "thread_1",
                    "name": "Whisper voice input"
                })
            )]
        );
        assert_eq!(
            result,
            "Renamed the current Caffold task to `Whisper voice input`."
        );
        assert_eq!(
            runtime
                .task_store
                .get("thread_1")
                .unwrap()
                .unwrap()
                .display_name,
            "Whisper voice input"
        );
    }

    #[tokio::test]
    async fn isolate_tool_rejects_invalid_arguments_before_reading_the_thread() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let runtime = test_runtime(store);
        let client = CodexThreadClient::mock(Vec::new());

        runtime.install_test_client(1, client.clone()).await;

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                ISOLATE_CURRENT_TASK_TOOL_NAME,
                json!({"branchName":" "}),
            )
            .await
            .unwrap_err();
        assert_eq!(
            error,
            "`branchName` must be a non-empty string when provided."
        );

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                ISOLATE_CURRENT_TASK_TOOL_NAME,
                json!({"baseRef":" "}),
            )
            .await
            .unwrap_err();
        assert_eq!(error, "`baseRef` must be a non-empty string when provided.");

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                ISOLATE_CURRENT_TASK_TOOL_NAME,
                json!({"baseRef":"main","includeChanges":true}),
            )
            .await
            .unwrap_err();
        assert_eq!(
            error,
            "`baseRef` cannot be combined with `includeChanges: true`."
        );

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                ISOLATE_CURRENT_TASK_TOOL_NAME,
                json!({"prompt":"unexpected"}),
            )
            .await
            .unwrap_err();
        assert_eq!(
            error,
            "Arguments must use optional non-empty `branchName` and `baseRef` values plus a boolean `includeChanges`."
        );

        let error = runtime
            .execute_mcp_tool(
                "thread_1",
                ISOLATE_CURRENT_TASK_TOOL_NAME,
                json!({"includeChanges":"yes"}),
            )
            .await
            .unwrap_err();
        assert_eq!(
            error,
            "Arguments must use optional non-empty `branchName` and `baseRef` values plus a boolean `includeChanges`."
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn isolate_tool_prepares_the_same_task_and_notes_follow_its_worktree() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_repository(&source);

        let fs = Arc::new(RootedFs::new(root.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new(
                    "thread_source",
                    RunBy::Codex,
                    None,
                    Some("gpt-test".to_string()),
                    Some("high".to_string()),
                ),
                1,
            )
            .unwrap();
        let sessions = TaskSessions::default();
        let events = TaskEvents::default();
        let worktrees = ManagedWorktrees::new(
            fs.clone(),
            store.clone(),
            root.path().join("managed-worktrees"),
        )
        .unwrap();
        let (claude, _runner) = ClaudeClient::mock();
        let lifecycle = TaskLifecycle::new(
            fs.clone(),
            sessions.clone(),
            TaskListEvents::new(),
            store.clone(),
            worktrees,
            claude.clone(),
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            CopilotClient::uninstalled(),
            TaskTerminals::for_tests(),
        );
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            claude,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            sessions,
            events,
            store.clone(),
            shutdown,
        )
        .with_lifecycle(lifecycle)
        .with_filesystem(fs.clone());
        let thread_read = json!({
            "thread": {
                "id": "thread_source",
                "name": "Review issue 42",
                "preview": "Source task",
                "status": { "type": "idle" },
                "cwd": source.display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 1.0,
                "turns": []
            }
        });
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", thread_read.clone()),
            MockCodexResponse::ok("thread/read", thread_read),
        ]);

        runtime.install_test_client(1, client.clone()).await;
        let result = runtime
            .execute_mcp_tool("thread_source", ISOLATE_CURRENT_TASK_TOOL_NAME, json!({}))
            .await
            .unwrap();

        let records = store.managed_worktrees().unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].task_id.as_deref(), Some("thread_source"));
        let live_branch = inspect_ready_worktree(&records[0]).unwrap().branch_name;
        assert!(live_branch.starts_with("caffold/review-issue-42-"));
        assert!(Path::new(&records[0].worktree_path).is_dir());
        let requests = client.mock_requests().await;
        assert_eq!(
            requests
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/read"]
        );
        assert_eq!(
            result,
            format!(
                "Prepared the current Caffold task on branch `{}` at `{}`. Source checkout changes were left in place. End this turn; the user's next request will continue there.",
                live_branch, records[0].worktree_path
            )
        );

        fs::write(source.join("result.md"), "old source cwd").unwrap();
        fs::write(
            Path::new(&records[0].worktree_path).join("result.md"),
            "managed worktree",
        )
        .unwrap();
        let created = runtime
            .execute_mcp_tool(
                "thread_source",
                "create_note",
                json!({"name": "Worktree", "contentPath": "result.md"}),
            )
            .await
            .unwrap();
        let created: JsonValue = serde_json::from_str(&created).unwrap();
        let note = store
            .read(|tables| tables.note(created["noteId"].as_str().unwrap()))
            .unwrap()
            .unwrap();
        assert_eq!(note.content, "managed worktree");

        let stored_before_switch = records[0].clone();
        let switched = Command::new("git")
            .arg("-C")
            .arg(&records[0].worktree_path)
            .args(["switch", "-c", "review/next"])
            .output()
            .unwrap();
        assert!(
            switched.status.success(),
            "{}",
            String::from_utf8_lossy(&switched.stderr)
        );
        let result = runtime
            .execute_mcp_tool("thread_source", ISOLATE_CURRENT_TASK_TOOL_NAME, json!({}))
            .await
            .unwrap();
        assert_eq!(
            result,
            format!(
                "The current Caffold task is already isolated on branch `review/next` at `{}`. End this turn; the user's next request will continue there.",
                records[0].worktree_path
            )
        );
        assert_eq!(
            store.worktree(&records[0].worktree_id).unwrap().unwrap(),
            stored_before_switch
        );
        fs::rename(&records[0].worktree_path, root.path().join("held-worktree")).unwrap();
        let refused = runtime
            .execute_mcp_tool(
                "thread_source",
                "create_note",
                json!({"name": "Missing worktree", "contentPath": "result.md"}),
            )
            .await
            .unwrap_err();
        assert!(refused.contains("managed worktree"), "{refused}");
        assert_eq!(
            store.read(|tables| tables.note_summaries()).unwrap().len(),
            1
        );
    }

    #[tokio::test]
    async fn copilot_rename_preserves_the_display_name_when_the_native_binding_is_missing() {
        let task_id = "65cc6a55-e138-40c9-9486-0908e302bc66";
        let store = TaskStore::memory().unwrap();
        let mut managed = ManagedTask::new(
            task_id,
            RunBy::Copilot {
                cwd: "/project".into(),
            },
            None,
            None,
            None,
        );
        managed.display_name = "Original name".into();
        store.claim(managed, 1).unwrap();
        let runtime = test_runtime(store.clone());

        let error = runtime
            .execute_http_mcp_tool(
                Some(TaskProvider::Copilot),
                task_id,
                RENAME_CURRENT_TASK_TOOL_NAME,
                json!({"name": "New name"}),
            )
            .await
            .unwrap_err();

        assert_eq!(error, "Copilot Task binding is missing.");
        assert_eq!(
            store.get(task_id).unwrap().unwrap().display_name,
            "Original name"
        );
    }

    #[tokio::test]
    async fn antigravity_rename_updates_the_display_name_without_a_native_session() {
        let task_id = "antigravity-task";
        let store = TaskStore::memory().unwrap();
        let managed = ManagedTask::new(
            task_id,
            RunBy::Antigravity {
                cwd: "/project".into(),
            },
            None,
            None,
            None,
        );
        store.claim(managed, 1).unwrap();
        let runtime = test_runtime(store.clone());

        let result = runtime
            .execute_http_mcp_tool(
                Some(TaskProvider::Antigravity),
                task_id,
                RENAME_CURRENT_TASK_TOOL_NAME,
                json!({"name": "Review"}),
            )
            .await
            .unwrap();

        assert_eq!(result, "Renamed the current Caffold task to `Review`.");
        assert_eq!(store.get(task_id).unwrap().unwrap().display_name, "Review");
    }

    #[tokio::test]
    async fn an_unmanaged_caller_cannot_read_a_managed_tasks_history() {
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("source", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let runtime = test_runtime(store);

        let error = runtime
            .execute_mcp_tool(
                "unmanaged",
                READ_TASK_HISTORY_TOOL_NAME,
                json!({"taskId": "source"}),
            )
            .await
            .unwrap_err();

        assert_eq!(error, "Caffold only serves history to a Task it manages.");
    }

    #[tokio::test]
    async fn notes_relative_paths_use_the_codex_task_cwd_and_allow_server_root_siblings() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        initialize_repository(&project);
        let cwd = project.join("backend");
        fs::create_dir(&cwd).unwrap();
        fs::write(project.join("result.md"), "wrong Git root").unwrap();
        fs::write(cwd.join("result.md"), "Task cwd").unwrap();
        fs::write(root.path().join("shared.md"), "server sibling").unwrap();
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("notes-codex", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let thread = json!({"thread": {"id": "notes-codex", "preview": "Notes", "status": {"type": "idle"}, "cwd": cwd, "createdAt": 1.0, "updatedAt": 1.0, "turns": []}});
        let mut missing_cwd = thread.clone();
        missing_cwd["thread"]["cwd"] = json!(root.path().join("missing-directory"));
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", thread.clone()),
            MockCodexResponse::ok("thread/read", thread),
            MockCodexResponse::ok("thread/read", missing_cwd),
        ]);
        let runtime = test_runtime(store.clone())
            .with_filesystem(Arc::new(RootedFs::new(root.path()).unwrap()));
        runtime.install_test_client(1, client.clone()).await;
        for (path, expected) in [
            ("result.md", "Task cwd"),
            ("../../shared.md", "server sibling"),
        ] {
            let answer = runtime
                .execute_mcp_tool(
                    "notes-codex",
                    "create_note",
                    json!({"name": "Result", "contentPath": path}),
                )
                .await
                .unwrap();
            let answer: JsonValue = serde_json::from_str(&answer).unwrap();
            let note = store
                .read(|tables| tables.note(answer["noteId"].as_str().unwrap()))
                .unwrap()
                .unwrap();
            assert_eq!(note.content, expected);
        }
        let refused = runtime
            .execute_mcp_tool(
                "notes-codex",
                "create_note",
                json!({"name": "Unavailable cwd", "contentPath": "shared.md"}),
            )
            .await
            .unwrap_err();
        assert!(refused.contains("working directory"), "{refused}");
        assert_eq!(
            store.read(|tables| tables.note_summaries()).unwrap().len(),
            2
        );
        assert_eq!(client.mock_requests().await.len(), 3);
    }

    #[tokio::test]
    async fn notes_refuse_an_unknown_relative_cwd_but_absolute_input_needs_no_session() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("result.md");
        fs::write(&file, "absolute file").unwrap();
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new(
                    "notes-claude",
                    RunBy::Claude {
                        cwd: root.path().display().to_string(),
                        config_dir: None,
                    },
                    None,
                    None,
                    None,
                ),
                1,
            )
            .unwrap();
        let runtime = test_runtime(store.clone())
            .with_filesystem(Arc::new(RootedFs::new(root.path()).unwrap()));
        let error = runtime
            .execute_mcp_tool(
                "notes-claude",
                "create_note",
                json!({"name": "Relative", "contentPath": "result.md"}),
            )
            .await
            .unwrap_err();
        assert!(error.contains("working directory"), "{error}");
        assert!(
            store
                .read(|tables| tables.note_summaries())
                .unwrap()
                .is_empty()
        );
        store
            .create_worktree(ManagedWorktree {
                worktree_id: "not-ready".to_string(),
                task_id: Some("notes-claude".to_string()),
                repository_git_dir: root.path().join(".git").display().to_string(),
                worktree_path: root.path().join("worktree").display().to_string(),
                state: ManagedWorktreeState::Creating,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "feat/notes".to_string(),
                    head_sha: "fixture-head".to_string(),
                }),
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();
        let refused = runtime
            .execute_mcp_tool(
                "notes-claude",
                "create_note",
                json!({"name": "Not ready", "contentPath": "result.md"}),
            )
            .await
            .unwrap_err();
        assert!(
            refused.contains("managed worktree is not ready"),
            "{refused}"
        );
        runtime
            .execute_mcp_tool(
                "notes-claude",
                "create_note",
                json!({"name": "Absolute", "contentPath": file}),
            )
            .await
            .unwrap();
        assert_eq!(
            store.read(|tables| tables.note_summaries()).unwrap().len(),
            1
        );
    }

    #[test]
    fn isolate_tool_defaults_change_transfer_to_false_and_accepts_selected_base() {
        let default = serde_json::from_value::<IsolateCurrentTaskArguments>(json!({})).unwrap();
        assert!(!default.include_changes);
        assert!(default.base_ref.is_none());
        let explicit = serde_json::from_value::<IsolateCurrentTaskArguments>(
            json!({ "baseRef": "origin/release", "includeChanges": false }),
        )
        .unwrap();
        assert_eq!(explicit.base_ref.as_deref(), Some("origin/release"));
        assert!(!explicit.include_changes);
    }

    fn initialize_repository(path: &Path) {
        fs::create_dir(path).unwrap();
        for arguments in [
            &["init"][..],
            &["config", "user.email", "test@example.com"],
            &["config", "user.name", "Caffold Test"],
        ] {
            let output = Command::new("git")
                .arg("-C")
                .arg(path)
                .args(arguments)
                .output()
                .unwrap();
            assert!(output.status.success());
        }
        fs::write(path.join("README.md"), "initial\n").unwrap();
        for arguments in [&["add", "README.md"][..], &["commit", "-m", "Initial"]] {
            let output = Command::new("git")
                .arg("-C")
                .arg(path)
                .args(arguments)
                .output()
                .unwrap();
            assert!(output.status.success());
        }
    }
}
