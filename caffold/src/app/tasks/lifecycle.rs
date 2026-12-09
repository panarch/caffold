use crate::agent::{antigravity::AntigravityClient, copilot::CopilotClient};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use serde::Serialize;
use uuid::Uuid;

use crate::{
    agent::claude::ClaudeClient,
    agent::grok::GrokClient,
    agent::{Conversation, TurnOptions, TurnPage},
    app::error::ApiError,
    app::tasks::sessions::{ConversationSettings, RequestLease, TaskSessions},
    app::terminal::TaskTerminals,
    fs::RootedFs,
    task_store::{ManagedSection, ManagedTask, ManagedWorktree, RunBy, TaskStore, TaskStoreError},
};

use super::{
    TaskAgent, TaskRecord,
    active_list::ActiveTask,
    events::now_ms,
    projection::{resolve_conversation_cwd, task_activity_ms, task_record_from_conversation},
    routes::TaskListEvents,
    workspace_access::WorkspaceAccess,
    worktrees::{
        ArchiveOutcome, IsolateOutcome, ManagedWorktreeError, ManagedWorktrees, RestoreOutcome,
    },
};

mod fork;
mod handoff;
mod initial_request_name;

use crate::git;
pub(in crate::app::tasks) use fork::{ForkTarget, ForkTask, ForkTaskSource};

pub(in crate::app::tasks) struct CreateTask {
    pub(in crate::app::tasks) cwd: String,
    pub(in crate::app::tasks) title_source: String,
    pub(in crate::app::tasks) turn_options: TurnOptions,
}

pub(in crate::app::tasks) struct CreatedTask {
    pub(in crate::app::tasks) task: TaskRecord,
    pub(in crate::app::tasks) active_task: ActiveTask,
    pub(in crate::app::tasks) placement: ActiveTaskTopPlacement,
    _request: RequestLease,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct ActiveTaskSectionIdentity {
    pub(in crate::app::tasks) id: String,
    pub(in crate::app::tasks) name: String,
    pub(in crate::app::tasks) repository: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct ActiveTaskTopPlacement {
    pub(in crate::app::tasks) section: ActiveTaskSectionIdentity,
    pub(in crate::app::tasks) before_section_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::app::tasks) before_thread_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct TaskSectionIdentity {
    logical_path: String,
    repository: bool,
}

enum CreatePlacement {
    Automatic,
    Section {
        section: ManagedSection,
        title: Option<String>,
    },
    Handoff(Box<handoff::HandoffSource>),
}

enum LocalPlacementMutation {
    Claim {
        thread: Box<ManagedTask>,
        display_name: String,
    },
    ClaimInSection {
        thread: Box<ManagedTask>,
        display_name: String,
        section_id: String,
        handoff: Option<Box<handoff::HandoffSource>>,
    },
    Place,
    Restore,
}

#[derive(Clone)]
pub(in crate::app::tasks) struct TaskLifecycle {
    fs: Arc<RootedFs>,
    sessions: TaskSessions,
    list_events: TaskListEvents,
    store: TaskStore,
    worktrees: ManagedWorktrees,
    claude: ClaudeClient,
    grok: GrokClient,
    antigravity: AntigravityClient,
    copilot: CopilotClient,
    terminals: TaskTerminals,
}

impl TaskLifecycle {
    pub(in crate::app::tasks) fn managed_root(&self) -> &Path {
        self.worktrees.root()
    }

    pub(in crate::app::tasks) async fn workspace_access(
        &self,
        task: &str,
        cwd: &str,
    ) -> WorkspaceAccess {
        let fs = self.fs.clone();
        let store = self.store.clone();
        let task = task.to_string();
        let cwd = cwd.to_string();
        let root = self.worktrees.root().to_path_buf();
        tokio::task::spawn_blocking(move || {
            WorkspaceAccess::inspect(&fs, &store, &root, &task, &cwd)
        })
        .await
        .unwrap_or_else(|error| WorkspaceAccess::Unavailable {
            reason: error.to_string(),
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(in crate::app::tasks) fn new(
        fs: Arc<RootedFs>,
        sessions: TaskSessions,
        list_events: TaskListEvents,
        store: TaskStore,
        worktrees: ManagedWorktrees,
        claude: ClaudeClient,
        grok: GrokClient,
        antigravity: AntigravityClient,
        copilot: CopilotClient,
        terminals: TaskTerminals,
    ) -> Self {
        Self {
            fs,
            sessions,
            list_events,
            store,
            worktrees,
            claude,
            grok,
            antigravity,
            copilot,
            terminals,
        }
    }

    /// Create an empty Task backed by an agent conversation.
    ///
    /// The answer is the Task itself: a conversation the agent agreed to open,
    /// a record claimed at the top of its Section, and the placement every list
    /// is told about. It contains no turn; any message, including the first,
    /// is submitted separately through the ordinary prompt path.
    pub(in crate::app::tasks) async fn create_task(
        &self,
        agent: &TaskAgent,
        request: CreateTask,
    ) -> Result<CreatedTask, ApiError> {
        self.create_task_inner(agent, request, CreatePlacement::Automatic)
            .await
    }

    pub(in crate::app::tasks) async fn create_task_in_section(
        &self,
        agent: &TaskAgent,
        request: CreateTask,
        section: ManagedSection,
        title: Option<String>,
    ) -> Result<CreatedTask, ApiError> {
        self.create_task_inner(agent, request, CreatePlacement::Section { section, title })
            .await
    }

    async fn create_task_inner(
        &self,
        agent: &TaskAgent,
        request: CreateTask,
        placement: CreatePlacement,
    ) -> Result<CreatedTask, ApiError> {
        let CreateTask {
            cwd,
            title_source,
            turn_options,
        } = request;
        let driver = agent.driver();
        // The agent agrees to the options first: a model it never had would
        // otherwise leave a conversation behind before anyone found out.
        let accepted = driver.accept_turn_options(&turn_options).await?;
        let mut started = driver.start_conversation(&cwd, &accepted).await?;
        let conversation_id = started.conversation.id.clone();
        if matches!(&placement, CreatePlacement::Handoff(source) if source.managed.task_id == conversation_id)
        {
            return Err(ApiError::Conflict {
                code: "task_handoff_target_not_new",
                message: "The agent reused the source Task ID. Target initialization and cleanup were not attempted.".into(),
            });
        }
        let request = self.sessions.reserve_request(&conversation_id).await;
        let initial_name = match &placement {
            CreatePlacement::Section { title, .. } => title.clone(),
            _ => initial_request_name::from_prompt(&title_source),
        }
        .unwrap_or_else(|| format!("Thread {}", short_thread_id(&conversation_id)));
        // Codex keeps a name of its own for a thread, and it should read as
        // the name Caffold shows. Claude titles its own sessions and is asked
        // to name the Task on its first turn — which renames both sides — so
        // pushing this placeholder over the agent's own title would replace
        // something with less.
        let turns_page = if let Some(connection) = agent.codex() {
            let initialized = connection
                .client
                .initialize_created_thread(&conversation_id, &initial_name, &accepted.applied.speed)
                .await?;
            started.conversation = Conversation::from(&initialized.thread);
            initialized.initial_turns_page.as_ref().map(TurnPage::from)
        } else {
            None
        };
        if matches!(agent, TaskAgent::Copilot { .. })
            && let Err(error) = self.copilot.rename(&conversation_id, &initial_name).await
        {
            self.rollback_unclaimed_conversation(agent, &conversation_id)
                .await;
            return Err(error.into());
        }
        started.conversation.title = Some(initial_name);
        let same_directory = !matches!(placement, CreatePlacement::Handoff(_))
            || matches!(
                (
                    self.fs.logical_path_for_absolute(Path::new(&cwd)),
                    self.fs.logical_path_for_absolute(Path::new(&started.conversation.cwd)),
                ),
                (Ok(expected), Ok(actual)) if expected == actual
            );
        if !same_directory {
            self.rollback_unclaimed_conversation(agent, &conversation_id)
                .await;
            return Err(ApiError::Conflict {
                code: "task_handoff_target_cwd_changed",
                message: "The target conversation did not open in the source directory.".into(),
            });
        }
        // The driver accepts the selection first. Creation can report a
        // concrete value for a setting left at the provider default.
        let settled = TurnOptions {
            model: accepted.applied.model.or(started.settings.model),
            effort: accepted.applied.effort.or(started.settings.effort),
            speed: accepted.applied.speed,
            permission_mode: accepted
                .applied
                .permission_mode
                .or(started.settings.permission_mode),
        };
        let effective_model = settled.model.clone();
        let effective_reasoning_effort = settled.effort.clone();
        let task = match self.record_from_conversation(&started.conversation) {
            Ok(task) => task,
            Err(error) => {
                self.rollback_unclaimed_conversation(agent, &conversation_id)
                    .await;
                return Err(error);
            }
        };
        let managed = managed_task_from_task_record(
            &task,
            agent.run_by(&cwd),
            effective_model.clone(),
            effective_reasoning_effort.clone(),
            settled.speed.clone(),
            settled.permission_mode.clone(),
        );
        if let CreatePlacement::Handoff(source) = &placement
            && let Err(error) = self.release_handoff_source(source).await
        {
            self.rollback_unclaimed_conversation(agent, &conversation_id)
                .await;
            return Err(error);
        }
        let owns_worktree =
            matches!(&placement, CreatePlacement::Handoff(source) if source.worktree.is_some());
        let placement_result = match placement {
            CreatePlacement::Section { section, .. } => {
                self.claim_in_section_at_top(managed, &task.title, &task, &section)
                    .await
            }
            CreatePlacement::Handoff(source) => self.claim_handoff(managed, &task, *source).await,
            CreatePlacement::Automatic => self.claim_at_top(managed, &task.title, &task).await,
        };
        let placement = match placement_result {
            Ok(placement) => placement,
            Err(error) => {
                self.rollback_unclaimed_conversation(agent, &conversation_id)
                    .await;
                return Err(error);
            }
        };

        self.sessions
            .register_created_thread(
                &driver,
                agent.generation(),
                started.conversation.clone(),
                turns_page,
                ConversationSettings {
                    permission_mode: settled.permission_mode.clone(),
                    model: settled.model.clone(),
                    reasoning_effort: settled.effort.clone(),
                    speed: settled.speed.clone(),
                },
            )
            .await;
        // Continuation reuses the source checkout; ordinary creation owns none.
        let active_task = ActiveTask::of(&task, owns_worktree);
        self.list_events
            .place(active_task.clone(), placement.clone());
        Ok(CreatedTask {
            task,
            active_task,
            placement,
            _request: request,
        })
    }

    pub(in crate::app::tasks) async fn place_active_task(
        &self,
        task: &TaskRecord,
    ) -> Result<Option<ActiveTaskTopPlacement>, ApiError> {
        self.mutate_local_placement(task, LocalPlacementMutation::Place)
            .await
    }

    pub(in crate::app::tasks) async fn restore_active_task(
        &self,
        task: &TaskRecord,
    ) -> Result<Option<ActiveTaskTopPlacement>, ApiError> {
        self.mutate_local_placement(task, LocalPlacementMutation::Restore)
            .await
    }

    pub(in crate::app::tasks) fn announce_section_composer_settings(
        &self,
        section: &crate::task_store::ManagedSection,
    ) {
        self.list_events.section_composer_settings(section);
    }

    pub(in crate::app::tasks) async fn isolate_current_task(
        &self,
        source: PathBuf,
        thread_id: String,
        task_name: String,
        branch_name: Option<String>,
        base_ref: Option<String>,
        include_changes: bool,
    ) -> Result<IsolateOutcome, ApiError> {
        let _mutation = self.sessions.reserve_mutation(&thread_id).await;
        self.isolate_reserved_task(
            source,
            thread_id,
            task_name,
            branch_name,
            base_ref,
            include_changes,
        )
        .await
    }

    pub(in crate::app::tasks) async fn isolate_reserved_task(
        &self,
        source: PathBuf,
        thread_id: String,
        task_name: String,
        branch_name: Option<String>,
        base_ref: Option<String>,
        include_changes: bool,
    ) -> Result<IsolateOutcome, ApiError> {
        let source = source.canonicalize().map_err(|error| {
            ApiError::Internal(format!(
                "failed to resolve source task directory {}: {error}",
                source.display()
            ))
        })?;
        self.fs.logical_path_for_absolute(&source)?;
        self.workspace_access(&thread_id, &source.to_string_lossy())
            .await
            .require_write()
            .map_err(|message| ApiError::Conflict {
                code: "task_workspace_read_only",
                message,
            })?;
        let outcome = self
            .worktrees
            .isolate_current(
                source,
                thread_id.clone(),
                task_name,
                branch_name,
                base_ref,
                include_changes,
            )
            .await
            .map_err(worktree_api_error)?;
        // The Task now works in the new worktree; its terminal was started
        // where the Task used to be.
        if matches!(outcome, IsolateOutcome::Isolated { .. }) {
            self.terminals.close(&thread_id);
        }
        Ok(outcome)
    }

    /// Closes the Task's terminal. An Archive that passed its checks calls
    /// this before the Task's worktree is removed.
    pub(in crate::app::tasks) fn close_terminal(&self, thread_id: &str) {
        self.terminals.close(thread_id);
    }

    pub(in crate::app::tasks) async fn archive_worktree(
        &self,
        thread_id: String,
    ) -> Result<ArchiveOutcome, ApiError> {
        self.worktrees
            .archive_for_thread(thread_id)
            .await
            .map_err(worktree_api_error)
    }

    pub(in crate::app::tasks) async fn preflight_archive_worktree(
        &self,
        thread_id: String,
    ) -> Result<(), ApiError> {
        self.worktrees
            .preflight_archive_for_thread(thread_id)
            .await
            .map_err(worktree_api_error)
    }

    pub(in crate::app::tasks) async fn preflight_force_archive(
        &self,
        thread_id: String,
        expected_id: String,
    ) -> Result<ManagedWorktree, ApiError> {
        self.worktrees
            .preflight_force_archive(thread_id, expected_id)
            .await
            .map_err(worktree_api_error)
    }

    pub(in crate::app::tasks) async fn force_archive_worktree(
        &self,
        thread_id: String,
        expected_id: String,
    ) -> Result<ArchiveOutcome, ApiError> {
        self.worktrees
            .force_archive_for_thread(thread_id, expected_id)
            .await
            .map_err(worktree_api_error)
    }

    pub(in crate::app::tasks) async fn restore_worktree(
        &self,
        thread_id: String,
    ) -> Result<RestoreOutcome, ApiError> {
        self.worktrees
            .restore_for_thread(thread_id)
            .await
            .map_err(worktree_api_error)
    }

    pub(in crate::app::tasks) async fn preflight_broken_deletion(
        &self,
        thread_id: String,
        expected_id: String,
    ) -> Result<ManagedWorktree, ApiError> {
        self.worktrees
            .preflight_broken_deletion(thread_id, expected_id)
            .await
            .map_err(worktree_api_error)
    }

    pub(in crate::app::tasks) async fn delete_broken_files(
        &self,
        thread_id: String,
        expected_id: String,
    ) -> Result<(), ApiError> {
        self.worktrees
            .delete_broken_files(thread_id, expected_id)
            .await
            .map_err(worktree_api_error)
    }

    pub(in crate::app::tasks) async fn rollback_archived_worktree(
        &self,
        thread_id: &str,
        outcome: &ArchiveOutcome,
    ) {
        if matches!(outcome, ArchiveOutcome::Archived(_))
            && let Err(error) = self.restore_worktree(thread_id.to_string()).await
        {
            eprintln!("failed to restore managed worktree while rolling back archive: {error}");
        }
    }

    pub(in crate::app::tasks) async fn rollback_restored_worktree(
        &self,
        thread_id: &str,
        outcome: &RestoreOutcome,
    ) {
        if matches!(outcome, RestoreOutcome::Restored(_))
            && let Err(error) = self.archive_worktree(thread_id.to_string()).await
        {
            eprintln!("failed to remove managed worktree while rolling back restore: {error}");
        }
    }

    pub(in crate::app::tasks) async fn delete_task_resources(&self, thread_id: &str) {
        self.sessions.forget_thread(thread_id).await;
    }

    fn record_from_conversation(
        &self,
        conversation: &Conversation,
    ) -> Result<TaskRecord, ApiError> {
        let resolved = resolve_conversation_cwd(&self.fs, conversation);
        Ok(task_record_from_conversation(
            conversation,
            &[],
            resolved.as_ref(),
        ))
    }

    async fn claim_in_section_at_top(
        &self,
        thread: ManagedTask,
        display_name: &str,
        task: &TaskRecord,
        section: &ManagedSection,
    ) -> Result<ActiveTaskTopPlacement, ApiError> {
        self.mutate_local_placement(
            task,
            LocalPlacementMutation::ClaimInSection {
                thread: Box::new(thread),
                display_name: display_name.to_string(),
                section_id: section.section_id.clone(),
                handoff: None,
            },
        )
        .await?
        .ok_or_else(|| ApiError::Internal("Task was not persisted".to_string()))
    }

    async fn claim_at_top(
        &self,
        thread: ManagedTask,
        display_name: &str,
        task: &TaskRecord,
    ) -> Result<ActiveTaskTopPlacement, ApiError> {
        self.mutate_local_placement(
            task,
            LocalPlacementMutation::Claim {
                thread: Box::new(thread),
                display_name: display_name.to_string(),
            },
        )
        .await?
        .ok_or_else(|| ApiError::Internal("claimed Task was not persisted".to_string()))
    }

    async fn mutate_local_placement(
        &self,
        task: &TaskRecord,
        mutation: LocalPlacementMutation,
    ) -> Result<Option<ActiveTaskTopPlacement>, ApiError> {
        let identity = task_section_identity(task).ok_or_else(|| {
            ApiError::Internal(format!(
                "failed to resolve the active Section path for Task {}",
                task.thread_id
            ))
        })?;
        let store = self.store.clone();
        let thread_id = task.thread_id.clone();
        let result = tokio::task::spawn_blocking(move || {
            store.transaction(|tables| {
                let requested_section_id = match &mutation {
                    LocalPlacementMutation::ClaimInSection { section_id, .. } => {
                        Some(section_id.as_str())
                    }
                    _ => None,
                };
                let section = match requested_section_id {
                    Some(section_id) => tables
                        .managed_sections()?
                        .into_iter()
                        .find(|section| {
                            section.section_id == section_id
                                && section.logical_path == identity.logical_path
                        })
                        .ok_or(TaskStoreError::UnexpectedPayload)?,
                    None => match tables
                        .managed_sections()?
                        .into_iter()
                        .find(|section| section.logical_path == identity.logical_path)
                    {
                        Some(section) => section,
                        None => tables.insert_managed_section_at_top(
                            &Uuid::new_v4().to_string(),
                            &identity.logical_path,
                        )?,
                    },
                };
                let before_thread_id = tables
                    .active_managed_tasks()?
                    .into_iter()
                    .filter(|thread| {
                        thread.task_id != thread_id
                            && thread.section_id() == Some(section.section_id.as_str())
                    })
                    .filter_map(|thread| Some((thread.position_in_section()?, thread.task_id)))
                    .min()
                    .map(|(_, thread_id)| thread_id);
                if let LocalPlacementMutation::ClaimInSection {
                    handoff: Some(source),
                    ..
                } = &mutation
                {
                    let current = tables
                        .managed_task(&source.managed.task_id)?
                        .ok_or(TaskStoreError::UnexpectedPayload)?;
                    if current.run_by.provider() != source.managed.run_by.provider()
                        || current.section_id() != source.managed.section_id()
                    {
                        return Err(TaskStoreError::UnexpectedPayload);
                    }
                    if let Some(worktree) = &source.worktree {
                        tables.reconnect_managed_task(&current, &worktree.worktree_path)?;
                        tables.transfer_worktree_owner(worktree, &thread_id, now_ms())?;
                    }
                }
                let managed = match mutation {
                    LocalPlacementMutation::Claim {
                        thread,
                        display_name,
                    }
                    | LocalPlacementMutation::ClaimInSection {
                        thread,
                        display_name,
                        ..
                    } => Some(tables.claim_managed_task_at_top(
                        *thread,
                        &display_name,
                        &section.section_id,
                        now_ms(),
                    )?),
                    LocalPlacementMutation::Place => {
                        tables.place_managed_task_at_top(&thread_id, &section.section_id)?
                    }
                    LocalPlacementMutation::Restore => {
                        tables.restore_managed_task_at_top(&thread_id, &section.section_id)?
                    }
                };
                let Some(_) = managed else {
                    return Ok(None);
                };
                let active_section_ids = tables
                    .active_managed_tasks()?
                    .into_iter()
                    .filter_map(|thread| thread.section_id().map(str::to_string))
                    .collect::<std::collections::HashSet<_>>();
                let ordered_sections = tables.managed_sections()?;
                let section_index = ordered_sections
                    .iter()
                    .position(|candidate| candidate.section_id == section.section_id)
                    .ok_or(TaskStoreError::UnexpectedPayload)?;
                let before_section_id = ordered_sections
                    .into_iter()
                    .skip(section_index + 1)
                    .find(|candidate| active_section_ids.contains(&candidate.section_id))
                    .map(|candidate| candidate.section_id);
                Ok(Some(ActiveTaskTopPlacement {
                    section: ActiveTaskSectionIdentity {
                        id: section.section_id,
                        name: section.logical_path,
                        repository: identity.repository,
                    },
                    before_section_id,
                    before_thread_id,
                }))
            })
        })
        .await
        .map_err(task_store_worker_error)?;
        result.map_err(|error| ApiError::Internal(error.to_string()))
    }

    pub(in crate::app::tasks) fn refresh_task_list(&self) {
        self.list_events.refresh();
    }

    /// Let go of a conversation no Task ever claimed.
    ///
    /// Codex keeps a thread whether or not anyone claimed it, so an unclaimed
    /// one is archived out of the way. A Claude session is a process, so an
    /// unclaimed one is stopped — otherwise it would sit there holding an
    /// agent nobody can reach.
    async fn rollback_unclaimed_conversation(&self, agent: &TaskAgent, conversation_id: &str) {
        match agent {
            TaskAgent::Codex(connection) => {
                if let Err(error) = connection.client.archive_thread(conversation_id).await {
                    eprintln!("failed to archive an unclaimed Codex thread: {error}");
                }
            }
            TaskAgent::Claude { .. } => {
                if let Err(error) = self.claude.close_conversation(conversation_id).await {
                    eprintln!("failed to close an unclaimed Claude session: {error}");
                }
            }
            // Nothing points at an unclaimed Grok session but its binding,
            // so both go: a session nobody can find again is a conversation
            // lost, and one that stays would hold the leader's memory.
            TaskAgent::Grok { .. } => {
                if let Err(error) = self.grok.erase(conversation_id).await {
                    eprintln!("failed to remove an unclaimed Grok session: {error}");
                }
            }
            TaskAgent::Antigravity { .. } => {
                if let Err(error) = self.antigravity.erase(conversation_id).await {
                    eprintln!("failed to remove an unclaimed Antigravity session: {error}");
                }
            }
            TaskAgent::Copilot { .. } => {
                if let Err(error) = self.copilot.erase(conversation_id).await {
                    eprintln!("failed to remove an unclaimed Copilot session: {error}");
                }
            }
        }
    }
}

fn task_section_identity(task: &TaskRecord) -> Option<TaskSectionIdentity> {
    if let Some(worktree) = &task.worktree {
        return Some(TaskSectionIdentity {
            logical_path: worktree.repository_root_path.clone(),
            repository: true,
        });
    }
    task.cwd_path.as_ref().map(|cwd_path| TaskSectionIdentity {
        logical_path: cwd_path.clone(),
        repository: false,
    })
}

fn short_thread_id(thread_id: &str) -> &str {
    thread_id.get(..8).unwrap_or(thread_id)
}

fn managed_task_from_task_record(
    task: &TaskRecord,
    run_by: RunBy,
    model: Option<String>,
    reasoning_effort: Option<String>,
    speed: String,
    permission_mode: Option<String>,
) -> ManagedTask {
    let mut managed = ManagedTask::new(
        task.thread_id.clone(),
        run_by,
        Some(task_activity_ms(task)),
        model,
        reasoning_effort,
    );
    managed.speed = speed;
    managed.permission_mode = permission_mode;
    managed.last_completed_at_ms = task.last_completed_ms;
    managed
}

pub(in crate::app::tasks) fn worktree_api_error(error: ManagedWorktreeError) -> ApiError {
    match error {
        ManagedWorktreeError::Unavailable(body) => ApiError::Diagnostic(body),
        ManagedWorktreeError::UnownedPath(_)
        | ManagedWorktreeError::InvalidId(_)
        | ManagedWorktreeError::ArchivedPathOccupied => ApiError::Conflict {
            code: "managed_worktree_ownership_changed",
            message: error.to_string(),
        },
        ManagedWorktreeError::Git(git::WorktreeError::Dirty(_)) => ApiError::BadRequest {
            code: "managed_worktree_dirty",
            message: error.to_string(),
        },
        ManagedWorktreeError::Git(git::WorktreeError::InvalidBranch(_))
        | ManagedWorktreeError::Git(git::WorktreeError::BranchAlreadyExists(_))
        | ManagedWorktreeError::Git(git::WorktreeError::TargetExists(_))
        | ManagedWorktreeError::Git(git::WorktreeError::LinkedSource(_))
        | ManagedWorktreeError::Git(git::WorktreeError::UnresolvedOperation(_))
        | ManagedWorktreeError::Git(git::WorktreeError::DirtySubmodule(_))
        | ManagedWorktreeError::Git(git::WorktreeError::BaseRefWithChanges)
        | ManagedWorktreeError::Git(git::WorktreeError::DirtyBranchRequiresTransfer { .. })
        | ManagedWorktreeError::Git(git::WorktreeError::CurrentBranchConflict { .. }) => {
            ApiError::BadRequest {
                code: "managed_worktree_invalid",
                message: error.to_string(),
            }
        }
        error => ApiError::Internal(error.to_string()),
    }
}

fn task_store_worker_error(error: tokio::task::JoinError) -> ApiError {
    ApiError::Internal(format!("task store worker failed: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::NORMAL_SPEED;
    use crate::agent::codex::CodexThread;
    use crate::task_store;
    use crate::{
        app::tasks::sessions::TaskSessions,
        task_store::{ManagedWorktreeState, TaskStore},
    };

    fn fixture() -> (tempfile::TempDir, TaskLifecycle) {
        let root = tempfile::tempdir().unwrap();
        let fs = Arc::new(RootedFs::new(root.path()).unwrap());
        let store = TaskStore::memory().unwrap();
        let worktrees = ManagedWorktrees::new(
            fs.clone(),
            store.clone(),
            root.path().join("managed-worktrees"),
        )
        .unwrap();
        let (claude, _runner) = ClaudeClient::mock();
        (
            root,
            TaskLifecycle::new(
                fs,
                TaskSessions::default(),
                TaskListEvents::new(),
                store,
                worktrees,
                claude,
                GrokClient::unreachable(),
                AntigravityClient::uninstalled(),
                crate::agent::copilot::CopilotClient::uninstalled(),
                TaskTerminals::for_tests(),
            ),
        )
    }

    fn task(lifecycle: &TaskLifecycle, thread_id: &str, cwd: &std::path::Path) -> TaskRecord {
        let thread = serde_json::json!({
            "id": thread_id,
            "name": thread_id,
            "preview": thread_id,
            "status": { "type": "idle" },
            "cwd": cwd.display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 2.0,
            "turns": [],
        });
        let thread: CodexThread =
            serde_json::from_value(thread).expect("the fixture decodes as a Codex thread");
        let conversation = Conversation::from(&thread);
        let resolved = resolve_conversation_cwd(&lifecycle.fs, &conversation);
        task_record_from_conversation(&conversation, &[], resolved.as_ref())
    }

    #[tokio::test]
    async fn local_placement_reuses_logical_paths_and_keeps_sparse_top_order() {
        let (root, lifecycle) = fixture();
        let first = task(&lifecycle, "thread-first", root.path());
        let second = task(&lifecycle, "thread-second", root.path());

        let first_placement = lifecycle
            .claim_at_top(
                managed_task_from_task_record(
                    &first,
                    RunBy::Codex,
                    None,
                    None,
                    NORMAL_SPEED.to_string(),
                    None,
                ),
                &first.title,
                &first,
            )
            .await
            .unwrap();
        let second_placement = lifecycle
            .claim_at_top(
                managed_task_from_task_record(
                    &second,
                    RunBy::Codex,
                    None,
                    None,
                    NORMAL_SPEED.to_string(),
                    None,
                ),
                &second.title,
                &second,
            )
            .await
            .unwrap();

        assert_eq!(first_placement.section.id, second_placement.section.id);
        assert_eq!(first_placement.before_section_id, None);
        assert_eq!(second_placement.before_section_id, None);
        assert_eq!(
            second_placement.before_thread_id.as_deref(),
            Some("thread-first")
        );
        let (sections, mut threads) = lifecycle
            .store
            .read(|tables| Ok((tables.managed_sections()?, tables.active_managed_tasks()?)))
            .unwrap();
        assert_eq!(sections.len(), 1);
        threads.sort_by_key(|thread| thread.position_in_section());
        assert_eq!(
            threads
                .iter()
                .map(|thread| (thread.task_id.as_str(), thread.position_in_section()))
                .collect::<Vec<_>>(),
            [("thread-second", Some(-1024)), ("thread-first", Some(0))]
        );
    }

    #[tokio::test]
    async fn new_sections_are_placed_at_top_and_existing_sections_keep_their_rank() {
        let (root, lifecycle) = fixture();
        let first_directory = root.path().join("first");
        let second_directory = root.path().join("second");
        std::fs::create_dir_all(&first_directory).unwrap();
        std::fs::create_dir_all(&second_directory).unwrap();
        let first = task(&lifecycle, "thread-first", &first_directory);
        let second = task(&lifecycle, "thread-second", &second_directory);
        let first_placement = lifecycle
            .claim_at_top(
                managed_task_from_task_record(
                    &first,
                    RunBy::Codex,
                    None,
                    None,
                    NORMAL_SPEED.to_string(),
                    None,
                ),
                &first.title,
                &first,
            )
            .await
            .unwrap();
        let second_placement = lifecycle
            .claim_at_top(
                managed_task_from_task_record(
                    &second,
                    RunBy::Codex,
                    None,
                    None,
                    NORMAL_SPEED.to_string(),
                    None,
                ),
                &second.title,
                &second,
            )
            .await
            .unwrap();

        assert_eq!(
            second_placement.before_section_id.as_deref(),
            Some(first_placement.section.id.as_str())
        );
        let sections = lifecycle
            .store
            .read(|tables| tables.managed_sections())
            .unwrap();
        assert_eq!(
            sections
                .iter()
                .map(|section| section.section_id.as_str())
                .collect::<Vec<_>>(),
            [
                second_placement.section.id.as_str(),
                first_placement.section.id.as_str(),
            ]
        );

        let first_replacement = task(&lifecycle, "thread-first-next", &first_directory);
        let replacement_placement = lifecycle
            .claim_at_top(
                managed_task_from_task_record(
                    &first_replacement,
                    RunBy::Codex,
                    None,
                    None,
                    NORMAL_SPEED.to_string(),
                    None,
                ),
                &first_replacement.title,
                &first_replacement,
            )
            .await
            .unwrap();
        assert_eq!(replacement_placement.section.id, first_placement.section.id);
        assert_eq!(replacement_placement.before_section_id, None);
        assert_eq!(
            lifecycle
                .store
                .read(|tables| tables.managed_sections())
                .unwrap()
                .iter()
                .map(|section| section.section_id.as_str())
                .collect::<Vec<_>>(),
            [
                second_placement.section.id.as_str(),
                first_placement.section.id.as_str(),
            ]
        );
    }

    #[test]
    fn worktree_errors_keep_their_public_archive_contract() {
        let dirty = worktree_api_error(ManagedWorktreeError::Git(git::WorktreeError::Dirty(
            "owned/path".to_string(),
        )));
        assert!(matches!(
            dirty,
            ApiError::BadRequest {
                code: "managed_worktree_dirty",
                ..
            }
        ));

        let transfer_required = worktree_api_error(ManagedWorktreeError::Git(
            git::WorktreeError::DirtyBranchRequiresTransfer {
                branch: "review/pr-42".to_string(),
            },
        ));
        assert!(matches!(
            transfer_required,
            ApiError::BadRequest {
                code: "managed_worktree_invalid",
                message,
            } if message.contains("includeChanges: true")
        ));

        let conflict = ManagedWorktreeState::Archived;
        let error = worktree_api_error(ManagedWorktreeError::Store(
            task_store::TaskStoreError::ManagedWorktreeStateConflict {
                worktree_id: "worktree-1".to_string(),
                actual: conflict.as_str().to_string(),
                expected: ManagedWorktreeState::Ready.as_str().to_string(),
            },
        ));
        assert!(matches!(error, ApiError::Internal(_)));
    }
}
