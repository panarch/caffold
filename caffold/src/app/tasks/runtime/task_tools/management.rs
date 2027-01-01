//! Operations one active Caffold Task may perform on another on this host.

mod lookup;
mod requests;

use crate::agent::driver::AgentInstallation;
use crate::agent::task_management_tools::{
    AgentOptionsTarget, ConversationTarget, CreateTaskTarget, MembershipAction, TaskManagementCall,
    TaskTurnSelection,
};
use crate::agent::{NORMAL_SPEED, TurnOptions};
use crate::app::error::ApiError;
use crate::app::tasks::{board, bot_path, bots, task_path};
use crate::app::tasks::{
    lifecycle::{BotWorkspace, CreateTask},
    presence::active_record,
    runtime::TaskRuntime,
};
use crate::fs::RootedFs;
use crate::task_store::{
    ComposerSettings, ManagedSection, ManagedTask, SectionComposerSettings, TaskProvider,
};
use serde_json::{Value, json};
use std::{path::Path, sync::Arc};

impl TaskRuntime {
    pub(in crate::app::tasks::runtime) async fn execute_task_management(
        &self,
        caller: &str,
        call: TaskManagementCall,
    ) -> Result<String, String> {
        let managed = active_record(&self.task_store, caller)
            .await
            .map_err(tool_error)?;
        let answer = match call {
            TaskManagementCall::Board(command) => {
                let events = self
                    .lifecycle
                    .as_ref()
                    .ok_or("Task lifecycle unavailable.")?
                    .board_events();
                return board::execute(
                    self,
                    &self.sessions,
                    self.task_store.clone(),
                    events,
                    caller.to_owned(),
                    command,
                )
                .await
                .map(|v| v.to_string());
            }
            TaskManagementCall::Schedule(command) => {
                let schedules = self
                    .lifecycle
                    .as_ref()
                    .ok_or("Task lifecycle unavailable.")?
                    .schedules();
                return schedules
                    .execute(caller.to_owned(), command)
                    .await
                    .map(|v| v.to_string());
            }
            TaskManagementCall::ListSections => self.management_sections().await,
            TaskManagementCall::ListTasks {
                section_id,
                query,
                subscribed_only,
            } => {
                let subscriber = if let Some(only) = subscribed_only {
                    let bot = bots::bot_id(&self.task_store, caller)
                        .await
                        .map_err(tool_error)?
                        .ok_or("Only bots can use subscribedOnly.")?;
                    only.then_some(bot)
                } else {
                    None
                };
                self.management_tasks(section_id, query, subscriber).await
            }
            TaskManagementCall::ListWorkspaces => {
                let store = self.task_store.clone();
                let workspaces =
                    tokio::task::spawn_blocking(move || store.read(|t| t.workspaces()))
                        .await
                        .map_err(|e| e.to_string())?
                        .map_err(|e| tool_error(internal(e)))?;

                let rows = workspaces
                    .into_iter()
                    .map(|w| {
                        json!({
                            "workspaceId": w.workspace_id,
                            "name": w.name,
                        })
                    })
                    .collect::<Vec<_>>();

                Ok(json!({"workspaces": rows}))
            }
            TaskManagementCall::RenameWorkspace { workspace_id, name } => {
                let events = self
                    .lifecycle
                    .as_ref()
                    .ok_or("Task lifecycle unavailable.")?
                    .board_events();

                bots::rename(self.task_store.clone(), events, workspace_id.clone(), &name)
                    .await
                    .map(|()| json!({ "workspaceId": workspace_id, "name": name }))
            }
            TaskManagementCall::ListBots { query } => self.management_bots(query).await,
            TaskManagementCall::GetTask { task_id } => {
                if task_id.is_none()
                    && bots::is_bot(&self.task_store, caller)
                        .await
                        .map_err(tool_error)?
                {
                    return Err("get_task requires the ID of a regular Task.".into());
                }
                self.management_task(task_id.as_deref().unwrap_or(caller))
                    .await
            }
            TaskManagementCall::ListAgentOptions {
                provider,
                model,
                target,
            } => {
                self.management_agent_options(&managed, provider.as_deref(), model, target)
                    .await
            }
            TaskManagementCall::CreateTask {
                target,
                title,
                provider,
                selection,
            } => {
                let runtime = self.clone();
                tokio::spawn(async move {
                    runtime
                        .management_create(managed, target, title, provider, selection)
                        .await
                })
                .await
                .map_err(|e| e.to_string())?
            }
            TaskManagementCall::CreateBot {
                workspace_id,
                title_source,
                provider,
                selection,
            } => {
                let runtime = self.clone();
                tokio::spawn(async move {
                    let lifecycle = runtime
                        .lifecycle
                        .as_ref()
                        .ok_or_else(|| internal("Task lifecycle unavailable."))?;

                    let (id, source) = match workspace_id {
                        Some(id) => (id, None),
                        None => {
                            let store = runtime.task_store.clone();
                            let owner = tokio::task::spawn_blocking(move || {
                                store.read(|t| t.bot_for_task(&managed.task_id))
                            })
                            .await
                            .map_err(internal)?
                            .map_err(internal)?
                            .ok_or_else(bots::unavailable)?;
                            (owner.workspace_id, Some(owner.bot_id))
                        }
                    };

                    let created = lifecycle
                        .create_bot(
                            &runtime,
                            provider.as_deref(),
                            title_source,
                            TurnOptions {
                                model: selection.model,
                                effort: selection.effort,
                                speed: selection.speed.unwrap_or_else(|| NORMAL_SPEED.into()),
                                permission_mode: selection.permission_mode,
                            },
                            BotWorkspace::Existing { id, source },
                        )
                        .await?;

                    Ok(json!({
                        "botId": created.bot_id,
                        "workspaceId": created.workspace_id,
                        "botPath": bot_path(&created.bot_id),
                        "name": created.task.display_name,
                        "agentSettings": agent_settings(&created.task),
                    }))
                })
                .await
                .map_err(|e| e.to_string())?
            }
            TaskManagementCall::UpdateAgentSettings { target, change } => {
                let runtime = self.clone();
                tokio::spawn(async move {
                    let (task, bot) = match target {
                        ConversationTarget::Task(id) => {
                            bots::require_regular(&runtime.task_store, &id).await?;
                            (id, None)
                        }
                        ConversationTarget::Bot(id) => {
                            (bots::task_id(&runtime.task_store, &id).await?, Some(id))
                        }
                    };
                    let recipient = runtime.reserve_setting(&task, bot.as_deref()).await?;
                    let (revision, settings) = runtime.apply_setting(recipient, change).await?;

                    let mut response = match bot {
                        Some(id) => json!({"botId": id, "botPath": bot_path(&id)}),
                        None => json!({"taskId": task, "taskPath": task_path(&task)}),
                    };
                    response["revision"] = json!(revision);
                    response["appliedSettings"] = json!(settings);
                    Ok(response)
                })
                .await
                .map_err(|e| e.to_string())?
            }
            TaskManagementCall::SendTaskPrompt(prompt) => {
                let runtime = self.clone();
                // Losing the MCP connection cannot retract a command already sent to a driver.
                return tokio::spawn(async move {
                    runtime.submit_task_request(managed.task_id, prompt).await
                })
                .await
                .map_err(|e| e.to_string())?
                .map(|v| v.to_string());
            }
            TaskManagementCall::NotifyUser { message } => {
                let push = self.push.as_ref().ok_or("Web Push is unavailable.")?;
                let queued = push.notify_user(&managed.task_id, message)?;
                Ok(json!({"queued": queued}))
            }
            TaskManagementCall::SetSubscription {
                task_id,
                subscribed,
            } => {
                let lifecycle = self
                    .lifecycle
                    .as_ref()
                    .ok_or("Task lifecycle unavailable.")?;
                lifecycle
                    .set_task_subscription(caller.to_owned(), task_id.clone(), subscribed)
                    .await
                    .map_err(tool_error)?;
                Ok(json!({"taskId":task_id,"subscribed":subscribed}))
            }
            TaskManagementCall::ChangeMembership { action, task_id } => {
                if !bots::is_bot(&self.task_store, caller)
                    .await
                    .map_err(tool_error)?
                {
                    return Err("Only bots can archive or restore Tasks.".into());
                }
                let runtime = self.clone();
                // Complete the provider and worktree changes even if the caller disconnects.
                tokio::spawn(async move {
                    let lifecycle = runtime
                        .lifecycle
                        .as_ref()
                        .ok_or_else(|| internal("Task lifecycle unavailable."))?;
                    match action {
                        MembershipAction::Archive => {
                            lifecycle.archive_task(&runtime, &task_id).await?;
                            Ok(json!({"taskId": task_id, "archived": true}))
                        }
                        MembershipAction::Restore => {
                            lifecycle.restore_task(&runtime, &task_id).await?;
                            Ok(json!({"taskId": task_id, "archived": false}))
                        }
                    }
                })
                .await
                .map_err(|error| error.to_string())?
            }
        };
        answer.map(|v| v.to_string()).map_err(tool_error)
    }

    fn management_fs(&self) -> Result<Arc<RootedFs>, ApiError> {
        self.fs
            .clone()
            .ok_or_else(|| ApiError::Internal("Task filesystem unavailable.".into()))
    }

    async fn management_agent_options(
        &self,
        caller: &ManagedTask,
        provider: Option<&str>,
        model: Option<String>,
        target: Option<AgentOptionsTarget>,
    ) -> Result<Value, ApiError> {
        if provider.is_none() && model.is_none() && target.is_none() {
            let agents = self.agent_installations().await.agents.into_iter().map(|entry| json!({
                "provider":entry.provider,"name":entry.name,"installed":entry.installation != AgentInstallation::NotInstalled
            })).collect::<Vec<_>>();
            return Ok(json!({"agents":agents}));
        }

        let provider = provider.map(parse_provider).transpose()?;
        let (provider, saved_model, cwd, task_id) = match target {
            Some(AgentOptionsTarget::Section(id)) => {
                let section = self.management_section(id).await?;
                let settings = section_agent_settings(Some(&section), caller, provider);
                (
                    settings.provider,
                    settings.settings.model,
                    self.section_directory(&section),
                    None,
                )
            }
            Some(AgentOptionsTarget::Task(id)) => {
                bots::require_regular(&self.task_store, &id).await?;
                let task = active_record(&self.task_store, &id).await?;
                let owner = task.run_by.provider();
                if provider.is_some_and(|requested| requested != owner) {
                    return Err(ApiError::BadRequest {
                        code: "unsupported_agent_option",
                        message: format!("This Task uses {}.", owner.as_str()),
                    });
                }
                let cwd = self.task_permission_directory(&task).await;
                (owner, task.model, cwd, Some(id))
            }
            None => {
                let owner = caller.run_by.provider();
                let provider = provider.unwrap_or(owner);
                let saved_model = if provider == owner {
                    caller.model.clone()
                } else {
                    None
                };
                (
                    provider,
                    saved_model,
                    self.task_permission_directory(caller).await,
                    (provider == owner).then(|| caller.task_id.clone()),
                )
            }
        };

        let mut offered = self.agent_models_for(provider, task_id.as_deref()).await;
        let model = model.or(saved_model).or_else(|| {
            offered
                .models
                .iter()
                .find(|entry| entry.model.is_default)
                .map(|entry| entry.model.model.clone())
        });

        // MCP callers can request the levels for one entry without waiting on
        // the rest of the catalog. Keep the list usable if that lookup fails.
        let mut effort_error = None;
        if let Some(id) = model.as_deref()
            && let Some(entry) = offered
                .models
                .iter_mut()
                .find(|entry| entry.model.model == id)
            && entry.model.reasoning.is_deferred()
        {
            match self
                .agent_reasoning_for(provider, task_id.as_deref(), id)
                .await
            {
                Ok(levels) => entry.model.reasoning = levels,
                Err(error) => effort_error = Some(error.into_error_body().message),
            }
        }

        let permissions = match cwd {
            Ok(cwd) => {
                self.agent_permissions_for(provider, &cwd, model.as_deref(), task_id.as_deref())
                    .await
            }
            Err(error) => Err(error),
        };

        let mut answer = json!({
            "provider": provider, "installed": offered.installed,
            "unavailable": offered.unavailable, "models": offered.models, "permissionModel": model,
        });
        if let Some(message) = effort_error {
            answer["effortsUnavailable"] = json!(message);
        }
        match permissions {
            Ok(modes) => answer["permissionModes"] = json!(modes),
            Err(error) => {
                answer["permissionModesUnavailable"] = json!(error.into_error_body().message);
            }
        }
        Ok(answer)
    }

    async fn task_permission_directory(&self, task: &ManagedTask) -> Result<String, ApiError> {
        let cwd = self.working_directory(task).await?;
        let fs = self.management_fs()?;
        let logical = fs.logical_path_for_absolute(Path::new(&cwd))?;
        Ok(fs.absolute_directory_path(&logical)?.display().to_string())
    }

    async fn management_create(
        &self,
        caller: ManagedTask,
        target: CreateTaskTarget,
        title: Option<String>,
        provider: Option<String>,
        selection: TaskTurnSelection,
    ) -> Result<Value, ApiError> {
        let provider = provider.as_deref().map(parse_provider).transpose()?;
        let lifecycle = self
            .lifecycle
            .as_ref()
            .ok_or_else(|| internal("Task lifecycle unavailable."))?;
        let (cwd, section) = match target {
            CreateTaskTarget::Section(id) => {
                let section = self.management_section(id).await?;
                (self.section_directory(&section)?, Some(section))
            }
            CreateTaskTarget::Directory(path) => {
                let cwd = self.requested_directory(&path)?;
                let section = lifecycle.section_for_directory(&cwd).await?;
                (cwd, section)
            }
        };

        let SectionComposerSettings { provider, settings } =
            section_agent_settings(section.as_ref(), &caller, provider);
        let agent = self.new_task_agent(provider, &cwd).await?;
        let options = selection.turn_options(settings, &agent).await?;

        let request = CreateTask {
            cwd,
            title,
            title_source: String::new(),
            turn_options: options,
        };
        let created = match section {
            Some(section) => {
                lifecycle
                    .create_task_in_section(&agent, request, section)
                    .await?
            }
            None => lifecycle.create_task(&agent, request).await?,
        };

        let task = &created.task.task_id;
        let row = active_record(&self.task_store, task).await?;
        Ok(json!({
            "taskId": task,
            "sectionId": created.placement.section.id,
            "title": created.task.title,
            "taskPath": task_path(task),
            "agentSettings": agent_settings(&row),
        }))
    }

    async fn management_section(&self, section_id: String) -> Result<ManagedSection, ApiError> {
        let store = self.task_store.clone();
        tokio::task::spawn_blocking(move || {
            store.read(|tables| tables.managed_section(&section_id))
        })
        .await
        .map_err(internal)?
        .map_err(internal)?
        .ok_or_else(unknown_section)
    }

    fn section_directory(&self, section: &ManagedSection) -> Result<String, ApiError> {
        Ok(self
            .management_fs()?
            .absolute_directory_path(&section.logical_path)?
            .display()
            .to_string())
    }

    fn requested_directory(&self, path: &str) -> Result<String, ApiError> {
        let directory = Path::new(path);
        if !directory.is_absolute() || !directory.is_dir() {
            return Err(ApiError::BadRequest {
                code: "invalid_task_cwd",
                message: format!("cwd must be the absolute path of an existing directory: {path}"),
            });
        }
        let fs = self.management_fs()?;
        let logical = fs.logical_path_for_absolute(directory)?;
        Ok(fs.absolute_directory_path(&logical)?.display().to_string())
    }
}

fn section_agent_settings(
    section: Option<&ManagedSection>,
    caller: &ManagedTask,
    provider: Option<TaskProvider>,
) -> SectionComposerSettings {
    let last = section.and_then(|section| section.last_composer_settings.as_ref());
    let provider = provider.unwrap_or_else(|| {
        last.map(|last| last.provider)
            .unwrap_or(caller.run_by.provider())
    });
    let settings = match last {
        Some(last) if last.provider == provider => last.settings.clone(),
        None if caller.run_by.provider() == provider => ComposerSettings {
            model: caller.model.clone(),
            ..Default::default()
        },
        _ => ComposerSettings::default(),
    };
    SectionComposerSettings { provider, settings }
}

fn parse_provider(name: &str) -> Result<TaskProvider, ApiError> {
    TaskProvider::from_name(name).ok_or_else(|| ApiError::BadRequest {
        code: "unsupported_agent_option",
        message: format!("Unsupported provider: {name}"),
    })
}

fn unknown_section() -> ApiError {
    ApiError::NotFound {
        code: "section_not_found",
        message: "Caffold has no registered Section with this ID.".into(),
    }
}

fn agent_settings(task: &ManagedTask) -> Value {
    json!({
        "provider": task.run_by.provider(),
        "model": task.model,
        "effort": task.reasoning_effort,
        "speed": task.speed,
        "permissionMode": task.permission_mode,
    })
}

fn internal(error: impl std::fmt::Display) -> ApiError {
    ApiError::Internal(error.to_string())
}

fn tool_error(error: ApiError) -> String {
    json!(error.into_error_body()).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::codex::{CodexThreadClient, MockCodexResponse};
    use crate::agent::driver::{ModelOption, ModelReasoning, REVIEWED_PERMISSION_MODE};
    use crate::app::decision_model::test_reviewer;
    use crate::app::tasks::test_support::{
        manage_test_thread, resumed_task, task_state_with_codex_client, task_state_with_grok,
        task_state_with_reviewer, task_thread_list,
    };
    use crate::task_store::RunBy;
    use uuid::Uuid;

    #[tokio::test]
    async fn claude_permissions_follow_the_selected_model_into_an_empty_section_task() {
        let root = tempfile::tempdir().unwrap();
        let reviewer = test_reviewer(root.path(), "http://127.0.0.1:1".into(), "test-key", "");
        let (state, runner) = task_state_with_reviewer(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
            Some(reviewer),
        )
        .await;
        let store = &state.task_store;
        store
            .claim(
                ManagedTask::new("caller", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        std::fs::create_dir(root.path().join("project")).unwrap();
        store
            .transaction(|tables| tables.insert_managed_section_at_top("destination", "project"))
            .unwrap();
        let runtime = &state.task_runtime;
        runtime
            .claude()
            .offer_models(vec![ModelOption {
                model: "opus".into(),
                display_name: "Opus".into(),
                description: None,
                is_default: true,
                reasoning: ModelReasoning::known(
                    vec!["high".into(), "xhigh".into()],
                    Some("high".into()),
                ),
                speeds: vec![],
                supports_auto_mode: true,
            }])
            .await;

        let options = runtime
            .execute_mcp_tool(
                "caller",
                "list_agent_options",
                json!({"sectionId":"destination", "provider":"claude", "model":"opus"}),
            )
            .await
            .unwrap();
        let options: Value = serde_json::from_str(&options).unwrap();
        let modes = &options["permissionModes"];
        assert_eq!(options["permissionModel"], "opus");
        assert_eq!(modes["defaultMode"], "auto");
        assert_eq!(modes["fixedWhenConversationStarts"], false);
        let reviewed = modes["options"]
            .as_array()
            .unwrap()
            .iter()
            .find(|mode| mode["label"] == "Caffold decides")
            .unwrap();
        assert_eq!(reviewed["mode"], REVIEWED_PERMISSION_MODE);
        assert_eq!(reviewed["allowed"], true);

        let created = runtime.execute_mcp_tool("caller", "create_task", json!({
            "sectionId":"destination", "provider":"claude", "model":"opus", "effort":"xhigh",
            "permissionMode": reviewed["mode"]
        })).await.unwrap();
        let created: Value = serde_json::from_str(&created).unwrap();
        let id = created["taskId"].as_str().unwrap();
        assert_eq!(
            created["agentSettings"]["permissionMode"],
            REVIEWED_PERMISSION_MODE
        );
        assert_eq!(created["agentSettings"]["effort"], "xhigh");
        let saved = store.get(id).unwrap().unwrap();
        assert_eq!(
            saved.permission_mode.as_deref(),
            Some(REVIEWED_PERMISSION_MODE)
        );
        assert!(runner.prompts(id).await.is_empty());

        let options = runtime
            .execute_mcp_tool("caller", "list_agent_options", json!({"taskId":id}))
            .await
            .unwrap();
        let options: Value = serde_json::from_str(&options).unwrap();
        assert_eq!(options["provider"], "claude");
        assert_eq!(options["permissionModel"], "opus");
        assert_eq!(options["permissionModes"], *modes);

        let options = runtime
            .execute_mcp_tool(
                "caller",
                "list_agent_options",
                json!({"taskId":id, "model":"unlisted"}),
            )
            .await
            .unwrap();
        let options: Value = serde_json::from_str(&options).unwrap();
        let auto = options["permissionModes"]["options"]
            .as_array()
            .unwrap()
            .iter()
            .find(|mode| mode["mode"] == "auto")
            .unwrap();
        assert_eq!(auto["allowed"], false);
        assert!(auto["unavailableReason"].is_string());

        let wrong_provider = runtime
            .execute_mcp_tool(
                "caller",
                "list_agent_options",
                json!({"taskId":id, "provider":"grok"}),
            )
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&wrong_provider).unwrap()["code"],
            "unsupported_agent_option"
        );

        let accepted = runtime
            .execute_mcp_tool(
                "caller",
                "send_task_prompt",
                json!({"taskId":id, "prompt":"Check the release."}),
            )
            .await
            .unwrap();
        let accepted: Value = serde_json::from_str(&accepted).unwrap();
        assert_eq!(
            accepted["appliedSettings"]["permissionMode"],
            REVIEWED_PERMISSION_MODE
        );
        assert_eq!(runner.prompts(id).await.len(), 1);
    }

    #[tokio::test]
    async fn permission_lookup_keeps_models_when_the_task_directory_is_outside_the_host_root() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let (state, _, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        state
            .task_store
            .claim(
                ManagedTask::new(
                    "caller",
                    RunBy::Claude {
                        cwd: outside.path().display().to_string(),
                        config_dir: None,
                    },
                    None,
                    None,
                    None,
                ),
                1,
            )
            .unwrap();

        let result = state
            .task_runtime
            .execute_mcp_tool("caller", "list_agent_options", json!({"provider":"grok"}))
            .await
            .unwrap();
        let result: Value = serde_json::from_str(&result).unwrap();
        assert_eq!(result["models"][0]["model"], "grok-4.6");
        assert!(result.get("permissionModes").is_none());
        assert!(
            result["permissionModesUnavailable"]
                .as_str()
                .unwrap()
                .contains("root")
        );
    }

    #[tokio::test]
    async fn section_settings_create_an_empty_task_and_accepted_turns_set_future_defaults() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let store = &state.task_store;
        store
            .claim(
                ManagedTask::new("caller", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        store
            .transaction(|tables| {
                tables.insert_managed_section_at_top("project", "")?;
                tables.update_managed_section_composer_settings(
                    "project",
                    TaskProvider::Grok,
                    &ComposerSettings {
                        model: Some("grok-4.5".into()),
                        reasoning_effort: Some("low".into()),
                        permission_mode: Some("ask".into()),
                        ..Default::default()
                    },
                )?;
                Ok(())
            })
            .unwrap();

        let runtime = &state.task_runtime;
        let agents = runtime
            .execute_mcp_tool("caller", "list_agent_options", json!({}))
            .await
            .unwrap();
        let agents: Value = serde_json::from_str(&agents).unwrap();
        let agents = agents["agents"].as_array().unwrap();
        assert_eq!(agents.len(), 7);
        assert_eq!(agents[5]["provider"], "muse");
        assert_eq!(agents[5]["installed"], false);
        assert_eq!(agents[6]["provider"], "goose");
        assert_eq!(agents[6]["installed"], false);
        assert_eq!(
            agents
                .iter()
                .find(|agent| agent["provider"] == "copilot")
                .unwrap()["installed"],
            false
        );

        let offered = runtime
            .execute_mcp_tool("caller", "list_agent_options", json!({"provider":"grok"}))
            .await
            .unwrap();
        let offered: Value = serde_json::from_str(&offered).unwrap();
        assert_eq!(offered["installed"], true);
        assert_eq!(offered["models"][0]["model"], "grok-4.6");
        assert_eq!(offered["models"][0]["defaultEffort"], "xhigh");
        assert!(offered["permissionModesUnavailable"].is_string());

        let offered = runtime
            .execute_mcp_tool(
                "caller",
                "list_agent_options",
                json!({"sectionId":"project"}),
            )
            .await
            .unwrap();
        let offered: Value = serde_json::from_str(&offered).unwrap();
        assert_eq!(offered["provider"], "grok");
        assert_eq!(offered["permissionModel"], "grok-4.5");
        assert_eq!(
            offered["permissionModes"]["fixedWhenConversationStarts"],
            true
        );
        let reviewed = offered["permissionModes"]["options"]
            .as_array()
            .unwrap()
            .iter()
            .find(|mode| mode["mode"] == REVIEWED_PERMISSION_MODE)
            .unwrap();
        assert_eq!(reviewed["allowed"], false);
        assert!(reviewed["unavailableReason"].is_string());

        let created = runtime
            .execute_mcp_tool(
                "caller",
                "create_task",
                json!({"sectionId":"project", "title":"CLI versions"}),
            )
            .await
            .unwrap();
        let created: Value = serde_json::from_str(&created).unwrap();
        let worker = created["taskId"].as_str().unwrap();
        assert_eq!(created["sectionId"], "project");
        assert_eq!(created["title"], "CLI versions");
        assert_eq!(created["agentSettings"]["provider"], "grok");
        assert_eq!(created["agentSettings"]["model"], "grok-4.5");
        assert_eq!(created["agentSettings"]["permissionMode"], "ask");

        let own = runtime
            .execute_mcp_tool(worker, "list_agent_options", json!({"provider":"grok"}))
            .await
            .unwrap();
        let own: Value = serde_json::from_str(&own).unwrap();
        assert_eq!(own["permissionModel"], "grok-4.5");
        assert_eq!(own["permissionModes"]["defaultMode"], "ask");
        let empty = runtime.grok().watched_conversation(worker).await.unwrap();
        assert!(empty.turns.is_empty());
        let info = runtime
            .execute_mcp_tool("caller", "get_task", json!({"taskId": worker}))
            .await
            .unwrap();
        let info: Value = serde_json::from_str(&info).unwrap();
        assert_eq!(info["activeTurn"], Value::Null);
        assert_eq!(info["latestTurnStatus"], Value::Null);

        let rejected = runtime
            .execute_mcp_tool(
                "caller",
                "send_task_prompt",
                json!({"taskId":worker, "prompt":"Check the version.", "permissionMode":"autoMode"}),
            )
            .await
            .unwrap_err();
        let rejected: Value = serde_json::from_str(&rejected).unwrap();
        assert_eq!(rejected["code"], "agent_error");
        assert_eq!(
            rejected["message"],
            "Grok refused: Grok fixes the permission mode when the conversation starts; start a new Task to change it."
        );
        assert!(leader.requests("session/prompt").is_empty());
        assert_eq!(
            store
                .get(worker)
                .unwrap()
                .unwrap()
                .permission_mode
                .as_deref(),
            Some("ask")
        );

        let bad = runtime
            .execute_mcp_tool(
                "caller",
                "send_task_prompt",
                json!({
                    "taskId":worker, "prompt":"Check the version.", "model":"unavailable-model"
                }),
            )
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&bad).unwrap()["code"],
            "unsupported_model"
        );
        assert_eq!(
            store.get(worker).unwrap().unwrap().model.as_deref(),
            Some("grok-4.5")
        );

        let accepted = runtime
            .execute_mcp_tool(
                "caller",
                "send_task_prompt",
                json!({
                    "taskId":worker, "prompt":"Check the version.",
                    "model":"grok-4.6", "permissionMode":REVIEWED_PERMISSION_MODE
                }),
            )
            .await
            .unwrap();
        let accepted: Value = serde_json::from_str(&accepted).unwrap();
        assert_eq!(accepted["steered"], false);
        assert_eq!(accepted["appliedSettings"]["model"], "grok-4.6");
        assert_eq!(
            accepted["appliedSettings"]["permissionMode"],
            REVIEWED_PERMISSION_MODE
        );
        assert_eq!(accepted["appliedSettings"]["effort"], "xhigh");
        assert_eq!(leader.wait_for("session/prompt").await["sessionId"], worker);
        assert_eq!(leader.requests("session/prompt").len(), 1);
        let saved = store.get(worker).unwrap().unwrap();
        assert_eq!(saved.model.as_deref(), Some("grok-4.6"));
        assert_eq!(saved.reasoning_effort.as_deref(), Some("xhigh"));
        assert_eq!(
            saved.permission_mode.as_deref(),
            Some(REVIEWED_PERMISSION_MODE)
        );

        let next = runtime
            .execute_mcp_tool("caller", "create_task", json!({"sectionId":"project"}))
            .await
            .unwrap();
        let next: Value = serde_json::from_str(&next).unwrap();
        assert_ne!(next["taskId"], worker);
        assert_eq!(next["agentSettings"]["model"], "grok-4.6");
        assert_eq!(next["agentSettings"]["effort"], "xhigh");
        assert_eq!(
            next["agentSettings"]["permissionMode"],
            REVIEWED_PERMISSION_MODE
        );
    }

    #[tokio::test]
    async fn choosing_another_provider_uses_its_defaults_and_applies_the_requested_effort() {
        let root = tempfile::tempdir().unwrap();
        let (state, _leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        state
            .task_store
            .claim(
                ManagedTask::new(
                    "caller",
                    RunBy::Codex,
                    None,
                    Some("codex-model".into()),
                    None,
                ),
                1,
            )
            .unwrap();
        state
            .task_store
            .transaction(|tables| tables.insert_managed_section_at_top("project", ""))
            .unwrap();

        let created = state
            .task_runtime
            .execute_mcp_tool(
                "caller",
                "create_task",
                json!({"sectionId":"project", "provider":"grok", "speed":"fast"}),
            )
            .await
            .unwrap();
        let created: Value = serde_json::from_str(&created).unwrap();
        let worker = created["taskId"].as_str().unwrap();
        assert_eq!(created["agentSettings"]["provider"], "grok");
        assert_eq!(created["agentSettings"]["speed"], NORMAL_SPEED);
        let native = state.task_runtime.grok().settings_of(worker).await;
        assert_eq!(native["model"], "grok-4.6");

        let update = state
            .task_runtime
            .execute_mcp_tool(
                "caller",
                "send_task_prompt",
                json!({
                    "taskId":worker, "prompt":"Check the release.", "effort":"low", "speed":"fast"
                }),
            )
            .await
            .unwrap();
        let update: Value = serde_json::from_str(&update).unwrap();
        assert_eq!(update["appliedSettings"]["effort"], "low");
        assert_eq!(update["appliedSettings"]["speed"], NORMAL_SPEED);
        let native = state.task_runtime.grok().settings_of(worker).await;
        assert_eq!(native["reasoningEffort"], "low");
    }

    #[tokio::test]
    async fn a_new_section_uses_the_callers_provider_and_model_and_requires_a_working_directory() {
        let root = tempfile::tempdir().unwrap();
        let (state, _leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        state
            .task_store
            .claim(
                ManagedTask::new(
                    "caller",
                    RunBy::Grok {
                        cwd: root.path().display().to_string(),
                    },
                    None,
                    Some("grok-4.5".into()),
                    None,
                ),
                1,
            )
            .unwrap();
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_section_at_top("fresh", "")?;
                tables.insert_managed_section_at_top("missing", "moved")?;
                Ok(())
            })
            .unwrap();

        let runtime = &state.task_runtime;
        let bad = runtime
            .execute_mcp_tool("caller", "create_task", json!({"sectionId":"unregistered"}))
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&bad).unwrap()["code"],
            "section_not_found"
        );
        assert!(
            runtime
                .execute_mcp_tool("caller", "create_task", json!({"sectionId":"missing"}))
                .await
                .is_err()
        );

        let created = runtime
            .execute_mcp_tool("caller", "create_task", json!({"sectionId":"fresh"}))
            .await
            .unwrap();
        let created: Value = serde_json::from_str(&created).unwrap();
        assert_eq!(created["agentSettings"]["provider"], "grok");
        assert_eq!(created["agentSettings"]["model"], "grok-4.5");

        let unavailable = runtime
            .execute_mcp_tool(
                "caller",
                "list_agent_options",
                json!({"provider":"copilot","sectionId":"fresh"}),
            )
            .await
            .unwrap();
        let unavailable: Value = serde_json::from_str(&unavailable).unwrap();
        assert_eq!(unavailable["installed"], false);
        assert!(unavailable["unavailable"].is_string());
        assert!(unavailable["permissionModesUnavailable"].is_string());

        let unknown = runtime
            .execute_mcp_tool(
                "caller",
                "list_agent_options",
                json!({"provider":"unknown", "sectionId":"fresh"}),
            )
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&unknown).unwrap()["code"],
            "unsupported_agent_option"
        );
    }

    #[tokio::test]
    async fn a_directory_registers_its_repository_section_once_and_uses_its_settings() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap().join("project");
        let docs = project.join("docs");
        std::fs::create_dir_all(&docs).unwrap();
        let initialized = std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&project)
            .status()
            .unwrap();
        assert!(initialized.success());

        let (state, _leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let store = &state.task_store;
        store
            .claim(
                ManagedTask::new(
                    "caller",
                    RunBy::Grok {
                        cwd: root.path().display().to_string(),
                    },
                    None,
                    Some("grok-4.5".into()),
                    None,
                ),
                1,
            )
            .unwrap();

        let runtime = &state.task_runtime;
        let first = runtime
            .execute_mcp_tool(
                "caller",
                "create_task",
                json!({"cwd":docs, "title":"Write the guide"}),
            )
            .await
            .unwrap();
        let first: Value = serde_json::from_str(&first).unwrap();
        assert_eq!(first["title"], "Write the guide");
        assert_eq!(first["agentSettings"]["provider"], "grok");
        assert_eq!(first["agentSettings"]["model"], "grok-4.5");
        let row = store
            .get(first["taskId"].as_str().unwrap())
            .unwrap()
            .unwrap();
        assert_eq!(row.run_by.cwd(), docs.to_str());

        let section = first["sectionId"].as_str().unwrap();
        store
            .transaction(|tables| {
                tables.update_managed_section_composer_settings(
                    section,
                    TaskProvider::Grok,
                    &ComposerSettings {
                        model: Some("grok-4.6".into()),
                        reasoning_effort: Some("low".into()),
                        ..Default::default()
                    },
                )
            })
            .unwrap();

        let second = runtime
            .execute_mcp_tool("caller", "create_task", json!({"cwd":project}))
            .await
            .unwrap();
        let second: Value = serde_json::from_str(&second).unwrap();
        assert_eq!(second["sectionId"], section);
        assert_eq!(second["agentSettings"]["model"], "grok-4.6");
        assert_eq!(second["agentSettings"]["effort"], "low");

        let sections = store.read(|tables| tables.managed_sections()).unwrap();
        assert_eq!(sections.len(), 1);
        assert_eq!(sections[0].logical_path, "project");
    }

    #[tokio::test]
    async fn a_directory_must_be_an_absolute_path_inside_the_host_root() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let file = root.path().join("notes.txt");
        std::fs::write(&file, "notes").unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let store = &state.task_store;
        store
            .claim(
                ManagedTask::new("caller", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();

        for (cwd, code) in [
            (".".into(), "invalid_task_cwd"),
            (root.path().join("missing"), "invalid_task_cwd"),
            (file, "invalid_task_cwd"),
            (outside.path().to_path_buf(), "path_escapes_root"),
        ] {
            let error = state
                .task_runtime
                .execute_mcp_tool("caller", "create_task", json!({"cwd":cwd}))
                .await
                .unwrap_err();
            assert_eq!(
                serde_json::from_str::<Value>(&error).unwrap()["code"],
                code,
                "{}",
                cwd.display()
            );
        }

        let sections = store.read(|tables| tables.managed_sections()).unwrap();
        assert!(sections.is_empty());
    }

    #[tokio::test]
    async fn empty_bot_creation_uses_the_bot_defaults_and_the_providers_applied_settings() {
        let root = tempfile::tempdir().unwrap();
        let resumed = resumed_task("reviewer", root.path());
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "thread/start",
                json!({"thread":resumed["thread"],"model":"chosen-by-agent"}),
            ),
            MockCodexResponse::ok("thread/name/set", json!({})),
            MockCodexResponse::ok("thread/inject_items", json!({})),
            MockCodexResponse::ok("thread/resume", resumed),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let workspace = Uuid::now_v7().to_string();
        state.lifecycle.new_workspace_directory(&workspace).unwrap();

        let caller = ManagedTask::new("caller", RunBy::Codex, None, Some("other".into()), None);
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_task(&caller)?;
                tables.insert_workspace(&workspace, "Office")?;
                tables.register_bot("pm", "caller", &workspace)
            })
            .unwrap();

        let result = state
            .task_runtime
            .execute_mcp_tool("caller", "create_bot", json!({}))
            .await
            .unwrap();
        let created: Value = serde_json::from_str(&result).unwrap();
        assert_eq!(created["name"], "Thread reviewer");
        let settings = &created["agentSettings"];
        assert_eq!(settings["provider"], "codex");
        assert_eq!(settings["model"], "chosen-by-agent");
        assert_eq!(settings["speed"], NORMAL_SPEED);
        assert_ne!(settings["permissionMode"], REVIEWED_PERMISSION_MODE);
        assert!(
            client
                .mock_requests()
                .await
                .iter()
                .all(|(method, _)| method != "turn/start")
        );
    }

    #[tokio::test]
    async fn rejected_bot_settings_leave_only_the_callers_folder_and_registration() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;

        let id = Uuid::now_v7().to_string();
        let directory = state.lifecycle.new_workspace_directory(&id).unwrap();

        let mut caller = ManagedTask::new("caller", RunBy::Codex, None, None, None);
        caller.codex_cwd = Some(directory.display().to_string());
        let store = &state.task_store;
        store
            .transaction(|tables| {
                tables.insert_managed_task(&caller)?;
                tables.insert_bot(&id, "caller")
            })
            .unwrap();
        state.task_runtime.claude().offer_models(vec![]).await;

        let error = state
            .task_runtime
            .execute_mcp_tool(
                "caller",
                "create_bot",
                json!({"provider":"claude","model":"missing"}),
            )
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&error).unwrap()["code"],
            "unsupported_model"
        );
        assert!(directory.is_dir());
        assert_eq!(
            std::fs::read_dir(directory.parent().unwrap())
                .unwrap()
                .count(),
            1
        );
        let registered = store.read(bots::registered).unwrap();
        assert_eq!(registered.len(), 1);
        assert_eq!(registered[0].0.bot_id, id);
        assert!(
            state
                .task_runtime
                .claude()
                .live_conversations()
                .await
                .is_empty()
        );
    }

    #[tokio::test]
    async fn membership_changes_recheck_the_callers_registered_role_after_tool_discovery() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, "regular", root.path()).await;

        let call = TaskManagementCall::ChangeMembership {
            action: MembershipAction::Archive,
            task_id: "regular".into(),
        };
        let error = state
            .task_runtime
            .execute_task_management("regular", call)
            .await
            .unwrap_err();
        assert_eq!(error, "Only bots can archive or restore Tasks.");
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn membership_changes_reject_bot_conversations_and_unknown_task_ids() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let bot = ManagedTask::new("session", RunBy::Codex, None, None, None);
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_task(&bot)?;
                tables.insert_bot("bot", "session")
            })
            .unwrap();
        let runtime = &state.task_runtime;

        let error = runtime
            .execute_mcp_tool("session", "archive_task", json!({"taskId":"session"}))
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&error).unwrap()["code"],
            "not_regular_task"
        );

        let error = runtime
            .execute_mcp_tool("session", "archive_task", json!({"taskId":"bot"}))
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&error).unwrap()["code"],
            "task_not_found"
        );

        let error = runtime
            .execute_mcp_tool("session", "restore_task", json!({"taskId":"session"}))
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&error).unwrap()["code"],
            "not_regular_task"
        );

        let error = runtime
            .execute_mcp_tool("session", "restore_task", json!({"taskId":"missing"}))
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&error).unwrap()["code"],
            "task_not_found"
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn a_bot_respects_running_and_archived_state_and_can_restore_an_existing_archive() {
        let root = tempfile::tempdir().unwrap();
        let mut running = task_thread_list("running", root.path())["data"][0].clone();
        running["status"] = json!({"type":"active","activeFlags":[]});
        let idle = task_thread_list("saved", root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({"thread":running})),
            MockCodexResponse::ok("thread/unarchive", json!({"thread":idle})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let bot = ManagedTask::new("session", RunBy::Codex, None, None, None);
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_task(&bot)?;
                tables.insert_bot("bot", "session")
            })
            .unwrap();
        manage_test_thread(&state, "running", root.path()).await;
        manage_test_thread(&state, "saved", root.path()).await;
        state.task_store.archive("saved", 2).unwrap().unwrap();
        let runtime = &state.task_runtime;

        let error = runtime
            .execute_mcp_tool("session", "archive_task", json!({"taskId":"saved"}))
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&error).unwrap()["code"],
            "task_archived"
        );

        let error = runtime
            .execute_mcp_tool("session", "archive_task", json!({"taskId":"running"}))
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&error).unwrap()["code"],
            "task_active"
        );
        assert!(state.task_store.get("running").unwrap().is_some());

        let result = runtime
            .execute_mcp_tool("session", "restore_task", json!({"taskId":"saved"}))
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&result).unwrap(),
            json!({"taskId":"saved","archived":false})
        );

        let error = runtime
            .execute_mcp_tool("session", "restore_task", json!({"taskId":"saved"}))
            .await
            .unwrap_err();
        assert_eq!(
            serde_json::from_str::<Value>(&error).unwrap()["code"],
            "task_not_archived"
        );
        assert_eq!(client.mock_requests().await.len(), 2);
    }
}
