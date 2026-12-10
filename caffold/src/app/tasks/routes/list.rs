use super::membership::{task_provider_driver, task_store_join_error};
use super::store::{task_store_api_error, task_store_list_archived};
use super::{
    ArchivedTaskRecord, TASK_CANONICAL_READ_CONCURRENCY, TASK_LIST_PAGE_SIZE, TaskListResponse,
    TasksQuery,
};
use crate::app::error::ApiError;
use crate::app::tasks::active_list;
use crate::app::tasks::{TaskReference, TaskState, task_reference};
use crate::task_store::{ManagedTask, ManagedWorktreeState};
use std::path::Path;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use futures_util::StreamExt;
use futures_util::stream;

pub(super) async fn list_managed_tasks(
    State(state): State<TaskState>,
    Query(_query): Query<TasksQuery>,
) -> Result<Json<active_list::ActiveTaskProjection>, ApiError> {
    active_list::load_cached(state.fs, state.task_store)
        .await
        .map(Json)
}

pub(super) async fn list_archived_tasks(
    State(state): State<TaskState>,
    Query(query): Query<TasksQuery>,
) -> Result<Json<TaskListResponse>, ApiError> {
    let (archived, next_cursor) =
        task_store_list_archived(&state, query.cursor.as_deref(), TASK_LIST_PAGE_SIZE).await?;
    let reads = stream::iter(archived)
        .map(|managed| {
            let state = state.clone();
            async move {
                let mut task = archived_task(&state, &managed).await?;
                task.repository_path = archived_repository_path(&state, &managed.task_id).await?;
                Ok::<_, ApiError>(task)
            }
        })
        .buffer_unordered(TASK_CANONICAL_READ_CONCURRENCY)
        .collect::<Vec<_>>()
        .await;
    let mut tasks = reads.into_iter().collect::<Result<Vec<_>, ApiError>>()?;
    tasks.sort_by(|left, right| {
        right
            .activity_ms()
            .cmp(&left.activity_ms())
            .then_with(|| left.thread_id.cmp(&right.thread_id))
    });
    Ok(Json(TaskListResponse { tasks, next_cursor }))
}

pub(super) async fn task_reference_detail(
    State(state): State<TaskState>,
    AxumPath(thread_id): AxumPath<String>,
) -> Result<Json<TaskReference>, ApiError> {
    let store = state.task_store;
    tokio::task::spawn_blocking(move || store.read(|tables| task_reference(tables, &thread_id)))
        .await
        .map_err(task_store_join_error)?
        .map(Json)
        .map_err(task_store_api_error)
}

/// Caffold keeps the original common Git directory after removing a checkout.
/// Use that ownership record for the listing, without inventing live Git context
/// at the removed cwd. Nonstandard Git directories keep the ordinary fallback.
async fn archived_repository_path(
    state: &TaskState,
    thread_id: &str,
) -> Result<Option<String>, ApiError> {
    let store = state.task_store.clone();
    let fs = state.fs.clone();
    let thread_id = thread_id.to_string();
    tokio::task::spawn_blocking(move || {
        let worktree = store
            .worktree_for_task(&thread_id)
            .map_err(|error| ApiError::Internal(error.to_string()))?;
        let Some(worktree) =
            worktree.filter(|worktree| worktree.state == ManagedWorktreeState::Archived)
        else {
            return Ok(None);
        };
        let common_dir = Path::new(&worktree.repository_git_dir);
        if common_dir.file_name().is_none_or(|name| name != ".git") {
            return Ok(None);
        }
        Ok(common_dir
            .parent()
            .filter(|root| root.is_dir())
            .and_then(|root| fs.logical_path_for_absolute(root).ok()))
    })
    .await
    .map_err(|error| ApiError::Internal(format!("archived repository worker failed: {error}")))?
}

/// One row of the archived list, described by the agent that runs it when the
/// provider is available.
///
/// The agent establishes whether there is still a conversation to restore and,
/// when it can describe one, supplies its cwd and activity times. Caffold owns
/// the retained name, completion time, and managed-worktree metadata.
///
/// Codex answers by reading the thread, which also describes it. Claude cannot
/// be asked without being started, and starting a session for every archived
/// Task in a list would start them all — so the answer is whether the agent
/// still has the conversation written down, which costs a look at the
/// filesystem. Provider acquisition and description are best-effort here: a
/// failure still returns Caffold's archived row, while local projection and
/// path failures after a successful description remain request failures.
async fn archived_task(
    state: &TaskState,
    managed: &ManagedTask,
) -> Result<ArchivedTaskRecord, ApiError> {
    let driver = match task_provider_driver(state, managed).await? {
        Ok(driver) => driver,
        Err(error) => {
            eprintln!(
                "failed to acquire the provider while listing archived Task {}; using its Caffold row: {error}",
                managed.task_id
            );
            return Ok(ArchivedTaskRecord::unavailable(managed));
        }
    };
    let described = match driver.describe(&managed.task_id).await {
        Ok(described) => described,
        Err(error) => {
            eprintln!(
                "failed to describe the provider conversation while listing archived Task {}; using its Caffold row: {error}",
                managed.task_id
            );
            return Ok(ArchivedTaskRecord::unavailable(managed));
        }
    };
    ArchivedTaskRecord::described(&state.fs, &state.task_store, &driver, managed, described).await
}

#[cfg(test)]
mod tests {
    use super::super::commands::managed_task_from_task_record;
    use super::super::store::task_store_claim;
    use super::super::store::{task_store_archive, task_store_get_archived};
    use crate::agent::Conversation;
    use crate::agent::codex::{CodexThread, MockCodexResponse};
    use crate::agent::codex::{CodexThreadClient, CodexThreadError};
    use serde_json::json;

    use super::super::test_support::*;
    use super::*;
    use crate::agent::NORMAL_SPEED;
    use crate::{
        agent,
        app::tasks::{projection::*, test_support::*},
        fs::RootedFs,
    };

    #[tokio::test]
    async fn a_task_reference_says_whether_the_task_is_open_archived_or_gone() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        claim_cached_active(&state, "open", "Open Task", 1_000, "section-root", "");
        claim_cached_active(&state, "kept", "Kept Task", 1_000, "section-root", "");
        state.task_store.archive("kept", 2_000).unwrap();
        let reference = |thread_id: &str| {
            let state = state.clone();
            let thread_id = thread_id.to_owned();
            async move {
                json!(
                    task_reference_detail(State(state), AxumPath(thread_id))
                        .await
                        .unwrap()
                        .0
                )
            }
        };

        assert_eq!(
            reference("open").await,
            json!({ "threadId": "open", "state": "active", "displayName": "Open Task" })
        );
        assert_eq!(
            reference("kept").await,
            json!({ "threadId": "kept", "state": "archived", "displayName": "Kept Task" })
        );
        assert_eq!(
            reference("gone").await,
            json!({ "threadId": "gone", "state": "deleted" })
        );
    }

    #[tokio::test]
    async fn managed_list_never_projects_pending_approval_onto_thread_status() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-stale-approval";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        claim_cached_active(
            &state,
            thread_id,
            "Stable cached name",
            2_000,
            "section-root",
            "",
        );
        let before = cached_projection_rows(&state);

        let response = list_managed_tasks(State(state.clone()), Query(TasksQuery { cursor: None }))
            .await
            .unwrap();

        let tasks = projected_active_tasks(&response.0);
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].title, "Stable cached name");
        assert_eq!(tasks[0].thread_status, agent::ThreadStatus::NotLoaded);
        assert!(client.mock_requests().await.is_empty());
        assert_eq!(cached_projection_rows(&state), before);
    }

    #[tokio::test]
    async fn managed_list_projects_persisted_completion_time_and_unseen_state() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-completed-in-background";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let thread: CodexThread =
            serde_json::from_value(thread).expect("the fixture decodes as a Codex thread");
        let conversation = Conversation::from(&thread);
        let resolved = resolve_conversation_cwd(&state.fs, &conversation);
        let task = task_record_from_conversation(&conversation, &[], resolved.as_ref());
        task_store_claim(
            &state,
            managed_task_from_task_record(&task, None, None, NORMAL_SPEED),
        )
        .await
        .unwrap();
        state
            .task_store
            .update_completed_at(thread_id, 5_000)
            .unwrap();

        let response = list_managed_tasks(State(state), Query(TasksQuery { cursor: None }))
            .await
            .unwrap();

        let tasks = projected_active_tasks(&response.0);
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].last_completed_ms, Some(5_000));
        assert!(tasks[0].unseen);
    }

    #[tokio::test]
    async fn managed_list_keeps_cached_unplaced_threads_when_codex_is_unavailable() {
        let root = tempfile::tempdir().unwrap();
        let good_id = "thread-good";
        let failed_id = "thread-failed";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, good_id, root.path()).await;
        manage_test_thread(&state, failed_id, root.path()).await;
        let before = cached_projection_rows(&state);

        let projection = list_managed_tasks(
            State(state.clone()),
            Query(TasksQuery {
                cursor: Some("ignored-active-cursor".to_string()),
            }),
        )
        .await
        .expect("recoverable Active projection")
        .0;

        assert!(projection.sections.is_empty());
        assert_eq!(projection.unsectioned.len(), 2);
        assert!(
            projection
                .unsectioned
                .iter()
                .all(|task| task.thread_status == agent::ThreadStatus::NotLoaded)
        );
        assert!(
            projection
                .unsectioned
                .iter()
                .any(|task| task.thread_id == good_id)
        );
        assert!(
            projection
                .unsectioned
                .iter()
                .any(|task| task.thread_id == failed_id)
        );
        assert!(client.mock_requests().await.is_empty());
        assert_eq!(cached_projection_rows(&state), before);
    }

    #[tokio::test]
    async fn managed_list_returns_all_active_tasks_inside_section_boundaries() {
        let root = tempfile::tempdir().unwrap();
        let mut thread_ids = Vec::new();
        for index in 0..TASK_LIST_PAGE_SIZE {
            let thread_id = format!("thread-{index:02}");
            thread_ids.push(thread_id);
        }
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        for (index, thread_id) in thread_ids.iter().enumerate() {
            claim_cached_active(
                &state,
                thread_id,
                &format!("Task {index:02}"),
                index as u64,
                "section-root",
                "",
            );
        }

        let projection = list_managed_tasks(State(state), Query(TasksQuery { cursor: None }))
            .await
            .unwrap()
            .0;
        assert_eq!(projection.sections.len(), 1);
        assert_eq!(projection.sections[0].tasks.len(), TASK_LIST_PAGE_SIZE);
        assert!(projection.unsectioned.is_empty());
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn archived_http_returns_only_listing_fields_without_creating_runtime_state() {
        use super::super::router;
        use axum::{
            body::{Body, to_bytes},
            http::Request,
        };
        use tower::ServiceExt;

        let root = tempfile::tempdir().unwrap();
        let id = "archived-active-observation";
        let mut thread = task_thread_list(id, root.path())["data"][0].clone();
        thread["status"] = json!({"type": "active", "activeFlags": ["waitingOnApproval"]});
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({"thread": thread}),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, id, root.path()).await;
        state
            .task_store
            .update_display_name(id, "Retained title")
            .unwrap();
        state.task_store.update_completed_at(id, 1_500).unwrap();
        task_store_archive(&state, id).await.unwrap();
        assert!(state.task_sessions.snapshot(id).await.is_none());

        let response = router(state.clone())
            .oneshot(
                Request::get("/api/tasks/archived")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(response.status().is_success());
        let body: serde_json::Value =
            serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        let row = &body["tasks"][0];
        let mut fields: Vec<_> = row
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        fields.sort_unstable();
        assert_eq!(
            fields,
            [
                "conversationAvailable",
                "createdMs",
                "cwd",
                "cwdPath",
                "lastCompletedMs",
                "recencyMs",
                "relativeCwd",
                "repositoryPath",
                "threadId",
                "title",
                "updatedMs",
                "worktree",
            ]
        );
        assert_eq!(row["threadId"], id);
        assert_eq!(row["title"], "Retained title");
        assert_eq!(row["conversationAvailable"], true);
        assert_eq!(row["lastCompletedMs"], 1_500);
        assert_eq!(row["createdMs"], 1_000);
        assert_eq!(row["updatedMs"], 2_000);
        assert_eq!(body["nextCursor"], serde_json::Value::Null);
        assert!(
            state.task_sessions.snapshot(id).await.is_none(),
            "listing must not create a runtime session"
        );
    }

    #[tokio::test]
    async fn archived_worktrees_keep_their_repository_after_normal_archive() {
        use super::super::{router, test_support::initialize_git_repository};
        use crate::{
            git,
            task_store::{ManagedWorktree, ManagedWorktreeState},
        };
        use axum::{
            body::{Body, to_bytes},
            http::Request,
        };
        use tower::ServiceExt;

        let root = tempfile::tempdir().unwrap();
        let alpha = root.path().join("alpha");
        let beta = root.path().join("beta");
        initialize_git_repository(&alpha);
        initialize_git_repository(&beta);
        let cases = [
            ("alpha-one", &alpha, "00000000-0000-4000-8000-000000000001"),
            ("alpha-two", &alpha, "00000000-0000-4000-8000-000000000002"),
            ("beta-one", &beta, "00000000-0000-4000-8000-000000000003"),
        ];
        let worktree_root = root
            .path()
            .canonicalize()
            .unwrap()
            .join(".caffold-test/worktrees");
        let mut responses = Vec::new();
        for (id, _, worktree_id) in cases {
            let thread = task_thread_list(id, &worktree_root.join(worktree_id))["data"][0].clone();
            for _ in 0..2 {
                responses.push(MockCodexResponse::ok_for(
                    "thread/read",
                    json!({"threadId": id, "includeTurns": false}),
                    json!({"thread": thread}),
                ));
            }
            responses.push(MockCodexResponse::ok_for(
                "thread/archive",
                json!({"threadId": id}),
                json!({}),
            ));
        }
        let client = CodexThreadClient::mock(responses);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let app = router(state.clone());
        for (id, source, worktree_id) in cases {
            manage_test_thread(&state, id, source).await;
            let path = worktree_root.join(worktree_id);
            let checkout = git::create_attached_worktree(source, &path, id, None).unwrap();
            state
                .task_store
                .create_worktree(ManagedWorktree {
                    worktree_id: worktree_id.to_string(),
                    task_id: Some(id.to_string()),
                    repository_git_dir: checkout.common_dir.display().to_string(),
                    worktree_path: path.display().to_string(),
                    state: ManagedWorktreeState::Ready,
                    checkout_anchor: None,
                    created_at_ms: 1,
                    updated_at_ms: 1,
                })
                .unwrap();
            let response = app
                .clone()
                .oneshot(
                    Request::post(format!("/api/tasks/{id}/archive"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            assert!(
                status.is_success(),
                "archive {id}: {status} {}",
                String::from_utf8_lossy(&body)
            );
            let archived: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(archived["threadId"], id);
            assert_eq!(archived.as_object().unwrap().len(), 12);
            for key in [
                "threadStatus",
                "backgroundWork",
                "activeTurn",
                "latestTurnStatus",
                "id",
                "preview",
                "lastEventSummary",
                "unseen",
            ] {
                assert!(
                    !archived.as_object().unwrap().contains_key(key),
                    "Archive leaked {key}"
                );
            }
            assert!(!path.exists());
        }
        let before = state
            .task_store
            .read(|tables| tables.managed_worktrees())
            .unwrap();
        let response = app
            .oneshot(
                Request::get("/api/tasks/archived")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(response.status().is_success());
        let body: serde_json::Value =
            serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        for (id, source, worktree_id) in cases {
            let row = body["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["threadId"] == id)
                .unwrap();
            assert_eq!(
                row["repositoryPath"],
                state.fs.logical_path_for_absolute(source).unwrap(),
                "archived group must survive worktree removal"
            );
            assert!(
                row["worktree"].is_null(),
                "removed worktrees have no live Git context"
            );
            assert!(row["cwdPath"].is_null());
            assert_eq!(row["conversationAvailable"], true);
            assert!(!worktree_root.join(worktree_id).exists());
        }
        assert_eq!(
            state
                .task_store
                .read(|tables| tables.managed_worktrees())
                .unwrap(),
            before
        );
    }

    #[tokio::test]
    async fn archived_repository_listing_keeps_unknown_or_outside_roots_unresolved() {
        use crate::task_store::{CheckoutAnchor, ManagedWorktree};
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        for (id, common_dir, status) in [
            (
                "outside",
                outside.path().join(".git"),
                ManagedWorktreeState::Archived,
            ),
            (
                "missing",
                root.path().join("missing/.git"),
                ManagedWorktreeState::Archived,
            ),
            (
                "nonstandard",
                root.path().join("git-store"),
                ManagedWorktreeState::Archived,
            ),
            (
                "ready",
                root.path().join(".git"),
                ManagedWorktreeState::Ready,
            ),
        ] {
            state
                .task_store
                .create_worktree(ManagedWorktree {
                    worktree_id: id.to_string(),
                    task_id: Some(id.to_string()),
                    repository_git_dir: common_dir.display().to_string(),
                    worktree_path: root.path().join(id).display().to_string(),
                    state: status,
                    checkout_anchor: (status == ManagedWorktreeState::Archived).then(|| {
                        CheckoutAnchor {
                            branch_name: "task".to_string(),
                            head_sha: "0123456789abcdef".to_string(),
                        }
                    }),
                    created_at_ms: 1,
                    updated_at_ms: 1,
                })
                .unwrap();
            assert_eq!(
                archived_repository_path(&state, id).await.unwrap(),
                None,
                "{id}"
            );
        }
        assert_eq!(
            archived_repository_path(&state, "unmanaged").await.unwrap(),
            None
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn archived_repository_listing_rejects_a_symlink_outside_the_filesystem_root() {
        use crate::task_store::{CheckoutAnchor, ManagedWorktree};
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path().join("escaped")).unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        state
            .task_store
            .create_worktree(ManagedWorktree {
                worktree_id: "escaped".to_string(),
                task_id: Some("escaped".to_string()),
                repository_git_dir: root.path().join("escaped/.git").display().to_string(),
                worktree_path: root.path().join("removed").display().to_string(),
                state: ManagedWorktreeState::Archived,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "task".to_string(),
                    head_sha: "0123456789abcdef".to_string(),
                }),
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();
        assert_eq!(
            archived_repository_path(&state, "escaped").await.unwrap(),
            None
        );
    }

    #[tokio::test]
    async fn archived_repository_listing_does_not_promise_an_unavailable_conversation() {
        use super::super::test_support::initialize_git_repository;
        use crate::task_store::{CheckoutAnchor, ManagedWorktree};
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        initialize_git_repository(&source);
        let id = "provider-unavailable-worktree";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error_for(
            "thread/read",
            json!({"threadId": id, "includeTurns": false}),
            CodexThreadError::ProcessUnavailable,
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, id, &source).await;
        task_store_archive(&state, id).await.unwrap().unwrap();
        let repository = crate::git::managed_repository(&source).unwrap();
        state
            .task_store
            .create_worktree(ManagedWorktree {
                worktree_id: "archived".to_string(),
                task_id: Some(id.to_string()),
                repository_git_dir: repository.common_dir.display().to_string(),
                worktree_path: root.path().join("removed").display().to_string(),
                state: ManagedWorktreeState::Archived,
                checkout_anchor: Some(CheckoutAnchor {
                    branch_name: "task".to_string(),
                    head_sha: repository.head_sha,
                }),
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();
        let response = list_archived_tasks(State(state), Query(TasksQuery { cursor: None }))
            .await
            .unwrap()
            .0;
        assert_eq!(response.tasks[0].repository_path.as_deref(), Some("source"));
        assert!(!response.tasks[0].conversation_available);
        assert!(response.tasks[0].worktree.is_none());
    }

    #[tokio::test]
    async fn archived_list_uses_the_cached_name_without_persisting_read_observations() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-archived-stale-read";
        let mut thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        thread["name"] = json!("Stale Codex name");
        thread["updatedAt"] = json!(99.0);
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({ "thread": thread }),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .update_display_name(thread_id, "Stable cached name")
            .unwrap();
        task_store_archive(&state, thread_id)
            .await
            .unwrap()
            .unwrap();
        let before = task_store_get_archived(&state, thread_id)
            .await
            .unwrap()
            .unwrap();

        let observed: CodexThread =
            serde_json::from_value(task_thread_list(thread_id, root.path())["data"][0].clone())
                .unwrap();
        state
            .task_sessions
            .observe_thread_metadata(Conversation::from(&observed))
            .await;
        let runtime_before = state.task_sessions.snapshot(thread_id).await.unwrap();
        let response =
            list_archived_tasks(State(state.clone()), Query(TasksQuery { cursor: None }))
                .await
                .expect("archived list succeeds");
        let runtime_after = state.task_sessions.snapshot(thread_id).await.unwrap();
        assert_eq!(runtime_after.revision, runtime_before.revision);
        assert_eq!(runtime_after.conversation, runtime_before.conversation);

        assert_eq!(response.0.tasks[0].title, "Stable cached name");
        assert_eq!(response.0.tasks[0].repository_path, None);
        assert_eq!(
            task_store_get_archived(&state, thread_id)
                .await
                .unwrap()
                .unwrap(),
            before,
            "archived GET must not persist canonical observations"
        );
    }

    #[tokio::test]
    async fn an_agent_held_by_readiness_costs_its_rows_answer_and_not_the_list() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-archived-held";
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        task_store_archive(&state, thread_id)
            .await
            .unwrap()
            .unwrap();
        state.task_runtime.hold_codex_readiness_for_tests().await;

        let response = list_archived_tasks(State(state), Query(TasksQuery { cursor: None }))
            .await
            .expect("the list answers")
            .0;

        assert_eq!(response.tasks.len(), 1);
        assert_eq!(response.tasks[0].thread_id, thread_id);
        assert!(
            !response.tasks[0].conversation_available,
            "an unaskable agent cannot promise the conversation is there: {:?}",
            response.tasks[0]
        );
    }

    #[tokio::test]
    async fn archived_list_keeps_readable_and_provider_unavailable_rows() {
        let root = tempfile::tempdir().unwrap();
        let good_id = "thread-archived-good";
        let failed_id = "thread-archived-failed";
        let mut good_thread = task_thread_list(good_id, root.path())["data"][0].clone();
        good_thread["updatedAt"] = json!(99.0);
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok_for(
                "thread/read",
                json!({ "threadId": good_id, "includeTurns": false }),
                json!({ "thread": good_thread }),
            ),
            MockCodexResponse::error_for(
                "thread/read",
                json!({ "threadId": failed_id, "includeTurns": false }),
                CodexThreadError::ProcessUnavailable,
            ),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        for thread_id in [good_id, failed_id] {
            manage_test_thread(&state, thread_id, root.path()).await;
            task_store_archive(&state, thread_id)
                .await
                .unwrap()
                .unwrap();
        }
        let before = task_store_get_archived(&state, good_id)
            .await
            .unwrap()
            .unwrap()
            .last_observed_recency_ms;

        let response =
            list_archived_tasks(State(state.clone()), Query(TasksQuery { cursor: None }))
                .await
                .expect("one provider failure does not hide the archived page")
                .0;

        assert_eq!(response.tasks.len(), 2);
        let good = response
            .tasks
            .iter()
            .find(|row| row.thread_id == good_id)
            .expect("readable row remains present");
        assert!(good.conversation_available);
        let unavailable = response
            .tasks
            .iter()
            .find(|row| row.thread_id == failed_id)
            .expect("provider-unavailable row remains present");
        assert!(!unavailable.conversation_available);
        assert_eq!(
            task_store_get_archived(&state, good_id)
                .await
                .unwrap()
                .unwrap()
                .last_observed_recency_ms,
            before,
            "archived reads must not persist canonical observations"
        );
    }
}
