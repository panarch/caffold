use super::TaskDetailQuery;
use super::store::task_store_mark_seen;
use crate::agent::{Conversation, ThreadStatus};
use crate::app::error::ApiError;
use crate::app::tasks::active_list::{ActiveTask, runs_in_managed_worktree};
use crate::app::tasks::bots;
use crate::app::tasks::generated_images::GeneratedImageError;
use crate::app::tasks::presence::{active_record, moved_refusal};
use crate::app::tasks::projection::apply_managed_task_metadata;
use crate::app::tasks::{TaskDetailResponse, TaskRecord, TaskState, task_activity_ms};
use crate::task_store::ManagedTask;
use axum::Json;
use axum::body::Body;
use axum::extract::Path as AxumPath;
use axum::extract::{Query, State};
use axum::http::{HeaderValue, header};
use axum::response::Response;

pub(super) async fn task_detail(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
    Query(query): Query<TaskDetailQuery>,
) -> Result<Json<TaskDetailResponse>, ApiError> {
    state
        .detail
        .get(&task_id, query.cursor.as_deref())
        .await
        .map(Json)
}

/// Record that a person has looked at a Task.
///
/// What is written is Caffold's own — when this Task was last seen — so the
/// answer describes the Task as well as it can be described without waking
/// anything. Codex is asked, because asking it is cheap and refreshes what the
/// session store knows; Claude is not, because reaching a Claude Task that
/// nobody is watching means starting a process, and a person clicking a row did
/// not ask for that. The Task list and the Task's viewers hear that it is seen.
pub(super) async fn mark_task_seen(
    State(state): State<TaskState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<TaskRecord>, ApiError> {
    let managed = active_record(&state.task_store, &task_id).await?;
    let worktree = runs_in_managed_worktree(&state.task_store, &task_id).await?;
    let agent = state.task_runtime.task_agent(&task_id).await?;
    let snapshot = state.task_sessions.snapshot(&task_id).await;

    let mut task = match agent.codex() {
        Some(connection) => {
            let conversation = Conversation::from(&connection.client.read_thread(&task_id).await?);
            state
                .task_sessions
                .observe_thread_metadata(conversation.clone())
                .await;
            state.detail.record_from_conversation(&conversation)?
        }
        None => match snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.conversation.as_ref())
        {
            Some(conversation) => state.detail.record_from_conversation(conversation)?,
            None => state
                .detail
                .recorded_detail(&task_id, None)
                .await?
                .and_then(|detail| detail.task)
                .unwrap_or_else(|| unavailable_task_record(&managed)),
        },
    };

    // Recovered native history can expose a completion that no live event
    // recorded in the Task index. Acknowledge that observed completion, without
    // promoting a history read into a live turn event or acknowledging a later
    // completion that arrives while the store operation is pending.
    task.last_completed_ms = snapshot
        .as_ref()
        .and_then(|snapshot| snapshot.turns_page.as_ref())
        .into_iter()
        .flat_map(|page| page.turns.iter())
        .filter_map(|turn| turn.completed_at_ms)
        .max()
        .max(managed.last_completed_at_ms);

    let activity_ms = task_activity_ms(&task);
    let Some(managed) =
        task_store_mark_seen(&state, &task_id, activity_ms, task.last_completed_ms).await?
    else {
        return Err(moved_refusal(&state.task_store, &task_id).await);
    };

    task.bot_id = bots::bot_id(&state.task_store, &task_id).await?;
    apply_managed_task_metadata(&mut task, &managed);

    let task = TaskRecord {
        thread_status: state
            .task_runtime
            .task_status(&task_id, task.thread_status)
            .await,
        ..task
    };

    if task.bot_id.is_some() {
        state.task_list_events.refresh_bots();
    } else {
        notify_task_updated(&state, ActiveTask::of(&task, worktree));
    }

    state
        .detail
        .publish_local_change(&task_id, "task-seen")
        .await;

    Ok(Json(task))
}

pub(super) async fn task_generated_image(
    State(state): State<TaskState>,
    AxumPath((task_id, item_id)): AxumPath<(String, String)>,
) -> Result<Response, ApiError> {
    let bytes = state
        .task_events
        .generated_images()
        .load(&task_id, &item_id)
        .await
        .map_err(|error| generated_image_api_error(error, &task_id, &item_id))?;

    let mut response = Response::new(Body::from(bytes));
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    Ok(response)
}

pub(super) fn generated_image_api_error(
    error: GeneratedImageError,
    task_id: &str,
    item_id: &str,
) -> ApiError {
    let message = match error {
        GeneratedImageError::NotFound => {
            format!("generated image was not found for task {task_id}: {item_id}")
        }
        GeneratedImageError::Unavailable => {
            format!("generated image is no longer available for task {task_id}: {item_id}")
        }
    };
    ApiError::NotFound {
        code: "generated_image_unavailable",
        message,
    }
}

pub(super) async fn task_command_output(
    State(state): State<TaskState>,
    AxumPath((task_id, item_id)): AxumPath<(String, String)>,
) -> Result<Response, ApiError> {
    let managed = active_record(&state.task_store, &task_id).await?;

    let unavailable = || ApiError::NotFound {
        code: "command_output_unavailable",
        message: "Full command output is unavailable.".into(),
    };
    let output = state
        .task_runtime
        .command_output(&managed, &item_id)
        .await?
        .ok_or_else(unavailable)?;

    let length = output.byte_len;
    let mut response = Response::new(Body::from_stream(output.chunks));
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );

    Ok(response)
}

fn unavailable_task_record(managed: &ManagedTask) -> TaskRecord {
    let activity_ms = managed
        .last_observed_recency_ms
        .unwrap_or(managed.claimed_at_ms);
    TaskRecord {
        bot_id: None,
        id: managed.task_id.clone(),
        task_id: managed.task_id.clone(),
        conversation_available: false,
        title: managed.display_name.clone(),
        preview: "Conversation unavailable".to_string(),
        thread_status: ThreadStatus::NotLoaded,
        background_work: false,
        background_blocks_archive: false,
        latest_turn_status: None,
        active_turn: None,
        cwd: String::new(),
        cwd_path: None,
        relative_cwd: String::new(),
        worktree: None,
        created_ms: activity_ms,
        updated_ms: activity_ms,
        recency_ms: Some(activity_ms),
        last_completed_ms: managed.last_completed_at_ms,
        last_event_summary: None,
        unseen: managed.unseen(),
        claude_config_dir: managed.run_by.claude_config_dir().map(str::to_string),
    }
}

pub(super) fn notify_task_updated(state: &TaskState, task: ActiveTask) {
    state.task_list_events.update(task);
}

#[cfg(test)]
mod tests {
    use super::super::router;
    use super::super::test_task_stream;
    use crate::agent;
    use crate::agent::codex::CodexThreadClient;
    use crate::agent::codex::{MockCodexResponse, conversation_item};
    use crate::app::tasks::detail::DetailLiveEvent;
    use crate::fs::MAX_IMAGE_BYTES;
    use futures_util::StreamExt;
    use serde_json::{Value as JsonValue, json};
    use tower::ServiceExt;

    use super::super::TaskListUpdate;
    use super::super::store::task_store_get;
    use super::*;
    use crate::{
        app::tasks::{
            events::{task_event_from_item, task_event_record},
            test_support::*,
        },
        fs::RootedFs,
        task_store::{ManagedTask, ManagedWorktreeState, RunBy},
    };

    #[tokio::test]
    async fn long_live_turn_keeps_order_across_completion_http_pages_and_browser_reattachment() {
        use crate::agent::codex::{decode_notification, session_events};
        use std::collections::HashMap;

        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-long-live-http";
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": root.path(), "thread": {
                    "id": thread_id, "cwd": root.path(), "preview": "Long turn", "status": {"type": "active", "activeFlags": []},
                    "createdAt": 1.0, "updatedAt": 1.0, "turns": []
                }, "initialTurnsPage": {"data": [], "nextCursor": null}
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();

        let started = decode_notification("turn/started", json!({
            "threadId": thread_id, "turn": {"id": "long", "status": "inProgress", "startedAt": 2.0, "itemsView": "notLoaded", "items": []}
        })).unwrap();
        for report in session_events(&started, &client).await {
            state
                .task_sessions
                .apply_session_event_with_outcome(1, &report)
                .await;
        }
        for index in 0..600 {
            let item = if index == 300 {
                json!({"id": "native-question", "clientId": "question", "type": "userMessage", "content": [{"type": "text", "text": "A question while working"}]})
            } else {
                json!({"id": format!("work-{index}"), "type": "commandExecution", "command": "check", "status": "completed", "aggregatedOutput": format!("result {index}")})
            };
            let notification = decode_notification("item/completed", json!({
                "threadId": thread_id, "turnId": "long", "completedAtMs": 3000 + index, "item": item
            })).unwrap();
            for report in session_events(&notification, &client).await {
                state
                    .task_sessions
                    .apply_session_event_with_outcome(1, &report)
                    .await;
            }
        }
        let before = state
            .task_events
            .for_thread(thread_id)
            .into_iter()
            .map(|event| (event.id, event.position))
            .collect::<HashMap<_, _>>();
        assert_eq!(before.len(), 601);

        let mut live = test_task_stream(state.clone(), thread_id.to_string())
            .await
            .unwrap();
        assert!(matches!(live.next().await, Some(DetailLiveEvent::Sync(_))));
        let completed = decode_notification("turn/completed", json!({
            "threadId": thread_id, "turn": {"id": "long", "status": "completed", "startedAt": 2.0,
                "completedAt": 5.0, "itemsView": "summary", "items": [{"id": "answer", "type": "agentMessage", "phase": "final_answer", "text": "Final answer"}]}
        })).unwrap();
        for report in session_events(&completed, &client).await {
            state
                .task_sessions
                .apply_session_event_with_outcome(1, &report)
                .await;
        }
        let answer = tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                let event = serde_json::to_value(live.next().await.unwrap()).unwrap();
                if event["type"] == "task-event"
                    && event["payload"]["event"]["payload"]["itemId"] == "answer"
                {
                    break event["payload"].clone();
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(
            answer["event"]["position"],
            json!({"anchorMs": 2000, "index": 601})
        );
        assert!(answer["eventRevision"].as_u64().unwrap() > 600);

        let app = router(state.clone());
        let mut cursor: Option<String> = None;
        let mut seen = HashMap::new();
        let mut pages = 0;
        loop {
            let query = cursor.as_ref().map(|cursor| {
                url::form_urlencoded::Serializer::new(String::new())
                    .append_pair("cursor", cursor)
                    .finish()
            });
            let uri = format!(
                "/api/tasks/{thread_id}{}",
                query.map(|query| format!("?{query}")).unwrap_or_default()
            );
            let response = app
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri(uri)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), axum::http::StatusCode::OK);
            let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
                .await
                .unwrap();
            let body: JsonValue = serde_json::from_slice(&bytes).unwrap();
            let events = body["events"].as_array().unwrap();
            assert!(events.len() <= 102);
            for event in events {
                seen.insert(
                    event["id"].as_str().unwrap().to_string(),
                    event["position"].clone(),
                );
            }
            pages += 1;
            cursor = body["eventsPage"]["nextCursor"]
                .as_str()
                .map(str::to_string);
            if cursor.is_none() {
                break;
            }
            assert!(pages < 10, "pagination must make progress");
        }
        assert_eq!(seen.len(), 603);
        assert_eq!(pages, 7);
        for (id, position) in before {
            assert_eq!(seen[&id], serde_json::to_value(position).unwrap());
        }
        assert!(
            seen[&format!("{thread_id}:long:question")]["index"]
                .as_u64()
                .unwrap()
                < seen[&format!("{thread_id}:long:answer")]["index"]
                    .as_u64()
                    .unwrap()
        );

        drop(live);
        let mut reattached = test_task_stream(state.clone(), thread_id.to_string())
            .await
            .unwrap();
        assert!(matches!(
            reattached.next().await,
            Some(DetailLiveEvent::Sync(_))
        ));
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume"]
        );
    }

    #[tokio::test]
    async fn task_detail_http_projects_the_canonical_file_link_contract() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-file-link-detail-http";
        let task = root
            .path()
            .join("Library/Application Support/Caffold/data/worktrees/example");
        let policy = task.join("docs/review/policy.md");
        std::fs::create_dir_all(policy.parent().unwrap()).unwrap();
        std::fs::write(&policy, "# Review Policy\n").unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::delayed_ok(
            "thread/resume",
            resumed_task(thread_id, &task),
            std::time::Duration::from_secs(1),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        cache_and_manage_test_thread(&state, thread_id, &task).await;
        state.task_events.publish_local(task_event_record(
            thread_id,
            "assistant",
            "assistant_message",
            "File-link HTTP projection",
            Some(json!({
                "text": format!(
                    "[Policy]({}:22) [Missing](missing.rs) [External](https://example.com)",
                    policy.display()
                )
            })),
            1,
        ));

        let response = router(state)
            .oneshot(
                axum::http::Request::builder()
                    .method("GET")
                    .uri(format!("/api/tasks/{thread_id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .expect("Task detail response");

        assert_eq!(response.status(), axum::http::StatusCode::OK);
        assert_eq!(
            response.headers()[axum::http::header::CONTENT_TYPE],
            "application/json"
        );
        let body = axum::body::to_bytes(response.into_body(), 64 * 1024)
            .await
            .expect("Task detail body");
        let body: JsonValue = serde_json::from_slice(&body).expect("Task detail JSON");

        assert_eq!(
            body["events"][0]["payload"]["text"],
            "[Policy](docs/review/policy.md#L22) Missing [External](https://example.com)"
        );
        assert_eq!(body["fileLinks"].as_array().unwrap().len(), 2);
        assert_eq!(
            body["fileLinks"][0]["eventId"],
            format!("{thread_id}:assistant")
        );
        assert_eq!(body["fileLinks"][0]["linkId"], 0);
        assert_eq!(body["fileLinks"][0]["target"], "docs/review/policy.md#L22");
        assert_eq!(body["fileLinks"][0]["status"], "resolved");
        assert_eq!(
            body["fileLinks"][0]["path"],
            "Library/Application Support/Caffold/data/worktrees/example/docs/review/policy.md"
        );
        assert_eq!(
            body["fileLinks"][0]["taskRelativePath"],
            "docs/review/policy.md"
        );
        assert_eq!(body["fileLinks"][0]["line"], 22);
        assert_eq!(body["fileLinks"][1]["linkId"], 1);
        assert_eq!(body["fileLinks"][1]["target"], "missing.rs");
        assert_eq!(body["fileLinks"][1]["status"], "rejected");
        assert_eq!(body["fileLinks"][1]["reason"], "not_found");
    }

    #[tokio::test]
    async fn task_live_source_projects_live_file_links_before_http_framing() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-file-link-stream-http";
        let task = root.path().join("task");
        std::fs::create_dir(&task).unwrap();
        std::fs::write(task.join("live.rs"), "pub fn live() {}\n").unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::delayed_ok(
            "thread/resume",
            resumed_task(thread_id, &task),
            std::time::Duration::from_secs(1),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        cache_and_manage_test_thread(&state, thread_id, &task).await;

        let mut events = test_task_stream(state.clone(), thread_id.to_string())
            .await
            .expect("Task live source");
        assert!(matches!(
            events.next().await,
            Some(DetailLiveEvent::Sync(_))
        ));

        let published = state.task_events.publish_local(task_event_record(
            thread_id,
            "live-assistant",
            "assistant_message",
            "Live file-link projection",
            Some(json!({ "text": "[Live](live.rs:9:3)" })),
            2,
        ));

        let payload = tokio::time::timeout(std::time::Duration::from_millis(500), async {
            loop {
                let event = events.next().await.expect("Task live source remains open");
                if matches!(&event, DetailLiveEvent::Event(_)) {
                    break serde_json::to_value(event).expect("Task live event JSON");
                }
            }
        })
        .await
        .expect("Live Task event");
        let payload = &payload["payload"];

        assert_eq!(payload["taskId"], thread_id);
        assert_eq!(payload["event"]["taskId"], thread_id);
        assert_eq!(payload["eventRevision"], published.revision);
        assert_eq!(payload["event"]["payload"]["text"], "[Live](live.rs#L9)");
        assert_eq!(payload["fileLinks"].as_array().unwrap().len(), 1);
        assert_eq!(
            payload["fileLinks"][0]["eventId"],
            format!("{thread_id}:live-assistant")
        );
        assert_eq!(payload["fileLinks"][0]["linkId"], 0);
        assert_eq!(payload["fileLinks"][0]["target"], "live.rs#L9");
        assert_eq!(payload["fileLinks"][0]["status"], "resolved");
        assert_eq!(payload["fileLinks"][0]["path"], "task/live.rs");
        assert_eq!(payload["fileLinks"][0]["taskRelativePath"], "live.rs");
        assert_eq!(payload["fileLinks"][0]["line"], 9);
    }

    #[tokio::test]
    async fn unknown_deep_link_is_not_found_without_reading_app_server_state() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-unknown-deep-link";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        let error = task_detail(
            State(state),
            AxumPath(thread_id.to_string()),
            Query(TaskDetailQuery { cursor: None }),
        )
        .await
        .expect_err("an unknown task route must be refused");

        assert!(matches!(
            error,
            ApiError::NotFound {
                code: "task_not_found",
                ..
            }
        ));
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn archived_deep_link_says_archived_without_reading_app_server_state() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-archived-deep-link";
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new(thread_id, RunBy::Codex, Some(1), None, None),
                1,
            )
            .unwrap();
        state.task_store.archive(thread_id, 2).unwrap().unwrap();

        let error = task_detail(
            State(state),
            AxumPath(thread_id.to_string()),
            Query(TaskDetailQuery { cursor: None }),
        )
        .await
        .expect_err("an archived task route must be refused");

        assert!(matches!(
            error,
            ApiError::Conflict {
                code: "task_archived",
                ..
            }
        ));
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn a_claude_task_is_marked_seen_without_asking_codex_about_it() {
        // Codex has never heard of a Claude conversation. Asking it made the
        // request fail, so nothing was written and the Task came back unseen on
        // the next read.
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let thread_id = "claude-thread";
        state
            .task_store
            .claim(
                ManagedTask {
                    run_by: RunBy::Claude {
                        cwd: root.path().display().to_string(),
                        config_dir: None,
                    },
                    ..ManagedTask::new(thread_id, RunBy::Codex, Some(1_000), None, None)
                },
                1,
            )
            .unwrap();
        // A turn that finished while nobody was looking is what makes it unseen.
        state
            .task_store
            .record_completed_turn(thread_id, 4_000, false)
            .unwrap();
        assert!(
            state.task_store.get(thread_id).unwrap().unwrap().unseen(),
            "a Task whose turn finished unwatched starts unseen"
        );
        let mut signals = state.task_runtime.subscribe();

        let Json(task) = mark_task_seen(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("a Claude Task can be marked seen");

        assert!(!task.unseen);
        assert!(
            !state.task_store.get(thread_id).unwrap().unwrap().unseen(),
            "and it stays seen when the Task is read again"
        );
        assert!(
            state.task_runtime.usage_diagnostics().threads.is_empty(),
            "nothing woke an agent to answer a click"
        );
        assert!(
            state.task_sessions.snapshot(thread_id).await.is_none() && signals.try_recv().is_err(),
            "a Task without a session has no viewer to tell, and gets no session for it"
        );
    }

    #[tokio::test]
    async fn marking_a_task_seen_tells_the_list_whether_it_runs_in_a_managed_worktree() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let thread_id = "claude-isolated-thread";
        state
            .task_store
            .claim(
                ManagedTask::new(
                    thread_id,
                    RunBy::Claude {
                        cwd: root.path().display().to_string(),
                        config_dir: None,
                    },
                    Some(1_000),
                    None,
                    None,
                ),
                1,
            )
            .unwrap();
        record_managed_worktree(&state.task_store, thread_id, ManagedWorktreeState::Ready);
        let (_, mut updates) = state.task_list_events.subscribe();

        let _ = mark_task_seen(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .expect("the Task is marked seen");

        let update = tokio::time::timeout(std::time::Duration::from_secs(1), updates.recv())
            .await
            .expect("the list update is sent before the answer")
            .unwrap();
        let TaskListUpdate::Task(task) = update else {
            panic!("marking a Task seen updates its Active list row");
        };
        assert_eq!(task.task_id, thread_id);
        assert!(!task.unseen);
        assert!(task.worktree);
    }

    #[tokio::test]
    async fn marking_a_task_seen_does_not_expose_an_agent_wait_to_the_list() {
        let root = tempfile::tempdir().unwrap();
        let id = "seen-during-review";
        let mut thread = task_thread_list(id, root.path())["data"][0].clone();
        thread["status"] = json!({"type": "active", "activeFlags": ["waitingOnApproval"]});

        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({ "thread": thread }),
        )]);

        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, id, root.path()).await;
        state.task_store.update_completed_at(id, 9_000).unwrap();
        let (_, mut updates) = state.task_list_events.subscribe();

        let Json(task) = mark_task_seen(State(state), AxumPath(id.to_owned()))
            .await
            .unwrap();

        let TaskListUpdate::Task(row) = updates.try_recv().unwrap() else {
            panic!("the seen Task updates its list row");
        };

        let running = ThreadStatus::Active {
            active_flags: vec![],
        };
        assert_eq!(row.thread_status, running);
        assert_eq!(task.thread_status, running);
    }

    #[tokio::test]
    async fn mark_seen_tracks_completion_separately_from_canonical_recency() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-seen";
        let mut thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        thread["updatedAt"] = json!(10.0);
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({ "thread": thread }),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .update_completed_at(thread_id, 9_000)
            .unwrap();
        assert_eq!(
            task_store_get(&state, thread_id)
                .await
                .unwrap()
                .unwrap()
                .last_seen_activity_ms,
            None
        );

        let task = mark_task_seen(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .unwrap();

        assert!(!task.0.unseen);
        let managed = task_store_get(&state, thread_id).await.unwrap().unwrap();
        assert_eq!(managed.last_seen_activity_ms, Some(9_000));
        assert_eq!(managed.last_completed_at_ms, Some(9_000));
        assert_eq!(managed.last_observed_recency_ms, Some(10_000));
    }

    #[tokio::test]
    async fn marking_a_task_seen_tells_its_viewers_at_the_revision_it_moved_to() {
        use crate::app::tasks::TaskDetailPublication;
        use std::time::Duration;

        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-seen-viewed";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/read",
            json!({ "thread": thread }),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, thread_id, root.path()).await;
        state
            .task_store
            .update_completed_at(thread_id, 9_000)
            .unwrap();
        let mut viewers = state.task_sync.subscribe_updates();

        let Json(task) = mark_task_seen(State(state.clone()), AxumPath(thread_id.to_string()))
            .await
            .unwrap();

        assert!(!task.unseen);
        let publication = tokio::time::timeout(Duration::from_secs(1), viewers.recv())
            .await
            .expect("being seen reaches the Task's viewers")
            .expect("the viewers' channel stays open");
        let TaskDetailPublication::State(seen) = publication else {
            panic!("being seen changes the Task beside its conversation");
        };
        assert_eq!(seen.task_id, thread_id);
        assert!(!seen.task.as_ref().unwrap().unseen);
        assert_eq!(
            seen.revision,
            state
                .task_sessions
                .snapshot(thread_id)
                .await
                .unwrap()
                .revision,
            "the state carries the revision being seen moved the session to"
        );
    }

    #[tokio::test]
    async fn marking_recovered_antigravity_history_seen_keeps_it_seen_without_a_native_call() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "recovered-antigravity";
        // Populate the shared canonical history through its real subscription
        // boundary. The seen route must use this history without waking ACP.
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "thread/resume",
            json!({
                "cwd": root.path(), "thread": thread,
                "initialTurnsPage": {"data": [{
                    "id": "native-execution", "status": "completed",
                    "startedAt": 3.0, "completedAt": 5.0, "items": []
                }], "nextCursor": null}
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new(
                    thread_id,
                    RunBy::Antigravity {
                        cwd: root.path().display().to_string(),
                    },
                    Some(1_000),
                    None,
                    None,
                ),
                1,
            )
            .unwrap();

        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, thread_id)
            .await
            .unwrap();
        let before = state
            .detail
            .cached(thread_id)
            .await
            .unwrap()
            .0
            .task
            .unwrap();
        assert!(before.unseen);
        assert_eq!(before.last_completed_ms, Some(5_000));
        assert_eq!(
            state
                .task_store
                .get(thread_id)
                .unwrap()
                .unwrap()
                .last_completed_at_ms,
            None
        );

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .method("PUT")
                    .uri(format!("/api/tasks/{thread_id}/seen"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let task: TaskRecord = serde_json::from_slice(&bytes).unwrap();
        assert!(!task.unseen);
        assert_eq!(task.last_completed_ms, Some(5_000));
        let stored = state.task_store.get(thread_id).unwrap().unwrap();
        assert_eq!(stored.last_seen_activity_ms, Some(5_000));
        assert_eq!(
            stored.last_completed_at_ms, None,
            "a read is not a live completion"
        );
        assert!(
            !state
                .detail
                .cached(thread_id)
                .await
                .unwrap()
                .0
                .task
                .unwrap()
                .unseen
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(method, _)| method.as_str())
                .collect::<Vec<_>>(),
            ["thread/resume"]
        );
    }

    #[tokio::test]
    async fn generated_image_route_serves_only_the_registered_task_item() {
        const ONE_PIXEL_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let item = conversation_item(
            &json!({
                "type": "imageGeneration",
                "id": "image_1",
                "status": "completed",
                "result": ONE_PIXEL_PNG,
                "savedPath": null
            }),
            agent::ActivityStatus::Completed,
        )
        .expect("a generated image item");
        state.task_events.publish_provider_lifecycle(
            task_event_from_item("thread_1", "turn_1", 1, &item).expect("generated image event"),
            1,
        );

        let response = router(state.clone())
            .oneshot(
                axum::http::Request::get("/api/tasks/thread_1/generated-images/image_1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .expect("generated image response");
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "image/png"
        );
        assert_eq!(
            response
                .headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .unwrap(),
            "nosniff"
        );
        let bytes = axum::body::to_bytes(response.into_body(), MAX_IMAGE_BYTES as usize)
            .await
            .expect("generated image body");
        assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

        let response = router(state)
            .oneshot(
                axum::http::Request::get("/api/tasks/thread_2/generated-images/image_1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .expect("wrong task response");
        assert_eq!(response.status(), axum::http::StatusCode::NOT_FOUND);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .expect("wrong task error body");
        let body: JsonValue = serde_json::from_slice(&body).expect("wrong task error json");
        assert_eq!(body["error"]["code"], "generated_image_unavailable");
    }

    #[tokio::test]
    async fn an_agent_without_separate_command_output_is_not_started_to_look_for_it() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new("thread", RunBy::Codex, Some(1), None, None),
                1,
            )
            .unwrap();

        let error = task_command_output(State(state), AxumPath(("thread".into(), "item".into())))
            .await
            .unwrap_err();
        assert!(matches!(
            error,
            ApiError::NotFound {
                code: "command_output_unavailable",
                ..
            }
        ));

        assert!(client.mock_requests().await.is_empty());
    }
}
