use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};

use serde::Serialize;

use crate::{
    agent::{
        ThreadStatus,
        claude::ClaudeClient,
        codex::{CodexConnection, CodexThread},
        grok::GrokClient,
    },
    app::error::ApiError,
    app::tasks::sessions::{SessionLifecycle, TaskSessions},
    fs::RootedFs,
    task_store::{
        ManagedSection, ManagedTask, ManagedWorktree, ManagedWorktreeState, RunBy,
        SectionComposerSettings, TaskProvider, TaskStore,
    },
};

use super::sections::DirectoryObservation;
use super::{
    TaskRecord, bots,
    recovery::{self, ActiveTaskRecovery, ActiveTaskRecoveryReason},
};
use crate::agent::Conversation;
use crate::git;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct ActiveTaskSection {
    pub(in crate::app::tasks) id: String,
    pub(in crate::app::tasks) name: String,
    pub(in crate::app::tasks) repository: bool,
    pub(in crate::app::tasks) directory: DirectoryObservation,
    pub(in crate::app::tasks) composer_settings: Option<ActiveTaskComposerSettings>,
    pub(in crate::app::tasks) tasks: Vec<ActiveTask>,
}

/// A pinned Task, with the Section the list names it by.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct ActivePinnedTask {
    pub(in crate::app::tasks) section_id: String,
    pub(in crate::app::tasks) task: ActiveTask,
}

/// A Task as the Active list shows it.
///
/// The list reads nothing else from a Task, so nothing else is sent to it.
/// Task Detail reads its own [`TaskRecord`] when a Task opens.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct ActiveTask {
    pub(in crate::app::tasks) task_id: String,
    pub(in crate::app::tasks) title: String,
    pub(in crate::app::tasks) thread_status: ThreadStatus,
    pub(in crate::app::tasks) background_work: bool,
    pub(in crate::app::tasks) unseen: bool,
    pub(in crate::app::tasks) last_completed_ms: Option<u64>,
    pub(in crate::app::tasks) recency_ms: Option<u64>,
    pub(in crate::app::tasks) updated_ms: u64,
    /// Whether the Task runs in a worktree Caffold made for it.
    pub(in crate::app::tasks) worktree: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct ActiveTaskComposerSettings {
    /// The agent the model and speed belong to.
    pub(in crate::app::tasks) provider: TaskProvider,
    pub(in crate::app::tasks) model: Option<String>,
    pub(in crate::app::tasks) effort: Option<String>,
    pub(in crate::app::tasks) speed: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::app::tasks) permission_mode: Option<String>,
}

impl From<&SectionComposerSettings> for ActiveTaskComposerSettings {
    fn from(last: &SectionComposerSettings) -> Self {
        Self {
            provider: last.provider,
            model: last.settings.model.clone(),
            effort: last.settings.reasoning_effort.clone(),
            speed: last.settings.speed.clone(),
            permission_mode: last.settings.permission_mode.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct ActiveTaskProjection {
    pub(in crate::app::tasks) pinned: Vec<ActivePinnedTask>,
    pub(in crate::app::tasks) sections: Vec<ActiveTaskSection>,
    pub(in crate::app::tasks) unsectioned: Vec<ActiveTaskRecovery>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct ActiveTaskRuntimeSnapshot {
    pub(in crate::app::tasks) tasks: Vec<ActiveTask>,
}

pub(in crate::app::tasks) struct ActiveTaskRuntimeProjection {
    pub(in crate::app::tasks) snapshot: ActiveTaskRuntimeSnapshot,
    pub(in crate::app::tasks) observed_threads: Vec<CodexThread>,
}

pub(in crate::app::tasks) async fn load_cached(
    fs: Arc<RootedFs>,
    store: TaskStore,
) -> Result<ActiveTaskProjection, ApiError> {
    let (listed_sections, active_threads, worktrees) = tokio::task::spawn_blocking(move || {
        store.read(|tables| {
            let with_tasks = tables.sections_with_tasks()?;
            let mut sections = tables.managed_sections()?;
            sections.retain(|section| with_tasks.contains(&section.section_id));
            Ok((
                sections,
                bots::regular_tasks(tables)?,
                tables.managed_worktrees()?,
            ))
        })
    })
    .await
    .map_err(|error| ApiError::Internal(format!("task store worker failed: {error}")))?
    .map_err(|error| ApiError::Internal(error.to_string()))?;

    let sections = listed_sections
        .iter()
        .cloned()
        .map(|section| (section.section_id.clone(), section))
        .collect::<BTreeMap<_, _>>();
    let repository_sections = repository_sections(fs.clone(), &sections).await;
    let section_fs = fs.clone();
    let directory_paths = listed_sections
        .iter()
        .map(|section| (section.section_id.clone(), section.logical_path.clone()))
        .collect::<Vec<_>>();
    let mut directories = tokio::task::spawn_blocking(move || {
        directory_paths
            .into_iter()
            .map(|(id, path)| (id, DirectoryObservation::read(&section_fs, &path)))
            .collect::<BTreeMap<_, _>>()
    })
    .await
    .map_err(|error| ApiError::Internal(format!("Section directory worker failed: {error}")))?;

    let isolated = tasks_in_managed_worktrees(&worktrees);
    let stored_task = |managed: &ManagedTask| {
        ActiveTask::stored(managed, isolated.contains(managed.task_id.as_str()))
    };

    let mut grouped = BTreeMap::<String, Vec<ManagedTask>>::new();
    let mut recovery = Vec::new();
    for managed in active_threads {
        match managed.section_id() {
            Some(section_id) if sections.contains_key(section_id) => {
                grouped
                    .entry(section_id.to_string())
                    .or_default()
                    .push(managed);
            }
            _ => recovery.push(ActiveTaskRecovery::new(
                stored_task(&managed),
                ActiveTaskRecoveryReason::SectionPlacementPending,
            )),
        }
    }

    let mut pinned = Vec::new();
    let projected_sections = listed_sections
        .into_iter()
        .map(|section| {
            let mut threads = Vec::new();
            for managed in grouped.remove(&section.section_id).unwrap_or_default() {
                if managed.pinned() {
                    pinned.push((section.section_id.clone(), managed));
                } else {
                    threads.push(managed);
                }
            }
            threads.sort_by(|left, right| {
                left.position_in_section()
                    .cmp(&right.position_in_section())
                    .then_with(|| left.task_id.cmp(&right.task_id))
            });
            ActiveTaskSection {
                id: section.section_id.clone(),
                directory: directories
                    .remove(&section.section_id)
                    .expect("every listed Section was observed"),
                name: section.logical_path,
                repository: repository_sections.contains(&section.section_id),
                composer_settings: section
                    .last_composer_settings
                    .as_ref()
                    .map(ActiveTaskComposerSettings::from),
                tasks: threads.iter().map(&stored_task).collect(),
            }
        })
        .collect::<Vec<_>>();

    recovery.sort_by(|left, right| {
        right
            .activity_ms()
            .cmp(&left.activity_ms())
            .then_with(|| left.task_id.cmp(&right.task_id))
    });
    pinned.sort_by(|(_, left), (_, right)| {
        left.pin_position()
            .cmp(&right.pin_position())
            .then_with(|| left.task_id.cmp(&right.task_id))
    });
    Ok(ActiveTaskProjection {
        pinned: pinned
            .iter()
            .map(|(section_id, managed)| ActivePinnedTask {
                section_id: section_id.clone(),
                task: stored_task(managed),
            })
            .collect(),
        sections: projected_sections,
        unsectioned: recovery,
    })
}

pub(in crate::app::tasks) async fn load_runtime_snapshot(
    store: TaskStore,
    sessions: &TaskSessions,
    codex: Option<&CodexConnection>,
    claude: &ClaudeClient,
    grok: &GrokClient,
) -> Result<ActiveTaskRuntimeProjection, ApiError> {
    let (managed, worktrees) = tokio::task::spawn_blocking(move || {
        store.read(|tables| Ok((bots::regular_tasks(tables)?, tables.managed_worktrees()?)))
    })
    .await
    .map_err(|error| ApiError::Internal(format!("task store worker failed: {error}")))?
    .map_err(|error| ApiError::Internal(error.to_string()))?;
    Ok(observe_tasks(&managed, &worktrees, sessions, codex, claude, grok).await)
}

pub(super) async fn observe_tasks(
    managed: &[ManagedTask],
    worktrees: &[ManagedWorktree],
    sessions: &TaskSessions,
    codex: Option<&CodexConnection>,
    claude: &ClaudeClient,
    grok: &GrokClient,
) -> ActiveTaskRuntimeProjection {
    let managed = managed
        .iter()
        .map(|thread| (thread.task_id.clone(), thread))
        .collect::<BTreeMap<_, _>>();
    if managed.is_empty() {
        return ActiveTaskRuntimeProjection {
            snapshot: ActiveTaskRuntimeSnapshot { tasks: Vec::new() },
            observed_threads: Vec::new(),
        };
    }

    // Codex answers only for Codex's own Tasks, and only through a connection
    // already in hand: the list waits for no agent.
    let has_codex_tasks = managed
        .values()
        .any(|managed| matches!(managed.run_by, RunBy::Codex));
    let codex = codex.filter(|_| has_codex_tasks);
    if has_codex_tasks && codex.is_none() {
        eprintln!("Codex is not connected for the Task list; Codex Tasks keep their Caffold rows");
    }
    if let Some(connection) = codex {
        for managed in managed.values() {
            // Codex's bookkeeping, for Codex's threads. A Claude session counts
            // its connections as one fixed generation of its own, and Codex's
            // count must not be stamped over it.
            if matches!(managed.run_by, RunBy::Codex) {
                sessions
                    .track_listed_codex_thread(connection.generation, &managed.task_id)
                    .await;
            }
        }
    }

    let isolated = tasks_in_managed_worktrees(worktrees);
    let observed_task = |managed: &ManagedTask, conversation: &Conversation| {
        ActiveTask::observed(
            managed,
            conversation,
            isolated.contains(managed.task_id.as_str()),
        )
    };

    let mut tasks = Vec::new();
    let mut observed_threads = Vec::new();
    for thread in listed_codex_threads(codex).await {
        let Some(managed) = managed.get(&thread.id) else {
            continue;
        };
        tasks.push(observed_task(managed, &Conversation::from(&thread)));
        observed_threads.push(thread);
    }

    // Codex answers for every thread it has in one list. Claude has no list to
    // ask for, and is not asked for one: what it has is the conversations being
    // watched — the runner's live sessions are taken up when this process
    // starts, and viewers hold the rest. A conversation nobody is watching is
    // not doing anything, so the stored row a person sees instead of these is
    // not hiding anything live.
    for &managed in managed.values() {
        let Some(conversation) = watched_task_conversation(managed, sessions, claude, grok).await
        else {
            continue;
        };
        tasks.push(observed_task(managed, &conversation));
    }

    tasks.sort_by(|left, right| left.task_id.cmp(&right.task_id));
    observed_threads.sort_by(|left, right| left.id.cmp(&right.id));
    ActiveTaskRuntimeProjection {
        snapshot: ActiveTaskRuntimeSnapshot { tasks },
        observed_threads,
    }
}

/// Live observations for agents whose Tasks are listed from their watched conversations.
pub(in crate::app::tasks) async fn watched_task_conversation(
    managed: &ManagedTask,
    sessions: &TaskSessions,
    claude: &ClaudeClient,
    grok: &GrokClient,
) -> Option<Conversation> {
    match &managed.run_by {
        RunBy::Codex => None, // Codex lists its threads in one request.
        RunBy::Claude { .. } => claude.watched_conversation(&managed.task_id).await,
        RunBy::Grok { .. } => grok.watched_conversation(&managed.task_id).await,
        RunBy::Antigravity { .. }
        | RunBy::Goose { .. }
        | RunBy::Copilot { .. }
        | RunBy::Muse { .. } => sessions
            .snapshot(&managed.task_id)
            .await
            .filter(|snapshot| snapshot.lifecycle == SessionLifecycle::Subscribed)
            .and_then(|snapshot| snapshot.conversation),
    }
}

/// Every thread Codex lists, or none when Codex cannot be asked or its list
/// does not come to an end.
///
/// A Codex Task left out keeps its stored row, as a conversation nobody is
/// watching does: an agent that cannot answer costs its own rows, not the list.
pub(in crate::app::tasks) async fn listed_codex_threads(
    codex: Option<&CodexConnection>,
) -> Vec<CodexThread> {
    let Some(connection) = codex else {
        return Vec::new();
    };
    match recovery::list_all_global_threads(&connection.client).await {
        Ok(threads) => threads,
        Err(error) => {
            eprintln!(
                "failed to list Codex threads for the Task list; Codex Tasks keep their Caffold rows: {error}"
            );
            Vec::new()
        }
    }
}

impl ActiveTask {
    /// A Task as its row describes it, before any agent has answered for it.
    pub(in crate::app::tasks) fn stored(managed: &ManagedTask, worktree: bool) -> Self {
        let activity_ms = managed
            .last_observed_recency_ms
            .unwrap_or(managed.claimed_at_ms);
        Self {
            task_id: managed.task_id.clone(),
            title: managed.display_name.clone(),
            thread_status: ThreadStatus::NotLoaded,
            background_work: false,
            unseen: managed.unseen(),
            last_completed_ms: managed.last_completed_at_ms,
            recency_ms: Some(activity_ms),
            updated_ms: activity_ms,
            worktree,
        }
    }

    /// A Task as its agent reports it now, named and marked by its row.
    pub(in crate::app::tasks) fn observed(
        managed: &ManagedTask,
        conversation: &Conversation,
        worktree: bool,
    ) -> Self {
        Self {
            task_id: managed.task_id.clone(),
            title: managed.display_name.clone(),
            thread_status: conversation.status.clone(),
            background_work: conversation.background_work.is_active(),
            unseen: managed.unseen(),
            last_completed_ms: managed.last_completed_at_ms,
            recency_ms: conversation.recency_at_ms,
            updated_ms: conversation.updated_at_ms,
            worktree,
        }
    }

    /// The Active-list view of a Task record built for Task Detail or for a
    /// Task mutation.
    pub(in crate::app::tasks) fn of(task: &TaskRecord, worktree: bool) -> Self {
        Self {
            task_id: task.task_id.clone(),
            title: task.title.clone(),
            thread_status: task.thread_status.clone(),
            background_work: task.background_work,
            unseen: task.unseen,
            last_completed_ms: task.last_completed_ms,
            recency_ms: task.recency_ms,
            updated_ms: task.updated_ms,
            worktree,
        }
    }

    fn activity_ms(&self) -> u64 {
        self.recency_ms.unwrap_or(self.updated_ms)
    }
}

/// Whether a managed worktree record puts its Task in a worktree Caffold made.
///
/// Only a ready record does. A worktree made outside Caffold has no record, so
/// it never counts.
pub(in crate::app::tasks) fn isolates_task(worktree: &ManagedWorktree) -> bool {
    worktree.state == ManagedWorktreeState::Ready
}

/// Whether one Task runs in a worktree Caffold made, read from its record.
pub(in crate::app::tasks) async fn runs_in_managed_worktree(
    store: &TaskStore,
    task_id: &str,
) -> Result<bool, ApiError> {
    let store = store.clone();
    let task_id = task_id.to_string();
    let worktree = tokio::task::spawn_blocking(move || store.worktree_for_task(&task_id))
        .await
        .map_err(|error| ApiError::Internal(format!("task store worker failed: {error}")))?
        .map_err(|error| ApiError::Internal(error.to_string()))?;
    Ok(worktree.as_ref().is_some_and(isolates_task))
}

pub(super) fn tasks_in_managed_worktrees(worktrees: &[ManagedWorktree]) -> HashSet<&str> {
    worktrees
        .iter()
        .filter(|worktree| isolates_task(worktree))
        .filter_map(|worktree| worktree.task_id.as_deref())
        .collect()
}

async fn repository_sections(
    fs: Arc<RootedFs>,
    sections: &BTreeMap<String, ManagedSection>,
) -> HashSet<String> {
    let sections = sections
        .values()
        .map(|section| (section.section_id.clone(), section.logical_path.clone()))
        .collect::<Vec<_>>();
    tokio::task::spawn_blocking(move || {
        sections
            .into_iter()
            .filter_map(|(section_id, logical_path)| {
                fs.absolute_directory_path(&logical_path)
                    .ok()
                    .and_then(|path| git::repository_for(&path))
                    .map(|_| section_id)
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::time::Duration;

    use super::*;
    use crate::agent;
    use crate::agent::codex::{CodexThreadClient, MockCodexResponse};
    use crate::app::tasks::{
        recovery, sessions,
        test_support::{record_managed_worktree, task_thread_list},
    };
    use crate::task_store::{ComposerSettings, RunBy};

    fn fixture() -> (tempfile::TempDir, Arc<RootedFs>, TaskStore) {
        let root = tempfile::tempdir().unwrap();
        let store = TaskStore::memory().unwrap();
        let fs = Arc::new(RootedFs::new(root.path()).unwrap());
        (root, fs, store)
    }

    fn claim_at_top(
        store: &TaskStore,
        thread_id: &str,
        display_name: &str,
        recency_ms: u64,
        section_id: &str,
        logical_path: &str,
        section_position: i64,
    ) {
        store
            .transaction(|tables| {
                let section = ManagedSection {
                    section_id: section_id.to_string(),
                    logical_path: logical_path.to_string(),
                    position: section_position,
                    last_composer_settings: None,
                };
                tables.upsert_managed_section(&section)?;
                tables.claim_managed_task_at_top(
                    ManagedTask::new(thread_id, RunBy::Codex, Some(recency_ms), None, None),
                    display_name,
                    &section.section_id,
                    recency_ms,
                )
            })
            .unwrap();
    }

    fn cached_rows(store: &TaskStore) -> (Vec<ManagedSection>, Vec<ManagedTask>) {
        store
            .read(|tables| Ok((tables.managed_sections()?, tables.active_managed_tasks()?)))
            .unwrap()
    }

    /// A Claude client watching one conversation the stand-in already greeted.
    async fn watching_a_claude_conversation(thread_id: &str, cwd: &str) -> ClaudeClient {
        let (claude, runner) = agent::claude::ClaudeClient::mock();
        runner
            .greet_next_session_with(vec![serde_json::json!({
                "type": "system",
                "subtype": "init",
                "session_id": thread_id,
                "cwd": cwd,
                "model": "claude-opus-5",
                "permissionMode": "default",
                "claude_code_version": "9.9.9",
            })])
            .await;
        claude
            .open_conversation(thread_id, cwd, None, &Default::default())
            .await
            .expect("the conversation opens");
        claude
    }

    fn an_empty_codex(generation: u64) -> CodexConnection {
        CodexConnection {
            client: CodexThreadClient::mock(vec![MockCodexResponse::ok(
                "thread/list",
                serde_json::json!({ "data": [], "nextCursor": null, "backwardsCursor": null }),
            )]),
            generation,
        }
    }

    #[tokio::test]
    async fn a_watched_claude_conversations_background_work_reaches_its_row() {
        let store = TaskStore::memory().unwrap();
        let cwd = "/Users/example/project";
        store
            .claim(
                ManagedTask::new(
                    "claude-1",
                    RunBy::Claude {
                        cwd: cwd.to_string(),
                        config_dir: None,
                    },
                    Some(500),
                    None,
                    None,
                ),
                500,
            )
            .unwrap();

        let (claude, runner) = agent::claude::ClaudeClient::mock();
        runner
            .greet_next_session_with(vec![serde_json::json!({
                "type": "system",
                "subtype": "background_tasks_changed",
                "tasks": [{ "task_id": "b4muz4nik", "task_type": "local_bash", "description": "sleep 8" }],
                "session_id": "claude-1",
            })])
            .await;
        claude
            .open_conversation("claude-1", cwd, None, &Default::default())
            .await
            .expect("the conversation opens");
        tokio::time::timeout(Duration::from_secs(2), async {
            while !claude
                .watched_conversation("claude-1")
                .await
                .is_some_and(|conversation| conversation.background_work.is_active())
            {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("Claude's set of background tasks is read");

        let projection = load_runtime_snapshot(
            store,
            &sessions::TaskSessions::default(),
            Some(&an_empty_codex(1)),
            &claude,
            &agent::grok::GrokClient::unreachable(),
        )
        .await
        .unwrap();

        let row = projection
            .snapshot
            .tasks
            .iter()
            .find(|task| task.task_id == "claude-1")
            .expect("the watched conversation is a row");
        assert!(row.background_work);
    }

    #[tokio::test]
    async fn runtime_snapshot_shows_a_claude_conversation_somebody_is_watching() {
        // The list is drawn from this snapshot, and Codex's thread list is only
        // Codex's answer. A working Claude Task left out of it reads as nothing
        // for exactly as long as it is working — the one stretch a person is
        // deciding whether it needs them.
        let store = TaskStore::memory().unwrap();
        let cwd = "/Users/example/project";
        store
            .claim(
                ManagedTask::new(
                    "claude-1",
                    RunBy::Claude {
                        cwd: cwd.to_string(),
                        config_dir: None,
                    },
                    Some(500),
                    None,
                    None,
                ),
                500,
            )
            .unwrap();
        let claude = watching_a_claude_conversation("claude-1", cwd).await;
        claude
            .start_turn("claude-1", "keep going", &[], &Default::default())
            .await
            .expect("the turn starts");

        let projection = load_runtime_snapshot(
            store,
            &sessions::TaskSessions::default(),
            Some(&an_empty_codex(1)),
            &claude,
            &agent::grok::GrokClient::unreachable(),
        )
        .await
        .unwrap();

        let row = projection
            .snapshot
            .tasks
            .iter()
            .find(|task| task.task_id == "claude-1")
            .expect("the watched conversation is a row");
        assert_eq!(
            row.thread_status,
            ThreadStatus::Active {
                active_flags: Vec::new(),
            }
        );
    }

    #[tokio::test]
    async fn a_list_load_on_a_newer_codex_connection_leaves_claude_sessions_alone() {
        // Generations are Codex's count of its own connections; the listing
        // bookkeeping stamps them onto the threads it lists. A Claude session
        // carries the one fixed generation its kind stands for, and a startup
        // take-up holds no lease — so stamping it with Codex's count would wipe
        // it on the first list load after a Codex restart, and every report it
        // makes afterwards would be dropped as belonging to an old connection.
        let store = TaskStore::memory().unwrap();
        let cwd = "/Users/example/project";
        store
            .claim(
                ManagedTask::new(
                    "claude-1",
                    RunBy::Claude {
                        cwd: cwd.to_string(),
                        config_dir: None,
                    },
                    Some(500),
                    None,
                    None,
                ),
                500,
            )
            .unwrap();
        let claude = watching_a_claude_conversation("claude-1", cwd).await;
        let sessions = sessions::TaskSessions::default();
        sessions
            .ensure_subscribed(&claude.driver(cwd, None), 1, "claude-1")
            .await
            .expect("the Claude session subscribes on its own generation");

        // Codex has restarted: its connection count moved past Claude's fixed
        // generation, and the list is loaded again.
        let projection = load_runtime_snapshot(
            store,
            &sessions,
            Some(&an_empty_codex(2)),
            &claude,
            &agent::grok::GrokClient::unreachable(),
        )
        .await
        .unwrap();

        assert!(
            projection
                .snapshot
                .tasks
                .iter()
                .any(|task| task.task_id == "claude-1"),
            "the watched conversation is still a row"
        );
        let snapshot = sessions
            .snapshot("claude-1")
            .await
            .expect("the session is still known");
        assert_eq!(
            snapshot.lifecycle,
            sessions::SessionLifecycle::Subscribed,
            "and was not swept by Codex's count"
        );
        assert_eq!(snapshot.generation, 1, "its own generation, not Codex's");
    }

    #[tokio::test]
    async fn runtime_snapshot_leaves_an_unwatched_claude_task_to_its_stored_row() {
        // A conversation nobody is watching is not doing anything — the agent
        // only works while a turn runs, and a turn only runs on a session — so
        // the stored row stands, and nothing is started to improve on it.
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new(
                    "claude-quiet",
                    RunBy::Claude {
                        cwd: "/Users/example/project".to_string(),
                        config_dir: None,
                    },
                    Some(500),
                    None,
                    None,
                ),
                500,
            )
            .unwrap();
        let (claude, _runner) = agent::claude::ClaudeClient::mock();

        let projection = load_runtime_snapshot(
            store,
            &sessions::TaskSessions::default(),
            Some(&an_empty_codex(1)),
            &claude,
            &agent::grok::GrokClient::unreachable(),
        )
        .await
        .unwrap();

        assert!(
            projection.snapshot.tasks.is_empty(),
            "nothing live to say: {:?}",
            projection.snapshot.tasks
        );
    }

    #[tokio::test]
    async fn runtime_snapshot_marks_a_task_from_its_managed_worktree_record_alone() {
        // The record is Caffold's own account of the worktree it made, so the
        // mark needs no look at the directory, which here does not exist.
        let store = TaskStore::memory().unwrap();
        let cwd = "/Users/example/project";
        store
            .claim(
                ManagedTask::new(
                    "claude-isolated",
                    RunBy::Claude {
                        cwd: cwd.to_string(),
                        config_dir: None,
                    },
                    Some(500),
                    None,
                    None,
                ),
                500,
            )
            .unwrap();
        record_managed_worktree(&store, "claude-isolated", ManagedWorktreeState::Ready);
        let claude = watching_a_claude_conversation("claude-isolated", cwd).await;

        let projection = load_runtime_snapshot(
            store,
            &sessions::TaskSessions::default(),
            Some(&an_empty_codex(1)),
            &claude,
            &agent::grok::GrokClient::unreachable(),
        )
        .await
        .unwrap();

        let row = projection
            .snapshot
            .tasks
            .iter()
            .find(|task| task.task_id == "claude-isolated")
            .expect("the watched conversation is a row");
        assert!(row.worktree);
    }

    /// A Codex Task and a Claude Task whose conversation is being watched.
    async fn a_codex_task_and_a_watched_claude_task(store: &TaskStore) -> ClaudeClient {
        let cwd = "/Users/example/project";
        store
            .claim(
                ManagedTask::new("codex-1", RunBy::Codex, Some(400), None, None),
                400,
            )
            .unwrap();
        store
            .claim(
                ManagedTask::new(
                    "claude-1",
                    RunBy::Claude {
                        cwd: cwd.to_string(),
                        config_dir: None,
                    },
                    Some(500),
                    None,
                    None,
                ),
                500,
            )
            .unwrap();
        watching_a_claude_conversation("claude-1", cwd).await
    }

    fn row_ids(projection: &ActiveTaskRuntimeProjection) -> Vec<&str> {
        projection
            .snapshot
            .tasks
            .iter()
            .map(|task| task.task_id.as_str())
            .collect()
    }

    #[tokio::test]
    async fn runtime_snapshot_without_codex_leaves_codex_tasks_to_their_stored_rows() {
        // Codex being unavailable costs the list its own rows and nothing else.
        let store = TaskStore::memory().unwrap();
        let claude = a_codex_task_and_a_watched_claude_task(&store).await;
        let sessions = sessions::TaskSessions::default();

        let projection = load_runtime_snapshot(
            store,
            &sessions,
            None,
            &claude,
            &agent::grok::GrokClient::unreachable(),
        )
        .await
        .unwrap();

        assert_eq!(row_ids(&projection), ["claude-1"]);
        assert!(projection.observed_threads.is_empty());
        assert!(
            sessions.snapshot("codex-1").await.is_none(),
            "no Codex bookkeeping without a Codex connection"
        );
    }

    #[tokio::test]
    async fn a_codex_list_that_does_not_end_leaves_only_the_codex_rows_out() {
        let store = TaskStore::memory().unwrap();
        let claude = a_codex_task_and_a_watched_claude_task(&store).await;
        let thread =
            task_thread_list("codex-1", Path::new("/Users/example/project"))["data"][0].clone();
        let codex = CodexConnection {
            client: CodexThreadClient::mock(vec![
                MockCodexResponse::ok(
                    "thread/list",
                    serde_json::json!({
                        "data": [thread],
                        "nextCursor": "repeated",
                        "backwardsCursor": null,
                    }),
                ),
                MockCodexResponse::ok(
                    "thread/list",
                    serde_json::json!({
                        "data": [],
                        "nextCursor": "repeated",
                        "backwardsCursor": null,
                    }),
                ),
            ]),
            generation: 1,
        };

        let projection = load_runtime_snapshot(
            store,
            &sessions::TaskSessions::default(),
            Some(&codex),
            &claude,
            &agent::grok::GrokClient::unreachable(),
        )
        .await
        .unwrap();

        assert_eq!(
            row_ids(&projection),
            ["claude-1"],
            "the page Codex did answer is not taken for its whole list"
        );
        assert!(projection.observed_threads.is_empty());
    }

    #[tokio::test]
    async fn cached_projection_uses_persisted_section_and_task_positions() {
        let (_root, fs, store) = fixture();
        claim_at_top(
            &store,
            "older-1",
            "Older one",
            100,
            "section-b",
            "Workspace/b",
            0,
        );
        claim_at_top(
            &store,
            "older-0",
            "Older zero",
            200,
            "section-b",
            "Workspace/b",
            0,
        );
        claim_at_top(
            &store,
            "newer",
            "Newer",
            300,
            "section-a",
            "Workspace/a",
            1024,
        );
        store
            .transaction(|tables| {
                tables.update_managed_section_composer_settings(
                    "section-b",
                    TaskProvider::Codex,
                    &ComposerSettings {
                        model: Some("gpt-section".to_string()),
                        reasoning_effort: Some("xhigh".to_string()),
                        speed: "ultrafast".to_string(),
                        permission_mode: None,
                    },
                )?;
                Ok(())
            })
            .unwrap();

        let before = cached_rows(&store);
        let projection = load_cached(fs, store.clone()).await.unwrap();
        let after = cached_rows(&store);

        assert_eq!(before, after);
        assert_eq!(
            projection
                .sections
                .iter()
                .map(|section| section.id.as_str())
                .collect::<Vec<_>>(),
            ["section-b", "section-a"]
        );
        assert_eq!(
            projection.sections[0]
                .tasks
                .iter()
                .map(|task| task.title.as_str())
                .collect::<Vec<_>>(),
            ["Older zero", "Older one"]
        );
        assert_eq!(
            projection.sections[0].composer_settings,
            Some(ActiveTaskComposerSettings {
                provider: TaskProvider::Codex,
                model: Some("gpt-section".to_string()),
                effort: Some("xhigh".to_string()),
                speed: "ultrafast".to_string(),
                permission_mode: None,
            })
        );
        assert_eq!(projection.sections[1].composer_settings, None);
        assert!(
            projection
                .sections
                .iter()
                .flat_map(|section| &section.tasks)
                .all(|task| task.thread_status == ThreadStatus::NotLoaded)
        );
    }

    #[tokio::test]
    async fn cached_projection_lists_pinned_tasks_first_and_keeps_their_sections() {
        let (_root, fs, store) = fixture();
        for (thread_id, recency_ms) in [("a-1", 100), ("a-2", 200)] {
            claim_at_top(
                &store,
                thread_id,
                thread_id,
                recency_ms,
                "section-a",
                "Workspace/a",
                0,
            );
        }
        claim_at_top(&store, "b-1", "b-1", 300, "section-b", "Workspace/b", 1024);
        store
            .transaction(|tables| {
                tables.pin_managed_task("a-1")?;
                tables.pin_managed_task("b-1")?;
                Ok(())
            })
            .unwrap();

        let projection = load_cached(fs, store).await.unwrap();

        assert_eq!(
            projection
                .pinned
                .iter()
                .map(|pinned| (pinned.section_id.as_str(), pinned.task.title.as_str()))
                .collect::<Vec<_>>(),
            [("section-b", "b-1"), ("section-a", "a-1")]
        );
        assert_eq!(
            projection
                .sections
                .iter()
                .map(|section| (
                    section.id.as_str(),
                    section
                        .tasks
                        .iter()
                        .map(|task| task.title.as_str())
                        .collect::<Vec<_>>()
                ))
                .collect::<Vec<_>>(),
            [("section-a", vec!["a-2"]), ("section-b", vec![])],
            "a Section whose Tasks are all pinned stays listed"
        );
        assert!(projection.unsectioned.is_empty());
    }

    #[tokio::test]
    async fn cached_projection_lists_a_section_while_an_archived_task_belongs_to_it() {
        let (_root, fs, store) = fixture();
        claim_at_top(&store, "a-1", "a-1", 100, "section-a", "Workspace/a", 0);
        claim_at_top(&store, "b-1", "b-1", 200, "section-b", "Workspace/b", 1024);
        for thread_id in ["a-1", "b-1"] {
            store.archive(thread_id, 300).unwrap();
        }
        store
            .transaction(|tables| tables.delete_archived_managed_task("b-1"))
            .unwrap();

        let projection = load_cached(fs, store).await.unwrap();

        assert_eq!(
            projection
                .sections
                .iter()
                .map(|section| (section.id.as_str(), section.tasks.len()))
                .collect::<Vec<_>>(),
            [("section-a", 0)],
            "the Section lists no archived row, and one without Tasks is not listed"
        );
        assert!(projection.pinned.is_empty());
        assert!(projection.unsectioned.is_empty());
    }

    #[tokio::test]
    async fn cached_projection_keeps_unplaced_rows_visible_for_explicit_recovery() {
        let (_root, fs, store) = fixture();
        store
            .claim(
                ManagedTask::new("unplaced", RunBy::Codex, Some(500), None, None),
                500,
            )
            .unwrap();

        let projection = load_cached(fs, store).await.unwrap();

        assert!(projection.sections.is_empty());
        assert_eq!(projection.unsectioned.len(), 1);
        assert_eq!(projection.unsectioned[0].title, "Thread unplaced");
        assert_eq!(
            projection.unsectioned[0].recovery.actions,
            [
                recovery::ActiveTaskRecoveryAction::RestoreToActive,
                recovery::ActiveTaskRecoveryAction::Recheck,
            ]
        );
    }

    #[tokio::test]
    async fn cached_projection_marks_only_tasks_whose_managed_worktree_is_ready() {
        let (_root, fs, store) = fixture();
        claim_at_top(&store, "isolated", "Isolated", 300, "section-a", "a", 0);
        claim_at_top(&store, "isolating", "Isolating", 200, "section-a", "a", 0);
        claim_at_top(&store, "plain", "Plain", 100, "section-a", "a", 0);
        store
            .claim(
                ManagedTask::new("unplaced", RunBy::Codex, Some(50), None, None),
                50,
            )
            .unwrap();
        record_managed_worktree(&store, "isolated", ManagedWorktreeState::Ready);
        record_managed_worktree(&store, "isolating", ManagedWorktreeState::Creating);
        record_managed_worktree(&store, "unplaced", ManagedWorktreeState::Ready);

        let projection = load_cached(fs, store).await.unwrap();

        let marked = |thread_id: &str| {
            projection
                .pinned
                .iter()
                .map(|pinned| &pinned.task)
                .chain(
                    projection
                        .sections
                        .iter()
                        .flat_map(|section| &section.tasks),
                )
                .chain(projection.unsectioned.iter().map(|recovery| &recovery.task))
                .find(|task| task.task_id == thread_id)
                .unwrap_or_else(|| panic!("{thread_id} is listed"))
                .worktree
        };
        assert!(marked("isolated"));
        assert!(
            !marked("isolating"),
            "a worktree still being made does not hold the Task yet"
        );
        assert!(!marked("plain"));
        assert!(
            marked("unplaced"),
            "a row waiting for recovery carries the same mark"
        );
    }

    #[tokio::test]
    async fn repository_presentation_is_derived_without_persisting_it() {
        let (root, fs, store) = fixture();
        let repository = root.path().join("repository");
        std::fs::create_dir(&repository).unwrap();
        let output = std::process::Command::new("git")
            .arg("init")
            .arg(&repository)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        claim_at_top(
            &store,
            "repository-task",
            "Repository task",
            100,
            "section-repository",
            "repository",
            0,
        );
        let before = cached_rows(&store);

        let projection = load_cached(fs, store.clone()).await.unwrap();

        assert!(projection.sections[0].repository);
        assert_eq!(cached_rows(&store), before);
    }
}
