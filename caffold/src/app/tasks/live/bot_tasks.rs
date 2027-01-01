//! Each open Bot detail owns one full, ordered view of its subscriptions.
use super::{
    ActiveTask, TaskListEventReceivers, TaskListLiveSource, TaskListUpdate, TaskLiveSource,
};
use crate::agent::Conversation;
use crate::app::tasks::{
    active_list::{observe_tasks, tasks_in_managed_worktrees},
    bots,
};
use crate::task_store::TaskStoreError;
use futures_util::{Stream, stream};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize)]
#[serde(tag = "type", content = "payload")]
pub(in crate::app) enum BotTaskListEvent {
    #[serde(rename = "bot-task-list-snapshot")]
    Snapshot(BotTaskList),
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct BotTaskList {
    bot_id: String,
    sections: Vec<Section>,
    unsectioned: Vec<ActiveTask>,
}

#[derive(Clone, PartialEq, Serialize)]
struct Section {
    id: String,
    name: String,
    tasks: Vec<ActiveTask>,
}

impl TaskLiveSource {
    pub(in crate::app) fn bot_task_list(
        &self,
        bot_id: String,
    ) -> impl Stream<Item = BotTaskListEvent> + Send + use<> {
        // Listen before the first read, including on reconnect.
        let source = self.list.clone();
        let changes = source.events.bot_tasks.subscribe();
        let receivers = TaskListEventReceivers::subscribe(&source);

        stream::unfold(
            (
                None::<BotTaskList>,
                HashMap::<String, u64>::new(),
                changes,
                receivers,
            ),
            move |(mut previous, mut revisions, mut changes, mut receivers)| {
                let source = source.clone();
                let bot_id = bot_id.clone();
                async move {
                    loop {
                        if let Some(rows) = previous.as_mut() {
                            // Membership or placement changes require a full read. Conversation
                            // publications already carry the status, even with no Task list open.
                            let update = tokio::select! {
                                _ = receivers.shutdown.recv() => return None,
                                changed = changes.changed() => {
                                    changed.ok()?;
                                    None
                                }
                                removal = receivers.removals.recv() => {
                                    let removed = removal.ok()?;
                                    if !removed.bot && rows.row(&removed.task_id).is_none() {
                                        continue;
                                    }
                                    None
                                }
                                update = receivers.updates.recv() => match update.ok()? {
                                    TaskListUpdate::Task(task) => Some(*task),
                                    TaskListUpdate::Placement(update) if rows.row(&update.task.task_id).is_some() => None,
                                    TaskListUpdate::Refresh => None,
                                    _ => continue,
                                },
                                change = receivers.sync.recv() => {
                                    let publication = change.ok()?;
                                    let Some(current) = rows.row(publication.task_id()) else {
                                        continue;
                                    };
                                    // Like the Active list, drop late detail publications for this Task.
                                    let revision = publication.revision();
                                    if revision > 0 {
                                        let last = revisions.entry(current.task_id.clone()).or_default();
                                        if revision < *last {
                                            continue;
                                        }
                                        *last = revision;
                                    }
                                    publication.task().map(|task| ActiveTask::of(task, current.worktree))
                                }
                            };

                            if let Some(task) = update {
                                let Some(current) = rows.row(&task.task_id) else {
                                    continue;
                                };
                                if *current == task {
                                    continue;
                                }
                                *current = task;
                                break;
                            }
                        }

                        let mut fresh = source.bot_tasks(bot_id.clone()).await?;
                        if previous.as_ref() != Some(&fresh) {
                            revisions.retain(|id, _| fresh.row(id).is_some());
                            previous = Some(fresh);
                            break;
                        }
                    }
                    Some((
                        BotTaskListEvent::Snapshot(previous.clone()?),
                        (previous, revisions, changes, receivers),
                    ))
                }
            },
        )
    }
}

impl BotTaskList {
    fn row(&mut self, id: &str) -> Option<&mut ActiveTask> {
        self.sections
            .iter_mut()
            .flat_map(|s| &mut s.tasks)
            .chain(&mut self.unsectioned)
            .find(|task| task.task_id == id)
    }
}

impl TaskListLiveSource {
    async fn bot_tasks(&self, bot_id: String) -> Option<BotTaskList> {
        let store = self.store.clone();
        let id = bot_id.clone();
        let (sections, mut tasks, worktrees) = tokio::task::spawn_blocking(move || {
            store.read(|tables| {
                if tables.managed_bot(&id)?.is_none() {
                    return Err(TaskStoreError::InvalidRow("unknown bot"));
                }
                let ids = tables.subscribed_tasks(&id)?;
                if ids.is_empty() {
                    return Ok((Vec::new(), Vec::new(), Vec::new()));
                }
                let mut tasks = bots::regular_tasks(tables)?;
                tasks.retain(|task| ids.contains(&task.task_id));
                Ok((
                    tables.managed_sections()?,
                    tasks,
                    tables.managed_worktrees()?,
                ))
            })
        })
        .await
        .ok()?
        .ok()?;

        let codex = self.runtime.usable_codex_connection().await;
        let projection = observe_tasks(
            &tasks,
            &worktrees,
            &self.sessions,
            codex.as_ref(),
            &self.claude,
            &self.grok,
        )
        .await;
        if let Some(connection) = codex {
            for thread in projection.observed_threads {
                self.sessions
                    .observe_listed_thread_metadata(
                        connection.generation,
                        Conversation::from(&thread),
                    )
                    .await;
            }
        }

        let mut live = self
            .runtime
            .task_list_snapshot(projection.snapshot)
            .await
            .tasks
            .into_iter()
            .map(|task| (task.task_id.clone(), task))
            .collect::<HashMap<_, _>>();
        let isolated = tasks_in_managed_worktrees(&worktrees);

        // Keep pinned Tasks in their own Section. Runtime activity never changes the order.
        tasks.sort_by(|a, b| {
            (
                !a.pinned(),
                a.pin_position(),
                a.position_in_section(),
                &a.task_id,
            )
                .cmp(&(
                    !b.pinned(),
                    b.pin_position(),
                    b.position_in_section(),
                    &b.task_id,
                ))
        });

        let mut sections = sections
            .into_iter()
            .map(|section| Section {
                id: section.section_id,
                name: section.logical_path,
                tasks: Vec::new(),
            })
            .collect::<Vec<_>>();
        let mut unsectioned = Vec::new();
        for task in tasks {
            let row = live.remove(&task.task_id).unwrap_or_else(|| {
                ActiveTask::stored(&task, isolated.contains(task.task_id.as_str()))
            });
            if let Some(section) = sections
                .iter_mut()
                .find(|s| task.section_id() == Some(&s.id))
            {
                section.tasks.push(row);
            } else {
                unsectioned.push(row);
            }
        }
        sections.retain(|section| !section.tasks.is_empty());
        Some(BotTaskList {
            bot_id,
            sections,
            unsectioned,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::codex::CodexThreadClient;
    use crate::app::tasks::test_support::task_state_with_codex_client;
    use crate::fs::RootedFs;
    use crate::task_store::{ManagedTask, RunBy};
    use futures_util::StreamExt;
    use serde_json::{Value, json};
    use std::time::Duration;

    #[tokio::test]
    async fn the_gateway_sends_a_full_snapshot_on_reconnect_without_the_task_list() {
        use crate::app::{auth::VerifiedDevice, live_updates};
        use crate::watch::WatchHub;
        use axum::{
            Extension,
            body::Body,
            http::{Request, StatusCode},
        };
        use tokio::sync::watch;
        use tower::ServiceExt;
        use uuid::Uuid;

        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let bot = Uuid::now_v7().to_string();
        state
            .task_store
            .transaction(|t| {
                for task in ["pm", "worker"] {
                    t.insert_managed_task(&ManagedTask::new(task, RunBy::Codex, None, None, None))?;
                }
                t.insert_bot(&bot, "pm")
            })
            .unwrap();
        let app = live_updates::router(
            TaskLiveSource::new(&state),
            WatchHub::new(state.fs.clone(), state.shutdown.clone()),
            watch::channel(None).1,
            state.shutdown.clone(),
        )
        .layer(Extension(VerifiedDevice::fixture()));

        for generation in [1, 2] {
            let response = app
                .clone()
                .oneshot(Request::get("/api/live").body(Body::empty()).unwrap())
                .await
                .unwrap();
            let mut frames = Box::pin(response.into_body().into_data_stream().map(|frame| {
                let frame = frame.unwrap();
                let data = std::str::from_utf8(&frame)
                    .unwrap()
                    .lines()
                    .find_map(|line| line.strip_prefix("data: "))
                    .unwrap();
                serde_json::from_str::<Value>(data).unwrap()
            }));
            let ready = frames.next().await.unwrap();
            let id = ready["connectionId"].as_str().unwrap();

            let control = Request::put(format!("/api/live/{id}/subscriptions"))
                .header("host", "localhost")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "controlRevision":1, "taskList":null, "taskDetail":null, "watches":[],
                        "botTaskList":{"botId":bot, "generation":generation}
                    })
                    .to_string(),
                ))
                .unwrap();
            assert_eq!(
                app.clone().oneshot(control).await.unwrap().status(),
                StatusCode::NO_CONTENT
            );

            tokio::time::timeout(Duration::from_secs(5), async {
                let opened = frames.next().await.unwrap();
                assert_eq!(opened["type"], "channel-open");
                if generation == 1 {
                    let empty = frames.next().await.unwrap();
                    assert_eq!(empty["payload"]["unsectioned"], json!([]));
                    let follow = || {
                        state
                            .lifecycle
                            .set_task_subscription("pm".into(), "worker".into(), true)
                    };
                    let (a, b) = tokio::join!(follow(), follow());
                    a.unwrap();
                    b.unwrap();
                }

                let rows = frames.next().await.unwrap();
                assert_eq!(rows["type"], "bot-task-list-snapshot");
                assert_eq!(rows["channel"], "bot-task-list");
                assert_eq!(rows["generation"], generation);
                assert_eq!(rows["payload"]["botId"], bot);
                let tasks = rows["payload"]["unsectioned"].as_array().unwrap();
                assert_eq!(tasks.len(), 1);
                assert_eq!(tasks[0]["taskId"], "worker");
                assert!(tasks[0].get("recovery").is_none());
            })
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn recovery_moves_a_subscribed_task_into_its_section_while_the_list_is_open() {
        use crate::agent::codex::{CodexThread, MockCodexResponse};
        use crate::app::tasks::test_support::task_thread_list;

        let root = tempfile::tempdir().unwrap();
        let list = task_thread_list("worker", root.path());
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/list", &list),
            MockCodexResponse::ok("thread/list", &list),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        state
            .task_store
            .transaction(|tables| {
                for id in ["pm", "worker"] {
                    tables.insert_managed_task(&ManagedTask::new(
                        id,
                        RunBy::Codex,
                        None,
                        None,
                        None,
                    ))?;
                }
                tables.insert_bot("bot", "pm")?;
                tables.set_task_subscription("bot", "worker", true)?;
                Ok(())
            })
            .unwrap();

        let mut stream = Box::pin(TaskLiveSource::new(&state).bot_task_list("bot".into()));
        let before = snapshot(&mut stream).await;
        assert_eq!(before["sections"], json!([]));
        assert_eq!(before["unsectioned"][0]["taskId"], "worker");

        let thread: CodexThread = serde_json::from_value(list["data"][0].clone()).unwrap();
        let task = state
            .detail
            .record_from_conversation(&Conversation::from(&thread))
            .unwrap();
        let placement = state
            .lifecycle
            .place_active_task(&task)
            .await
            .unwrap()
            .unwrap();
        let section = placement.section.id.clone();
        state
            .task_list_events
            .place(ActiveTask::of(&task, false), placement);
        let after = snapshot(&mut stream).await;
        assert_eq!(after["unsectioned"], json!([]));
        assert_eq!(after["sections"][0]["id"], section);
        assert_eq!(after["sections"][0]["tasks"], before["unsectioned"]);
    }

    #[tokio::test]
    async fn a_bot_listens_to_runtime_changes_and_forgets_an_archived_task() {
        use crate::agent::codex::{CodexThread, MockCodexResponse};
        use crate::app::tasks::{
            TaskDetailPublication, TaskDetailSync,
            detail::loading_detail,
            projection::{TaskRecord, task_record_from_conversation},
            test_support::{record_managed_worktree, task_thread_list},
        };
        use crate::task_store::ManagedWorktreeState;
        let root = tempfile::tempdir().unwrap();
        let list = task_thread_list("worker", root.path());
        let mut reviewing = list.clone();
        reviewing["data"][0]["status"] = json!({
            "type": "active",
            "activeFlags": ["waitingOnApproval", "waitingOnUserInput"]
        });

        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/list", reviewing)]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_section_at_top("dev", "dev")?;
                tables.claim_managed_task_at_top(
                    ManagedTask::new("worker", RunBy::Codex, None, None, None),
                    "Worker",
                    "dev",
                    1,
                )?;
                tables.insert_managed_task(&ManagedTask::new(
                    "pm",
                    RunBy::Codex,
                    None,
                    None,
                    None,
                ))?;
                tables.insert_bot("bot", "pm")?;
                tables.set_task_subscription("bot", "worker", true)?;
                tables.insert_managed_task(&ManagedTask::new(
                    "review",
                    RunBy::Codex,
                    None,
                    None,
                    None,
                ))?;
                tables.insert_bot("another", "review")?;
                tables.set_task_subscription("another", "worker", true)?;
                Ok(())
            })
            .unwrap();
        record_managed_worktree(&state.task_store, "worker", ManagedWorktreeState::Ready);
        state.task_runtime.spawn_test_bridge(client.clone(), 1);

        let mut stream = Box::pin(TaskLiveSource::new(&state).bot_task_list("bot".into()));
        let rows = snapshot(&mut stream).await;
        assert_eq!(rows["sections"][0]["tasks"][0]["title"], "Worker");
        assert_eq!(rows["sections"][0]["tasks"][0]["worktree"], true);
        assert_eq!(
            rows["sections"][0]["tasks"][0]["threadStatus"],
            json!({ "type": "active", "activeFlags": ["waitingOnUserInput"] })
        );
        assert_eq!(client.mock_requests().await.len(), 1);

        let thread: CodexThread = serde_json::from_value(list["data"][0].clone()).unwrap();
        let mut task = task_record_from_conversation(&Conversation::from(&thread), &[], None);
        task.title = "Renamed".into();
        task.background_work = true;
        let publish = |revision, task: TaskRecord| {
            let task_id = task.task_id.clone();
            let mut detail = loading_detail(&task_id, revision, None);
            detail.task = Some(task);
            state
                .task_sync
                .publish(TaskDetailPublication::Sync(Box::new(TaskDetailSync {
                    task_id,
                    revision,
                    detail,
                    reason: "app-server-notification",
                    error: None,
                })));
        };
        let mut elsewhere = task.clone();
        elsewhere.task_id = "elsewhere".into();
        publish(1, elsewhere);
        publish(2, task.clone());
        let rows = snapshot(&mut stream).await;
        let row = &rows["sections"][0]["tasks"][0];
        assert_eq!(row["title"], "Renamed");
        assert_eq!(row["worktree"], true);
        assert_eq!(row["backgroundWork"], true);
        assert_eq!(client.mock_requests().await.len(), 1);

        task.title = "Outdated".into();
        publish(1, task.clone());
        task.title = "Current".into();
        publish(3, task);
        assert_eq!(
            snapshot(&mut stream).await["sections"][0]["tasks"][0]["title"],
            "Current"
        );

        state
            .lifecycle
            .archive_record("worker")
            .await
            .unwrap()
            .unwrap();
        state.task_list_events.remove("elsewhere", "deleted");
        state.task_list_events.remove("worker", "archived");
        assert_eq!(snapshot(&mut stream).await["sections"], json!([]));
        assert!(
            state
                .task_store
                .read(|tables| tables.subscribed_bots("worker"))
                .unwrap()
                .is_empty()
        );
        assert!(
            state
                .lifecycle
                .set_task_subscription("pm".into(), "worker".into(), true)
                .await
                .is_err()
        );
        assert!(
            state
                .lifecycle
                .set_task_subscription("absent".into(), "worker".into(), true)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn two_views_follow_the_same_bot_without_the_task_list_or_a_conversation() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let agent = RunBy::Claude {
            cwd: root.path().display().to_string(),
            config_dir: None,
        };
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_section_at_top("docs", "docs")?;
                tables.insert_managed_section_at_top("dev", "project/dev")?;
                for id in ["pm", "review", "pinned", "other", "pending", "worker"] {
                    let mut task = ManagedTask::new(id, agent.clone(), None, None, None);
                    task.display_name = format!("Task {id}");
                    tables.insert_managed_task(&task)?;
                }
                tables.insert_bot("one", "pm")?;
                tables.insert_bot("two", "review")?;
                tables.place_managed_task_at_top("pinned", "dev")?;
                tables.place_managed_task_at_top("worker", "dev")?;
                tables.place_managed_task_at_top("other", "docs")?;
                tables.pin_managed_task("pinned")?;
                Ok(())
            })
            .unwrap();

        let source = TaskLiveSource::new(&state);
        let mut missing = Box::pin(source.bot_task_list("missing".into()));
        assert!(missing.next().await.is_none());
        let mut first = Box::pin(source.bot_task_list("one".into()));
        let empty = json!({"botId":"one", "sections":[], "unsectioned":[]});
        assert_eq!(snapshot(&mut first).await, empty);

        let runtime = &state.task_runtime;
        for id in ["pm", "review", "absent"] {
            assert!(
                runtime
                    .execute_mcp_tool("pm", "subscribe_task", json!({"taskId":id}))
                    .await
                    .is_err()
            );
        }

        for id in ["worker", "worker", "pinned", "pending"] {
            runtime
                .execute_mcp_tool("pm", "subscribe_task", json!({"taskId":id}))
                .await
                .unwrap();
        }
        runtime
            .execute_mcp_tool("review", "subscribe_task", json!({"taskId":"other"}))
            .await
            .unwrap();
        let rows = snapshot(&mut first).await;
        assert_eq!(rows["sections"].as_array().unwrap().len(), 1);
        assert_eq!(rows["sections"][0]["name"], "project/dev");
        assert_eq!(rows["sections"][0]["tasks"][0]["taskId"], "pinned");
        assert_eq!(rows["sections"][0]["tasks"][1]["taskId"], "worker");
        assert_eq!(rows["unsectioned"][0]["taskId"], "pending");

        let mut second = Box::pin(source.bot_task_list("one".into()));
        assert_eq!(snapshot(&mut second).await, rows);
        let mut other = Box::pin(source.bot_task_list("two".into()));
        assert_eq!(
            snapshot(&mut other).await["sections"][0]["tasks"][0]["taskId"],
            "other"
        );

        let list = async |arguments| {
            let response = runtime
                .execute_mcp_tool("pm", "list_tasks", arguments)
                .await
                .unwrap();
            serde_json::from_str::<Value>(&response).unwrap()["tasks"].clone()
        };
        assert_eq!(
            list(json!({"subscribedOnly":true}))
                .await
                .as_array()
                .unwrap()
                .len(),
            3
        );
        let filtered = list(json!({"sectionId":"dev","query":"WORK","subscribedOnly":true})).await;
        assert_eq!(filtered[0]["taskId"], "worker");
        assert_eq!(filtered.as_array().unwrap().len(), 1);
        assert_eq!(
            list(json!({"sectionId":"docs","subscribedOnly":true})).await,
            json!([])
        );
        assert_eq!(
            list(json!({"subscribedOnly":false})).await,
            list(json!({})).await
        );
        assert_eq!(list(json!({})).await.as_array().unwrap().len(), 4);

        state
            .task_store
            .transaction(|tables| {
                tables.place_managed_task_at_top("worker", "docs")?;
                Ok(())
            })
            .unwrap();
        state.task_list_events.refresh();
        let moved = snapshot(&mut first).await;
        assert_eq!(moved["sections"][1]["name"], "docs");
        assert_eq!(moved["sections"][1]["tasks"][0]["taskId"], "worker");
        assert_eq!(snapshot(&mut second).await, moved);

        // Unrelated and unchanged rows must not precede the next actual change.
        let worker = state
            .task_store
            .read(|tables| tables.managed_task("worker"))
            .unwrap()
            .unwrap();
        let mut row = ActiveTask::stored(&worker, false);
        state.task_list_events.update(row.clone());
        let mut elsewhere = row.clone();
        elsewhere.task_id = "other".into();
        state.task_list_events.update(elsewhere);
        row.unseen = true;
        state.task_list_events.update(row.clone());
        state.task_list_events.update(row);
        let updated = snapshot(&mut first).await;
        assert_eq!(updated["sections"][1]["tasks"][0]["unseen"], true);
        assert_eq!(snapshot(&mut second).await, updated);

        drop(first);
        for id in ["worker", "pinned", "pending", "pending"] {
            runtime
                .execute_mcp_tool("pm", "unsubscribe_task", json!({"taskId":id}))
                .await
                .unwrap();
        }
        assert_eq!(snapshot(&mut second).await, empty);
        drop(second);
        assert_eq!(
            snapshot(&mut Box::pin(source.bot_task_list("one".into()))).await,
            empty
        );
        assert!(client.mock_requests().await.is_empty());
    }

    async fn snapshot(stream: &mut (impl Stream<Item = BotTaskListEvent> + Unpin)) -> Value {
        let event = tokio::time::timeout(Duration::from_secs(5), stream.next())
            .await
            .expect("subscription list update")
            .unwrap();
        let wire = json!(event);
        assert_eq!(wire["type"], "bot-task-list-snapshot");
        wire["payload"].clone()
    }
}
