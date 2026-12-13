use crate::agent::BackgroundWork;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use super::events::{TaskEventRecord, non_empty_string};
use super::worktrees::inspect_ready_worktree;
use crate::{
    agent::{Conversation, ThreadStatus, TurnStatus},
    app::error::ApiError,
    fs::RootedFs,
    git,
    task_store::{ManagedTask, ManagedWorktreeState, TaskStore},
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct TaskRecord {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(in crate::app::tasks) bot_id: Option<String>,
    pub(in crate::app::tasks) id: String,
    pub(in crate::app::tasks) thread_id: String,
    pub(in crate::app::tasks) conversation_available: bool,
    pub(in crate::app::tasks) title: String,
    pub(in crate::app::tasks) preview: String,
    pub(in crate::app::tasks) thread_status: ThreadStatus,
    pub(in crate::app::tasks) background_work: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(in crate::app::tasks) background_blocks_archive: bool,
    pub(in crate::app::tasks) latest_turn_status: Option<TurnStatus>,
    pub(in crate::app::tasks) active_turn: Option<TaskActiveTurn>,
    pub(in crate::app::tasks) cwd: String,
    pub(in crate::app::tasks) cwd_path: Option<String>,
    pub(in crate::app::tasks) relative_cwd: String,
    pub(in crate::app::tasks) worktree: Option<TaskWorktreeContext>,
    pub(in crate::app::tasks) created_ms: u64,
    pub(in crate::app::tasks) updated_ms: u64,
    pub(in crate::app::tasks) recency_ms: Option<u64>,
    pub(in crate::app::tasks) last_completed_ms: Option<u64>,
    pub(in crate::app::tasks) last_event_summary: Option<String>,
    pub(in crate::app::tasks) unseen: bool,
    /// The config directory a Claude Task runs under, when it is not Claude's
    /// default. Caffold's row says it, so it is filled where the row is read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(in crate::app::tasks) claude_config_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct TaskActiveTurn {
    pub(in crate::app::tasks) id: String,
    pub(in crate::app::tasks) started_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct TaskWorktreeContext {
    pub(in crate::app::tasks) root_path: String,
    pub(in crate::app::tasks) repository_root_path: String,
    pub(in crate::app::tasks) branch: Option<String>,
    pub(in crate::app::tasks) head_sha: String,
    pub(in crate::app::tasks) relative_cwd: String,
    pub(in crate::app::tasks) linked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::app::tasks) struct ResolvedTaskCwd {
    pub(in crate::app::tasks) canonical_cwd: PathBuf,
    pub(in crate::app::tasks) logical_cwd: Option<String>,
    pub(in crate::app::tasks) worktree: Option<TaskWorktreeContext>,
    pub(in crate::app::tasks) worktree_root: Option<PathBuf>,
    pub(in crate::app::tasks) repository_common_dir: Option<PathBuf>,
}

pub(in crate::app::tasks) fn task_record_from_conversation(
    conversation: &Conversation,
    events: &[TaskEventRecord],
    resolved_cwd: Option<&ResolvedTaskCwd>,
) -> TaskRecord {
    let thread_id = conversation.id.as_str();
    let cwd = conversation.cwd.clone();
    let title = conversation_display_name(conversation);
    let preview = conversation.preview.clone();
    let thread_status = conversation.status.clone();
    let last_event_summary = events
        .last()
        .map(|event| event.summary.clone())
        .or_else(|| non_empty_string(Some(&preview)));
    TaskRecord {
        bot_id: None,
        id: thread_id.to_string(),
        thread_id: thread_id.to_string(),
        conversation_available: true,
        title,
        preview,
        thread_status,
        background_work: conversation.background_work.is_active(),
        background_blocks_archive: conversation.background_work.blocks_archive(),
        latest_turn_status: None,
        active_turn: None,
        cwd_path: resolved_cwd.and_then(|resolved| resolved.logical_cwd.clone()),
        relative_cwd: resolved_cwd
            .and_then(|resolved| resolved.logical_cwd.clone())
            .unwrap_or_else(|| cwd.clone()),
        worktree: resolved_cwd.and_then(|resolved| resolved.worktree.clone()),
        cwd,
        created_ms: conversation.created_at_ms,
        updated_ms: conversation.updated_at_ms,
        recency_ms: conversation.recency_at_ms,
        last_completed_ms: None,
        last_event_summary,
        unseen: false,
        claude_config_dir: None,
    }
}

pub(in crate::app::tasks) fn apply_managed_task_metadata(
    task: &mut TaskRecord,
    managed: &ManagedTask,
) {
    task.title = managed.display_name.clone();
    task.claude_config_dir = managed.run_by.claude_config_dir().map(str::to_string);
    task.last_completed_ms = task.last_completed_ms.max(managed.last_completed_at_ms);
    task.unseen = task.last_completed_ms.is_some_and(|completed_ms| {
        managed
            .last_seen_activity_ms
            .is_none_or(|seen_ms| seen_ms < completed_ms)
    });
}

/// What Caffold's own row says about a conversation, for an agent that cannot
/// be asked without being started.
///
/// The recorded working directory supplies the Section and worktree context
/// while the provider has no live observation to offer.
pub(in crate::app::tasks) fn conversation_from_row(
    managed: &ManagedTask,
) -> Result<Conversation, ApiError> {
    let Some(cwd) = managed.run_by.cwd() else {
        return Err(ApiError::Internal(format!(
            "no agent answered for Task {}",
            managed.task_id
        )));
    };
    let seen_at_ms = managed
        .last_observed_recency_ms
        .or(managed.archived_at_ms)
        .unwrap_or(managed.claimed_at_ms);
    Ok(Conversation {
        id: managed.task_id.clone(),
        title: Some(managed.display_name.clone()),
        preview: String::new(),
        status: ThreadStatus::NotLoaded,
        background_work: BackgroundWork::None,
        cwd: cwd.to_string(),
        transcript_path: None,
        created_at_ms: seen_at_ms,
        updated_at_ms: seen_at_ms,
        recency_at_ms: Some(seen_at_ms),
        turns: Vec::new(),
    })
}

pub(in crate::app::tasks) fn conversation_display_name(conversation: &Conversation) -> String {
    non_empty_string(conversation.title.as_deref())
        .or_else(|| non_empty_string(Some(conversation.preview.as_str())))
        .unwrap_or_else(|| format!("Thread {}", short_thread_id(&conversation.id)))
}

pub(in crate::app::tasks) fn apply_turn_states_projection(
    task: &mut TaskRecord,
    turns: &[crate::agent::TurnState],
) {
    task.latest_turn_status = turns.last().map(|turn| turn.status);
    task.last_completed_ms = turns.iter().filter_map(|turn| turn.completed_at_ms).max();
    // The active turn is a control pointer rather than a second source of
    // status: it is offered only while the thread itself says it is active.
    task.active_turn = if matches!(task.thread_status, ThreadStatus::Active { .. }) {
        turns
            .last()
            .filter(|turn| turn.status == TurnStatus::InProgress && !turn.id.is_empty())
            .map(|turn| TaskActiveTurn {
                id: turn.id.clone(),
                started_at_ms: turn.started_at_ms,
            })
    } else {
        None
    };
}

pub(in crate::app::tasks) fn task_activity_ms(task: &TaskRecord) -> u64 {
    task.recency_ms
        .unwrap_or_else(|| task.updated_ms.max(task.created_ms))
}

pub(in crate::app::tasks) fn managed_task_record(
    fs: &RootedFs,
    store: &TaskStore,
    conversation: Conversation,
) -> Result<TaskRecord, ApiError> {
    let (conversation, resolved) = project_managed_worktree_cwd(fs, store, conversation)?;
    Ok(task_record_from_conversation(
        &conversation,
        &[],
        resolved.as_ref(),
    ))
}

/// Point a conversation at the worktree Caffold moved it into.
///
/// An agent reports the directory it was started in, which is no longer where
/// the work happens once a Task has been isolated. Everything downstream — Git,
/// review, file links — resolves from this one field.
pub(in crate::app::tasks) fn project_managed_worktree_cwd(
    fs: &RootedFs,
    store: &TaskStore,
    mut conversation: Conversation,
) -> Result<(Conversation, Option<ResolvedTaskCwd>), ApiError> {
    let worktree = store
        .worktree_for_task(&conversation.id)
        .map_err(|error| ApiError::Internal(error.to_string()))?;
    if let Some(worktree) = worktree
        && worktree.state == ManagedWorktreeState::Ready
    {
        let checkout = inspect_ready_worktree(&worktree).map_err(|error| ApiError::BadRequest {
            code: "managed_worktree_unavailable",
            message: format!(
                "the managed worktree is unavailable at {}: {error}",
                worktree.worktree_path
            ),
        })?;
        conversation.cwd = worktree.worktree_path;
        let resolved = resolve_checkout_cwd(fs, &checkout);
        return Ok((conversation, resolved));
    }
    let resolved = resolve_conversation_cwd(fs, &conversation);
    Ok((conversation, resolved))
}

pub(in crate::app::tasks) fn resolve_conversation_cwd(
    fs: &RootedFs,
    conversation: &Conversation,
) -> Option<ResolvedTaskCwd> {
    resolve_task_cwd(fs, &conversation.cwd)
}

pub(in crate::app::tasks) fn resolve_task_cwd(fs: &RootedFs, cwd: &str) -> Option<ResolvedTaskCwd> {
    let canonical_cwd = Path::new(cwd).canonicalize().ok()?;
    if !canonical_cwd.is_dir() {
        return None;
    }
    let logical_cwd = fs.logical_path_for_absolute(&canonical_cwd).ok();
    if !has_git_ancestor(&canonical_cwd) {
        return Some(ResolvedTaskCwd {
            canonical_cwd,
            logical_cwd,
            worktree: None,
            worktree_root: None,
            repository_common_dir: None,
        });
    }
    let Some(repository) = git::repository_for(&canonical_cwd) else {
        return Some(ResolvedTaskCwd {
            canonical_cwd,
            logical_cwd,
            worktree: None,
            worktree_root: None,
            repository_common_dir: None,
        });
    };
    let root_path = fs.logical_path_for_absolute(&repository.root).ok()?;
    let metadata = git::repository_metadata_paths(&repository);
    let repository_root_path = metadata
        .as_ref()
        .map(|paths| repository_root_path_for(fs, &paths.common_dir, &root_path))
        .unwrap_or_else(|| root_path.clone());
    let linked = metadata
        .as_ref()
        .is_some_and(|paths| paths.git_dir != paths.common_dir);
    let head_sha = git::head_sha(&repository).unwrap_or_default();
    let branch = repository
        .branch
        .filter(|branch| !branch.starts_with("HEAD "));
    let relative_cwd = canonical_cwd
        .strip_prefix(&repository.root)
        .ok()
        .map(relative_path_string)
        .unwrap_or_default();

    Some(ResolvedTaskCwd {
        canonical_cwd,
        logical_cwd,
        worktree: Some(TaskWorktreeContext {
            root_path,
            repository_root_path,
            branch,
            head_sha,
            relative_cwd,
            linked,
        }),
        worktree_root: Some(repository.root),
        repository_common_dir: metadata.map(|paths| paths.common_dir),
    })
}

/// Resolve the directory of a worktree that was just inspected, from what the
/// inspection read rather than by asking Git about the same directory again.
pub(in crate::app::tasks) fn resolve_checkout_cwd(
    fs: &RootedFs,
    checkout: &git::WorktreeCheckout,
) -> Option<ResolvedTaskCwd> {
    let root_path = fs.logical_path_for_absolute(&checkout.path).ok()?;
    let repository_root_path = repository_root_path_for(fs, &checkout.common_dir, &root_path);

    Some(ResolvedTaskCwd {
        canonical_cwd: checkout.path.clone(),
        logical_cwd: Some(root_path.clone()),
        worktree: Some(TaskWorktreeContext {
            root_path,
            repository_root_path,
            branch: Some(checkout.branch_name.clone()),
            head_sha: checkout.head_sha.clone(),
            relative_cwd: String::new(),
            linked: checkout.git_dir != checkout.common_dir,
        }),
        worktree_root: Some(checkout.path.clone()),
        repository_common_dir: Some(checkout.common_dir.clone()),
    })
}

fn repository_root_path_for(fs: &RootedFs, common_dir: &Path, root_path: &str) -> String {
    if common_dir.file_name().is_some_and(|name| name == ".git")
        && let Some(repository_root) = common_dir.parent()
        && let Ok(repository_root_path) = fs.logical_path_for_absolute(repository_root)
    {
        return repository_root_path;
    }
    root_path.to_string()
}

pub(in crate::app::tasks) fn has_git_ancestor(path: &Path) -> bool {
    path.ancestors().any(git::has_git_marker)
}

pub(in crate::app::tasks) fn short_thread_id(thread_id: &str) -> &str {
    thread_id.get(..8).unwrap_or(thread_id)
}

pub(in crate::app::tasks) fn relative_path_string(path: &Path) -> String {
    path.components()
        .filter_map(|component| match component {
            std::path::Component::Normal(value) => value.to_str(),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use serde_json::{Value as JsonValue, json};

    use super::*;
    use crate::task_store::{CheckoutAnchor, ManagedWorktree};

    use crate::{
        agent::{ThreadStatus, TurnStatus, codex::CodexThread},
        app::tasks::events::*,
        fs::RootedFs,
    };

    /// Decode a fixture the way the adapter decodes a real response, so a test
    /// cannot assert against a shape the adapter would have rejected.
    fn decoded_thread(thread: JsonValue) -> Conversation {
        let thread: CodexThread =
            serde_json::from_value(thread).expect("the fixture decodes as a Codex thread");
        Conversation::from(&thread)
    }

    /// Project the turns a conversation carries the way Task Detail projects a
    /// turns page.
    fn apply_canonical_turn_projection(task: &mut TaskRecord, conversation: &Conversation) {
        apply_turn_states_projection(
            task,
            &conversation
                .turns
                .iter()
                .map(crate::agent::TurnState::from)
                .collect::<Vec<_>>(),
        );
    }

    fn git_is_available() -> bool {
        std::process::Command::new("git")
            .arg("--version")
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    }

    fn run_test_git(path: &Path, args: &[&str]) {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn commit_test_git_repo(path: &Path, message: &str) {
        run_test_git(
            path,
            &[
                "-c",
                "user.name=Caffold Test",
                "-c",
                "user.email=caffold@example.test",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-m",
                message,
            ],
        );
    }

    #[test]
    fn ready_branch_switch_projects_live_git_context_without_persisting_the_observation() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        std::fs::create_dir(&source).unwrap();
        run_test_git(&source, &["init"]);
        std::fs::write(source.join("README.md"), "initial").unwrap();
        run_test_git(&source, &["add", "README.md"]);
        commit_test_git_repo(&source, "Initial");
        let managed = temp.path().join("managed");
        let checkout =
            git::create_attached_worktree(&source, &managed, "caffold/review", None).unwrap();
        let store = TaskStore::memory().unwrap();
        store
            .create_worktree(ManagedWorktree {
                worktree_id: "worktree-1".to_string(),
                task_id: Some("thread-1".to_string()),
                repository_git_dir: checkout.common_dir.display().to_string(),
                worktree_path: managed.display().to_string(),
                state: ManagedWorktreeState::Ready,
                checkout_anchor: None,
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();
        let stored_before = store.worktree("worktree-1").unwrap().unwrap();
        run_test_git(&managed, &["switch", "-c", "review/next"]);
        std::fs::write(managed.join("next.txt"), "next branch\n").unwrap();
        run_test_git(&managed, &["add", "next.txt"]);
        commit_test_git_repo(&managed, "Advance next branch");
        let live_head = git_output(&managed, &["rev-parse", "HEAD"]);

        let fs = RootedFs::new(temp.path()).unwrap();
        let (projected, resolved) = project_managed_worktree_cwd(
            &fs,
            &store,
            decoded_thread(
                json!({"id": "thread-1", "cwd": "/stale/source", "status": {"type": "idle"}}),
            ),
        )
        .unwrap();

        assert_eq!(projected.cwd, managed.display().to_string());
        let context = resolved.unwrap().worktree.unwrap();
        assert_eq!(context.branch.as_deref(), Some("review/next"));
        assert_eq!(context.head_sha, live_head);
        assert_eq!(
            store.worktree("worktree-1").unwrap().unwrap(),
            stored_before
        );
    }

    #[test]
    fn unavailable_ready_worktree_rejects_cwd_projection() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        std::fs::create_dir(&source).unwrap();
        run_test_git(&source, &["init"]);
        std::fs::write(source.join("README.md"), "initial").unwrap();
        run_test_git(&source, &["add", "README.md"]);
        commit_test_git_repo(&source, "Initial");
        let repository = git::managed_repository(&source).unwrap();
        let missing = temp.path().join("missing-managed");
        let store = TaskStore::memory().unwrap();
        store
            .create_worktree(ManagedWorktree {
                worktree_id: "worktree-1".to_string(),
                task_id: Some("thread-1".to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: missing.display().to_string(),
                state: ManagedWorktreeState::Ready,
                checkout_anchor: None,
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();
        let fs = RootedFs::new(temp.path()).unwrap();

        let error = project_managed_worktree_cwd(
            &fs,
            &store,
            decoded_thread(
                json!({"id": "thread-1", "cwd": "/stale/source", "status": {"type": "idle"}}),
            ),
        )
        .unwrap_err();

        assert!(matches!(
            error,
            ApiError::BadRequest {
                code: "managed_worktree_unavailable",
                message,
            } if message.contains(&missing.display().to_string())
        ));
    }

    #[test]
    fn incomplete_managed_worktree_keeps_canonical_cwd_visible() {
        let temp = tempfile::tempdir().unwrap();
        let managed = temp.path().join("managed");
        std::fs::create_dir(&managed).unwrap();
        let store = TaskStore::memory().unwrap();
        store
            .create_worktree(ManagedWorktree {
                worktree_id: "worktree-1".to_string(),
                task_id: Some("thread-1".to_string()),
                repository_git_dir: temp.path().join(".git").display().to_string(),
                worktree_path: managed.display().to_string(),
                state: ManagedWorktreeState::RecoveryRequired,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "caffold/review".to_string(),
                    head_sha: "deadbeef".to_string(),
                }),
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();

        let fs = RootedFs::new(temp.path()).unwrap();
        let (projected, _) = project_managed_worktree_cwd(
            &fs,
            &store,
            decoded_thread(
                json!({"id": "thread-1", "cwd": "/original/source", "status": {"type": "idle"}}),
            ),
        )
        .unwrap();

        assert_eq!(projected.cwd, "/original/source");
    }

    fn git_output(path: &std::path::Path, args: &[&str]) -> String {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_string()
    }

    #[test]
    fn only_the_latest_turn_can_be_active() {
        let completed_thread = json!({
            "id": "thread-completed",
            "status": { "type": "active", "activeFlags": [] },
            "cwd": "/tmp",
            "turns": [
                { "id": "stale", "status": "completed", "completedAt": 3.0 },
                { "id": "latest", "status": "completed", "completedAt": 4.0 }
            ]
        });
        let running_thread = json!({
            "id": "thread-running",
            "status": { "type": "active", "activeFlags": [] },
            "cwd": "/tmp",
            "turns": [
                { "id": "completed", "status": "completed", "completedAt": 3.0 },
                { "id": "latest", "status": "inProgress" }
            ]
        });

        let mut completed =
            task_record_from_conversation(&decoded_thread(completed_thread.clone()), &[], None);
        apply_canonical_turn_projection(&mut completed, &decoded_thread(completed_thread.clone()));
        assert_eq!(completed.latest_turn_status, Some(TurnStatus::Completed));
        assert_eq!(completed.active_turn, None);
        assert_eq!(completed.last_completed_ms, Some(4_000));

        let mut running =
            task_record_from_conversation(&decoded_thread(running_thread.clone()), &[], None);
        apply_canonical_turn_projection(&mut running, &decoded_thread(running_thread.clone()));
        assert_eq!(running.latest_turn_status, Some(TurnStatus::InProgress));
        assert_eq!(running.active_turn.unwrap().id, "latest");
        assert_eq!(running.last_completed_ms, Some(3_000));
    }

    #[test]
    fn task_record_uses_canonical_active_turn_state() {
        let temp = tempfile::tempdir().unwrap();
        let thread = json!({
            "id": "thread_active",
            "preview": "Running in app-server",
            "cwd": temp.path().display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 2.0,
            "status": { "type": "active" },
            "turns": [{
                "id": "turn_active",
                "status": "inProgress",
                "startedAt": 1_750_000_000.0,
                "items": []
            }]
        });
        let mut task = task_record_from_conversation(&decoded_thread(thread.clone()), &[], None);
        assert_eq!(task.latest_turn_status, None);
        assert_eq!(task.active_turn, None);
        apply_canonical_turn_projection(&mut task, &decoded_thread(thread.clone()));

        assert!(matches!(task.thread_status, ThreadStatus::Active { .. }));
        assert_eq!(task.latest_turn_status, Some(TurnStatus::InProgress));
        assert_eq!(
            task.active_turn,
            Some(TaskActiveTurn {
                id: "turn_active".to_string(),
                started_at_ms: Some(1_750_000_000_000)
            })
        );
    }

    #[test]
    fn the_agents_background_work_reaches_the_task_beside_its_status() {
        let mut conversation = decoded_thread(json!({
            "id": "thread_background",
            "preview": "Background work",
            "cwd": "/tmp",
            "status": { "type": "idle" },
            "turns": []
        }));
        conversation.background_work = BackgroundWork::Detached;

        let task = task_record_from_conversation(&conversation, &[], None);

        let value = serde_json::to_value(&task).unwrap();
        assert_eq!(value["threadStatus"], json!({ "type": "idle" }));
        assert_eq!(value["backgroundWork"], json!(true));
        assert!(!task.background_blocks_archive);
    }

    #[test]
    fn archive_follows_the_lifetime_reported_by_the_session() {
        let mut conversation = decoded_thread(json!({
            "id":"thread_bound","preview":"Background work","cwd":"/tmp","status":{"type":"idle"},"turns":[]
        }));
        conversation.background_work = BackgroundWork::SessionBound;
        let task = task_record_from_conversation(&conversation, &[], None);

        assert!(task.background_work);
        assert!(task.background_blocks_archive);

        conversation.background_work = BackgroundWork::None;
        let task = task_record_from_conversation(&conversation, &[], None);
        assert!(!task.background_work);
        assert!(!task.background_blocks_archive);
    }

    #[test]
    fn browser_task_status_serializes_the_canonical_wire_shape() {
        let thread = json!({
            "id": "thread_wire",
            "preview": "Canonical wire status",
            "cwd": "/tmp",
            "status": {
                "type": "active",
                "activeFlags": ["waitingOnUserInput", "waitingOnApproval"]
            },
            "turns": [{
                "id": "turn_wire",
                "status": "inProgress",
                "startedAt": null
            }]
        });
        let mut task = task_record_from_conversation(&decoded_thread(thread.clone()), &[], None);
        let list_value = serde_json::to_value(&task).unwrap();
        assert_eq!(
            list_value["threadStatus"],
            json!({
                "type": "active",
                "activeFlags": ["waitingOnUserInput", "waitingOnApproval"]
            })
        );
        assert_eq!(list_value["latestTurnStatus"], JsonValue::Null);
        assert_eq!(list_value["activeTurn"], JsonValue::Null);
        assert!(list_value.get("status").is_none());
        assert!(list_value.get("activeTurnId").is_none());

        apply_canonical_turn_projection(&mut task, &decoded_thread(thread.clone()));
        let detail_value = serde_json::to_value(&task).unwrap();
        assert_eq!(detail_value["latestTurnStatus"], "inProgress");
        assert_eq!(
            detail_value["activeTurn"],
            json!({ "id": "turn_wire", "startedAtMs": null })
        );
    }

    #[test]
    fn task_record_does_not_revive_stale_active_turn_for_idle_thread() {
        let temp = tempfile::tempdir().unwrap();
        let thread = json!({
            "id": "thread_idle_with_stale_turn",
            "preview": "Canonical thread is already idle",
            "cwd": temp.path().display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 2.0,
            "status": { "type": "idle" },
            "turns": [{
                "id": "turn_stale",
                "status": "inProgress",
                "startedAt": 1_750_000_000.0,
                "items": []
            }]
        });

        let mut task = task_record_from_conversation(&decoded_thread(thread.clone()), &[], None);
        apply_canonical_turn_projection(&mut task, &decoded_thread(thread.clone()));

        assert_eq!(task.thread_status, ThreadStatus::Idle);
        assert_eq!(task.latest_turn_status, Some(TurnStatus::InProgress));
        assert_eq!(task.active_turn, None);
    }

    #[test]
    fn active_thread_without_a_confirmed_turn_keeps_raw_status_without_controls() {
        let temp = tempfile::tempdir().unwrap();
        let thread = json!({
            "id": "thread_external",
            "preview": "Running in another Codex process",
            "cwd": temp.path().display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 2.0,
            "status": { "type": "active", "activeFlags": [] },
            "turns": []
        });
        let mut task = task_record_from_conversation(&decoded_thread(thread.clone()), &[], None);
        apply_canonical_turn_projection(&mut task, &decoded_thread(thread.clone()));

        assert!(matches!(task.thread_status, ThreadStatus::Active { .. }));
        assert_eq!(task.latest_turn_status, None);
        assert_eq!(task.active_turn, None);
    }

    #[test]
    fn task_repository_context_includes_linked_worktrees() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let main_root = temp.path().join("main");
        let linked_root = temp.path().join("linked");
        std::fs::create_dir(&main_root).unwrap();
        run_test_git(&main_root, &["init", "-b", "main"]);
        std::fs::create_dir(main_root.join("src")).unwrap();
        std::fs::write(main_root.join("src/lib.rs"), "pub fn value() -> u8 { 1 }\n").unwrap();
        run_test_git(&main_root, &["add", "."]);
        commit_test_git_repo(&main_root, "Initial commit");
        run_test_git(
            &main_root,
            &[
                "worktree",
                "add",
                "-b",
                "feature/review",
                linked_root.to_str().unwrap(),
            ],
        );
        std::fs::create_dir(linked_root.join("nested")).unwrap();

        let fs = RootedFs::new(temp.path()).unwrap();
        let main = resolve_task_cwd(&fs, main_root.to_str().unwrap()).unwrap();
        let main_src = resolve_task_cwd(&fs, main_root.join("src").to_str().unwrap()).unwrap();
        let linked = resolve_task_cwd(&fs, linked_root.join("nested").to_str().unwrap()).unwrap();

        assert_eq!(main.worktree_root, main_src.worktree_root);
        assert_ne!(main.worktree_root, linked.worktree_root);
        assert_eq!(main.repository_common_dir, main_src.repository_common_dir);
        assert_eq!(main.repository_common_dir, linked.repository_common_dir);
        let main_context = main_src.worktree.as_ref().unwrap();
        assert_eq!(main_context.root_path, "main");
        assert_eq!(main_context.repository_root_path, "main");
        assert_eq!(main_context.branch.as_deref(), Some("main"));
        assert_eq!(main_context.relative_cwd, "src");
        assert!(!main_context.linked);
        assert!(!main_context.head_sha.is_empty());
        let linked_context = linked.worktree.as_ref().unwrap();
        assert_eq!(linked_context.root_path, "linked");
        assert_eq!(linked_context.repository_root_path, "main");
        assert_eq!(linked_context.branch.as_deref(), Some("feature/review"));
        assert_eq!(linked_context.relative_cwd, "nested");
        assert!(linked_context.linked);

        run_test_git(&linked_root, &["checkout", "--detach", "HEAD"]);
        let detached = resolve_task_cwd(&fs, linked_root.to_str().unwrap()).unwrap();
        let detached_context = detached.worktree.unwrap();
        assert_eq!(detached_context.branch, None);
        assert!(!detached_context.head_sha.is_empty());
    }

    #[test]
    fn task_worktree_context_is_optional_outside_git_or_rooted_fs() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("root");
        let plain = root.join("plain");
        let outside = temp.path().join("outside");
        std::fs::create_dir_all(&plain).unwrap();
        std::fs::create_dir(&outside).unwrap();
        let fs = RootedFs::new(&root).unwrap();

        assert!(!has_git_ancestor(&plain));
        let resolved_plain = resolve_task_cwd(&fs, plain.to_str().unwrap()).unwrap();
        assert_eq!(resolved_plain.logical_cwd.as_deref(), Some("plain"));
        assert_eq!(resolved_plain.worktree, None);
        assert!(resolve_task_cwd(&fs, outside.to_str().unwrap()).is_some());

        if git_is_available() {
            run_test_git(&outside, &["init", "-b", "main"]);
            assert!(resolve_task_cwd(&fs, outside.to_str().unwrap()).is_none());
        }
    }

    #[test]
    fn a_worktree_checkout_resolves_as_its_directory_does() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let main_root = temp.path().join("main");
        let worktrees = temp.path().join("worktrees");
        let linked_root = worktrees.join("linked");
        std::fs::create_dir(&main_root).unwrap();
        std::fs::create_dir(&worktrees).unwrap();
        run_test_git(&main_root, &["init", "-b", "main"]);
        std::fs::write(main_root.join("README.md"), "initial\n").unwrap();
        run_test_git(&main_root, &["add", "."]);
        commit_test_git_repo(&main_root, "Initial commit");
        run_test_git(
            &main_root,
            &[
                "worktree",
                "add",
                "-b",
                "feature/review",
                linked_root.to_str().unwrap(),
            ],
        );
        let checkout =
            git::inspect_attached_worktree(&linked_root, &main_root.join(".git"), None).unwrap();
        let linked = linked_root.to_str().unwrap();
        let repository_root_path = |resolved: &Option<ResolvedTaskCwd>| {
            resolved
                .as_ref()
                .and_then(|resolved| resolved.worktree.as_ref())
                .map(|worktree| worktree.repository_root_path.clone())
        };

        let both = RootedFs::new(temp.path()).unwrap();
        let resolved = resolve_checkout_cwd(&both, &checkout);
        assert_eq!(repository_root_path(&resolved).as_deref(), Some("main"));
        assert_eq!(resolved, resolve_task_cwd(&both, linked));

        let worktree_only = RootedFs::new(&worktrees).unwrap();
        let resolved = resolve_checkout_cwd(&worktree_only, &checkout);
        assert_eq!(repository_root_path(&resolved).as_deref(), Some("linked"));
        assert_eq!(resolved, resolve_task_cwd(&worktree_only, linked));

        let main_only = RootedFs::new(&main_root).unwrap();
        assert_eq!(resolve_checkout_cwd(&main_only, &checkout), None);
        assert_eq!(resolve_task_cwd(&main_only, linked), None);
    }

    #[test]
    fn current_pending_approval_does_not_change_canonical_thread_status() {
        let temp = tempfile::tempdir().unwrap();
        let thread = json!({
            "id": "thread_1",
            "preview": "Needs approval",
            "cwd": temp.path().join("project").display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 1.0,
            "status": { "type": "active" }
        });
        let events = vec![task_event_record(
            "thread_1",
            "approval_requested:1",
            "approval_requested",
            "Command approval requested",
            Some(json!({ "approvalId": "1" })),
            1,
        )];

        let task = task_record_from_conversation(&decoded_thread(thread.clone()), &events, None);
        assert!(matches!(task.thread_status, ThreadStatus::Active { .. }));
    }

    #[test]
    fn resolved_approval_event_does_not_leave_idle_task_waiting() {
        let temp = tempfile::tempdir().unwrap();
        let thread = json!({
            "id": "thread_1",
            "preview": "Approval was accepted",
            "cwd": temp.path().join("project").display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 4.0,
            "status": { "type": "idle" }
        });
        let events = vec![
            task_event_record(
                "thread_1",
                "approval_requested:1",
                "approval_requested",
                "Command approval requested",
                Some(json!({ "approvalId": "1" })),
                1,
            ),
            task_event_record(
                "thread_1",
                "approval_resolved:1",
                "approval_resolved",
                "Approval resolved: accept",
                Some(json!({ "approvalId": "1", "decision": "accept" })),
                2,
            ),
            task_event_record(
                "thread_1",
                "turn_1:completed",
                "turn_completed",
                "Turn completed",
                Some(json!({
                    "threadId": "thread_1",
                    "turnId": "turn_1",
                    "status": "completed"
                })),
                3,
            ),
            task_event_record(
                "thread_1",
                "thread_status_changed",
                "thread_status_changed",
                "Thread idle",
                Some(json!({ "threadId": "thread_1", "status": "idle" })),
                4,
            ),
        ];

        let task = task_record_from_conversation(&decoded_thread(thread.clone()), &events, None);
        assert_eq!(task.thread_status, ThreadStatus::Idle);
    }

    #[test]
    fn completed_turn_does_not_leave_abandoned_approval_waiting() {
        let temp = tempfile::tempdir().unwrap();
        let thread = json!({
            "id": "thread_1",
            "preview": "A later prompt completed",
            "cwd": temp.path().join("project").display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 3.0,
            "status": { "type": "idle" }
        });
        let events = vec![
            task_event_record(
                "thread_1",
                "approval_requested:1",
                "approval_requested",
                "Command approval requested",
                Some(json!({
                    "approvalId": "1",
                    "params": { "turnId": "turn_1" }
                })),
                1,
            ),
            task_event_record(
                "thread_1",
                "turn_1:completed",
                "turn_completed",
                "Turn completed",
                Some(json!({
                    "threadId": "thread_1",
                    "turnId": "turn_1",
                    "status": "completed"
                })),
                2,
            ),
            task_event_record(
                "thread_1",
                "thread_status_changed",
                "thread_status_changed",
                "Thread idle",
                Some(json!({ "threadId": "thread_1", "status": "idle" })),
                3,
            ),
        ];

        let task = task_record_from_conversation(&decoded_thread(thread.clone()), &events, None);
        assert_eq!(task.thread_status, ThreadStatus::Idle);
    }

    #[test]
    fn an_idle_thread_snapshot_does_not_project_as_running() {
        let temp = tempfile::tempdir().unwrap();
        let thread = json!({
            "id": "thread_external",
            "preview": "Running in another Codex process",
            "cwd": temp.path().display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 2.0,
            "status": { "type": "idle" },
            "turns": []
        });

        let mut task = task_record_from_conversation(&decoded_thread(thread.clone()), &[], None);
        apply_canonical_turn_projection(&mut task, &decoded_thread(thread.clone()));

        assert_eq!(task.thread_status, ThreadStatus::Idle);
        assert_eq!(task.active_turn, None);
    }
}
