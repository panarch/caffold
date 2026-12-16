//! One Bot owns its graph. Linked Tasks and schedules keep their original owners.
mod mutations;
use super::{
    active_list::{ActiveTask, observe_tasks, tasks_in_managed_worktrees},
    live::TaskListEvents,
    runtime::TaskRuntime,
    schedules,
    sessions::TaskSessions,
};
use crate::{
    agent::task_management_tools::board::BoardCall,
    task_store::{
        BotBox, BotIssue, ManagedTask, ManagedWorktree, TaskStore, TaskStoreError, TaskStoreTables,
    },
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

type Result<T> = std::result::Result<T, TaskStoreError>;

pub(super) async fn execute(
    runtime: &TaskRuntime,
    sessions: &TaskSessions,
    store: TaskStore,
    events: TaskListEvents,
    caller: String,
    call: BoardCall,
) -> std::result::Result<Value, String> {
    let result = tokio::task::spawn_blocking(move || match call {
        BoardCall::Board | BoardCall::Issues(_) | BoardCall::Closed(_) => store.read(|t| {
            let bot = schedules::owner(t, &caller)?;
            match call {
                BoardCall::Closed(cursor) => closed(t, &bot, cursor.as_deref()).map(View::plain),
                BoardCall::Issues(ids) => read(t, &bot, Some(&ids), true),
                _ => read(t, &bot, None, true),
            }
        }),
        command => {
            let links = matches!(command, BoardCall::Link(_));
            let (bot, answer) = store.transaction(|t| {
                let bot = schedules::owner(t, &caller)?;
                let answer = mutations::apply(t, &bot, command)?;
                Ok((bot, answer))
            })?;
            if links {
                events.refresh_bot_schedules()
            } else {
                events.refresh_board(bot);
            }
            Ok(View::plain(answer))
        }
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    Ok(result.project(runtime, sessions).await)
}

pub(super) fn delete(
    store: &TaskStore,
    events: &TaskListEvents,
    bot: &str,
    issue: &str,
) -> Result<()> {
    store.transaction(|t| {
        let row = owned(t, bot, issue, 0)?;
        if row.closed_at.is_none() {
            return Err(TaskStoreError::IssueOpen);
        }
        let ids = [row.issue_id];
        t.remove_issue_edges(&ids)?;
        t.remove_issue_labels(&ids)?;
        t.clear_schedule_issue(issue)?;
        t.delete_issue(issue)
    })?;
    events.refresh_board(bot.into());
    events.refresh_bot_schedules();
    Ok(())
}

pub(super) struct View {
    payload: Value,
    active: Vec<ManagedTask>,
    sections: HashSet<String>,
    worktrees: Vec<ManagedWorktree>,
}

impl View {
    fn plain(payload: Value) -> Self {
        Self {
            payload,
            active: vec![],
            sections: HashSet::new(),
            worktrees: vec![],
        }
    }

    pub(super) async fn project(mut self, runtime: &TaskRuntime, sessions: &TaskSessions) -> Value {
        if !self.active.is_empty() {
            let codex = runtime.usable_codex_connection().await;
            let projection = observe_tasks(
                &self.active,
                &self.worktrees,
                sessions,
                codex.as_ref(),
                runtime.claude(),
                runtime.grok(),
            )
            .await;
            let mut live = projection
                .snapshot
                .tasks
                .into_iter()
                .map(|task| (task.task_id.clone(), task))
                .collect::<HashMap<_, _>>();
            let isolated = tasks_in_managed_worktrees(&self.worktrees);
            if let Some(tasks) = self.payload["tasks"].as_array_mut() {
                for task in self.active {
                    let current = live.remove(&task.task_id).unwrap_or_else(|| {
                        ActiveTask::stored(&task, isolated.contains(task.task_id.as_str()))
                    });
                    let recovery = task
                        .section_id()
                        .is_none_or(|id| !self.sections.contains(id));
                    tasks.push(task_row(&current, recovery));
                }
            }
        }
        self.payload
    }
}

// Recency and message timestamps do not change what the board displays.
pub(super) fn task_row(task: &ActiveTask, recovery: bool) -> Value {
    json!({
        "taskId": task.task_id, "title": task.title, "archived": false, "recovery": recovery,
        "threadStatus": task.thread_status, "backgroundWork": task.background_work,
        "unseen": task.unseen, "worktree": task.worktree,
    })
}

// Web clients already follow the current schedules separately. MCP must also
// work when nobody has a board open. Neither path includes prompt bodies.
pub(super) fn read(
    t: &mut TaskStoreTables<'_>,
    bot: &str,
    requested: Option<&[String]>,
    mcp: bool,
) -> Result<View> {
    require_bot(t, bot)?;
    let rows = match requested {
        Some(ids) => ids
            .iter()
            .enumerate()
            .map(|(i, id)| owned(t, bot, id, i))
            .collect::<Result<Vec<_>>>()?,
        None => t.open_issues(bot)?,
    };
    let ids = rows.iter().map(|r| r.issue_id.clone()).collect::<Vec<_>>();
    let labels = t.bot_labels(bot)?;
    let boxes = t.bot_boxes(bot)?;
    let box_ids = boxes
        .iter()
        .map(|b| b.box_id.as_str())
        .collect::<HashSet<_>>();
    let links = t.issue_labels(&ids)?;
    let mut edges = t.issue_edges(&ids)?;
    let mut neighbors = BTreeMap::new();
    let included = ids.iter().collect::<HashSet<_>>();
    if requested.is_some() {
        for edge in &edges {
            for id in [&edge.source_issue_id, &edge.target_issue_id] {
                if !included.contains(id)
                    && !neighbors.contains_key(id)
                    && let Some(row) = t.issue(id)?.filter(|r| r.bot_id == bot)
                {
                    neighbors.insert(id.clone(), summary(&row, &box_ids));
                }
            }
        }
    }
    let known = |id: &String| included.contains(id) || neighbors.contains_key(id);
    edges.retain(|e| known(&e.source_issue_id) && known(&e.target_issue_id));
    edges.sort_by(|a, b| {
        (&a.source_issue_id, &a.target_issue_id).cmp(&(&b.source_issue_id, &b.target_issue_id))
    });
    let mut assignments: HashMap<&str, HashSet<&str>> = HashMap::new();
    for link in &links {
        assignments
            .entry(&link.issue_id)
            .or_default()
            .insert(&link.label_id);
    }
    let mut issues = Vec::new();
    let mut seen = HashSet::new();
    let mut active = Vec::new();
    let mut tasks = Vec::new();
    for row in &rows {
        let mut issue = summary(row, &box_ids);
        issue["row"] = json!(row.row_index);
        issue["column"] = json!(row.column_index);
        issue["taskId"] = json!(row.task_id);
        issue["labelIds"] = json!(
            labels
                .iter()
                .filter(|l| assignments
                    .get(row.issue_id.as_str())
                    .is_some_and(|set| set.contains(l.label_id.as_str())))
                .map(|l| &l.label_id)
                .collect::<Vec<_>>()
        );
        if requested.is_some() {
            issue["description"] = json!(row.description);
        }
        issues.push(issue);
        if let Some(id) = &row.task_id
            && seen.insert(id)
            && let Some(task) = regular_task(t, id)?
        {
            if task.archived_at_ms.is_some() {
                tasks.push(json!({"taskId":id,"title":task.display_name,"archived":true}));
            } else {
                active.push(task);
            }
        }
    }
    let mut payload = json!({"botId":bot,"issues":issues,"edges":edges,"labels":labels,"boxes":box_summaries(&boxes),"tasks":tasks});
    if requested.is_some() {
        payload["neighbors"] = json!(neighbors.values().collect::<Vec<_>>());
    }
    if mcp {
        let linked = t
            .current_schedules(bot)?
            .into_iter()
            .filter(|s| s.issue_id.as_ref().is_some_and(|id| included.contains(id)))
            .map(|s| {
                json!({
                    "scheduleId": s.schedule_id, "issueId": s.issue_id, "name": s.name,
                    "nextRunAt": s.next_run_at.map(schedules::instant)
                })
            })
            .collect::<Vec<_>>();
        payload["schedules"] = json!(linked);
    }
    let worktrees = if active.is_empty() {
        vec![]
    } else {
        t.managed_worktrees()?
    };
    Ok(View {
        payload,
        sections: if active.is_empty() {
            HashSet::new()
        } else {
            t.managed_sections()?
                .into_iter()
                .map(|r| r.section_id)
                .collect()
        },
        active,
        worktrees,
    })
}

pub(super) fn closed(
    t: &mut TaskStoreTables<'_>,
    bot: &str,
    cursor: Option<&str>,
) -> Result<Value> {
    require_bot(t, bot)?;
    let before = cursor
        .map(|raw| {
            let mut parts = raw.splitn(3, ':');
            if parts.next() != Some(bot) {
                return Err(TaskStoreError::InvalidCursor);
            }
            let at = parts
                .next()
                .and_then(|s| s.parse::<i64>().ok())
                .filter(|v| *v >= 0)
                .ok_or(TaskStoreError::InvalidCursor)?;
            let id = parts
                .next()
                .filter(|id| Uuid::parse_str(id).is_ok())
                .ok_or(TaskStoreError::InvalidCursor)?;
            Ok((at, id))
        })
        .transpose()?;
    let mut rows = t.closed_issues(bot, before, 21)?;
    let next = if rows.len() > 20 {
        rows.truncate(20);
        rows.last()
            .and_then(|r| r.closed_at.map(|at| format!("{bot}:{at}:{}", r.issue_id)))
    } else {
        None
    };
    let ids = rows.iter().map(|r| r.issue_id.clone()).collect::<Vec<_>>();
    let links = t.issue_labels(&ids)?;
    let labels = t.bot_labels(bot)?;
    let boxes = t.bot_boxes(bot)?;
    let box_ids = boxes
        .iter()
        .map(|b| b.box_id.as_str())
        .collect::<HashSet<_>>();
    let issues = rows
        .iter()
        .map(|r| {
            let mut item = summary(r, &box_ids);
            item["labels"] = json!(
                labels
                    .iter()
                    .filter(|l| links
                        .iter()
                        .any(|pair| pair.issue_id == r.issue_id && pair.label_id == l.label_id))
                    .collect::<Vec<_>>()
            );
            item
        })
        .collect::<Vec<_>>();
    Ok(json!({"issues":issues,"nextCursor":next}))
}

fn require_bot(t: &mut TaskStoreTables<'_>, bot: &str) -> Result<()> {
    if t.managed_bot(bot)?.is_none() {
        return Err(TaskStoreError::BoardInput("Unknown bot.".into()));
    }
    Ok(())
}
fn regular_task(t: &mut TaskStoreTables<'_>, id: &str) -> Result<Option<ManagedTask>> {
    if t.bot_for_task(id)?.is_some() {
        return Ok(None);
    }
    if let Some(task) = t.managed_task(id)? {
        return Ok(Some(task));
    }
    t.archived_managed_task(id)
}
fn owned(t: &mut TaskStoreTables<'_>, bot: &str, id: &str, index: usize) -> Result<BotIssue> {
    t.issue(id)?
        .filter(|r| r.bot_id == bot)
        .ok_or_else(|| mutations::invalid(index, "Unknown issue."))
}
fn box_summaries(boxes: &[BotBox]) -> Vec<Value> {
    boxes
        .iter()
        .map(|row| {
            let mut item = json!(row);
            item["path"] = json!(format!("/bots/{}/board?box={}", row.bot_id, row.box_id));
            item
        })
        .collect()
}

fn summary(row: &BotIssue, box_ids: &HashSet<&str>) -> Value {
    let box_id = row.box_id.as_deref().filter(|id| box_ids.contains(id));
    json!({"issueId":row.issue_id,"boxId":box_id,"title":row.title,"closedAt":row.closed_at.map(schedules::instant),"path":path(row)})
}
fn path(row: &BotIssue) -> String {
    format!("/bots/{}/board?issue={}", row.bot_id, row.issue_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        agent::{
            codex::CodexThreadClient,
            task_management_tools::{TaskManagementCall, task_management_call},
        },
        app::tasks::{live::TaskLiveSource, test_support::task_state_with_codex_client},
        fs::RootedFs,
        task_store::RunBy,
    };
    use futures_util::StreamExt;
    fn seed(s: &TaskStore) {
        s.transaction(|t| {
            for id in ["pm", "editor", "worker"] {
                t.insert_managed_task(&ManagedTask::new(id, RunBy::Codex, None, None, None))?;
            }
            t.insert_bot("a", "pm")?;
            t.insert_bot("b", "editor")
        })
        .unwrap()
    }
    fn command(name: &str, args: Value) -> BoardCall {
        let TaskManagementCall::Board(call) = task_management_call(name, &args).unwrap().unwrap()
        else {
            panic!()
        };
        call
    }
    fn write(s: &TaskStore, bot: &str, name: &str, args: Value) -> Result<Value> {
        let call = command(name, args);
        s.transaction(|t| mutations::apply(t, bot, call))
    }
    fn view(s: &TaskStore) -> Value {
        s.read(|t| read(t, "a", None, true)).unwrap().payload
    }

    #[tokio::test]
    async fn board_gateway_follows_committed_issues_across_reconnects() {
        use crate::app::live_updates;
        use crate::watch::WatchHub;
        use axum::{
            body::Body,
            http::{Request, StatusCode},
        };
        use std::time::Duration;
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
        );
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
                        "botBoard":{"botId":bot, "generation":generation}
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
                assert_eq!(opened["channel"], "bot-board");
                if generation == 1 {
                    assert_eq!(frames.next().await.unwrap()["payload"]["issues"], json!([]));
                    write(
                        &state.task_store,
                        &bot,
                        "create_issues",
                        json!({"issues": [
                            {"title": "From the conversation", "row": -2, "column": 3}
                        ]}),
                    )
                    .unwrap();
                    state.task_list_events.refresh_board(bot.clone());
                }
                let event = frames.next().await.unwrap();
                assert_eq!(event["type"], "bot-board-snapshot");
                assert_eq!(event["generation"], generation);
                assert_eq!(event["payload"]["botId"], bot);
                assert_eq!(event["payload"]["issues"][0]["row"], -2);
            })
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn linked_tasks_publish_only_visible_changes_without_a_subscription() {
        use crate::agent::{
            Conversation,
            codex::{CodexThread, MockCodexResponse},
        };
        use crate::app::tasks::{
            TaskDetailPublication, TaskDetailSync,
            detail::loading_detail,
            projection::{TaskRecord, task_record_from_conversation},
            test_support::task_thread_list,
        };
        let root = tempfile::tempdir().unwrap();
        let list = task_thread_list("worker", root.path());
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/list", &list)]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        seed(&state.task_store);
        let created = write(
            &state.task_store,
            "a",
            "create_issues",
            json!({"issues":[
                {"title":"Review","row":1,"column":0,"taskId":"worker"},
                {"title":"Ship","row":1,"column":1,"taskId":"worker"}
            ]}),
        )
        .unwrap();
        state.task_runtime.spawn_test_bridge(client.clone(), 1);
        let mut stream = Box::pin(TaskLiveSource::new(&state).bot_board("a".into()));
        let first = stream.next().await.unwrap();
        assert_eq!(first["payload"]["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(first["payload"]["tasks"][0]["recovery"], true);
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

        let change = stream.next().await.unwrap();
        assert_eq!(change["payload"]["changedTaskId"], "worker");
        assert_eq!(change["payload"]["tasks"][0]["title"], "Renamed");
        assert_eq!(change["payload"]["tasks"][0]["backgroundWork"], true);
        publish(3, task.clone());
        task.title = "Outdated".into();
        publish(1, task.clone());
        task.title = "Current".into();
        publish(4, task.clone());
        assert_eq!(
            stream.next().await.unwrap()["payload"]["tasks"][0]["title"],
            "Current"
        );
        assert_eq!(client.mock_requests().await.len(), 1);
        state
            .lifecycle
            .archive_record("worker")
            .await
            .unwrap()
            .unwrap();
        state.task_list_events.remove("elsewhere", "deleted");
        state.task_list_events.remove("worker", "archived");
        assert_eq!(
            stream.next().await.unwrap()["payload"]["tasks"][0]["archived"],
            true
        );
        let rows = &created["issues"];
        write(
            &state.task_store,
            "a",
            "close_issues",
            json!({"issueIds":[rows[0]["issueId"],rows[1]["issueId"]]}),
        )
        .unwrap();
        state.task_list_events.refresh_board("a".into());
        assert_eq!(stream.next().await.unwrap()["payload"]["issues"], json!([]));
        publish(5, task);
        let update = stream.next().await.unwrap();
        assert_eq!(update["type"], "bot-board-invalidated");
        assert_eq!(update["payload"]["taskId"], "worker");
        assert!(
            state
                .task_store
                .read(|t| t.subscribed_bots("worker"))
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn both_stores_validate_final_cells_and_keep_the_graph_when_closed() {
        let dir = tempfile::tempdir().unwrap();
        for s in [
            TaskStore::memory().unwrap(),
            TaskStore::redb(dir.path().join("test.redb")).unwrap(),
        ] {
            seed(&s);
            let submit = |name, args| write(&s, "a", name, args);
            let labels = submit(
                "create_labels",
                json!({"labels": [
                    {"name":"long edge label","color":"amber"},
                    {"name":"unused","color":"slate"}
                ]}),
            )
            .unwrap();
            let l = &labels["labels"][0]["labelId"];
            let rows = submit("create_issues", json!({"issues": [
                {"title":"A","description":"  **a**\n","row":-1,"column":0,"taskId":"worker","labelIds":[l]},
                {"title":"B","row":0,"column":0}
            ]})).unwrap();
            let a = &rows["issues"][0]["issueId"];
            let b = &rows["issues"][1]["issueId"];
            let before = view(&s);
            // A storage error after a valid write must roll back the whole batch.
            let failed = s.transaction(|t| {
                let call = command(
                    "create_issues",
                    json!({"issues": [
                        {"title":"First","row":3,"column":2},
                        {"title":"Second","row":3,"column":3}
                    ]}),
                );
                mutations::apply(t, "a", call)?;
                let duplicate = t.issue(a.as_str().unwrap())?.unwrap();
                t.insert_issues(&[duplicate])
            });
            assert!(failed.is_err());
            assert_eq!(view(&s), before);
            assert_eq!(before["issues"][0]["labelIds"][0], *l);
            assert!(before["issues"][0].get("description").is_none());
            let error = submit(
                "update_issues",
                json!({"issues": [
                    {"issueId":a,"row":1,"column":1},
                    {"issueId":b,"row":1,"column":1}
                ]}),
            )
            .unwrap_err()
            .to_string();
            assert!(error.contains("Item 2") && error.contains("(1, 1)"));
            assert!(
                submit(
                    "update_issues",
                    json!({"issues": [
                        {"issueId":a,"title":"Changed"},
                        {"issueId":b,"taskId":"editor"}
                    ]})
                )
                .is_err()
            );
            assert!(write(&s, "b", "close_issues", json!({"issueIds":[a]})).is_err());
            assert_eq!(view(&s), before);
            submit(
                "update_issues",
                json!({"issues": [
                    {"issueId":a,"row":0,"column":0},
                    {"issueId":b,"row":-1,"column":0}
                ]}),
            )
            .unwrap();
            let ab = json!({"sourceIssueId":a,"targetIssueId":b});
            let ba = json!({"sourceIssueId":b,"targetIssueId":a,"labelId":l});
            submit("set_issue_edges", json!({"edges":[ab,ba]})).unwrap();
            assert!(submit("set_issue_edges", json!({"edges":[ab]})).is_err());
            assert!(
                submit(
                    "set_issue_edges",
                    json!({"edges":[{"sourceIssueId":a,"targetIssueId":a}]})
                )
                .is_err()
            );
            submit(
                "update_labels",
                json!({"labels":[{"labelId":l,"name":"renamed","color":"pink","position":-2}]}),
            )
            .unwrap();
            s.transaction(|t| {
                t.archive_managed_task("worker", 1234)?;
                Ok(())
            })
            .unwrap();
            assert_eq!(view(&s)["tasks"][0]["archived"], true);
            submit("close_issues", json!({"issueIds":[a]})).unwrap();
            assert_eq!(view(&s)["edges"], json!([]));
            let id = a.as_str().unwrap().to_string();
            let detail = s.read(|t| read(t, "a", Some(&[id]), true)).unwrap().payload;
            assert_eq!(detail["issues"][0]["description"], "  **a**\n");
            assert_eq!(detail["neighbors"][0]["issueId"], *b);
            assert_eq!(detail["edges"].as_array().unwrap().len(), 2);
            let foreign = write(
                &s,
                "b",
                "create_labels",
                json!({"labels":[{"name":"B","color":"green"}]}),
            )
            .unwrap();
            let before = view(&s);
            let bad = submit("create_issues", json!({"issues":[
                {"title":"Valid","row":3,"column":0},
                {"title":"Invalid","row":4,"column":0,"labelIds":[foreign["labels"][0]["labelId"]]}
            ]})).unwrap_err().to_string();
            assert!(bad.contains("Item 2"));
            assert_eq!(view(&s), before);
            submit(
                "set_issue_edges",
                json!({"edges":[{"sourceIssueId":a,"targetIssueId":b,"labelId":l}]}),
            )
            .unwrap();
            submit(
                "update_issues",
                json!({"issues":[{"issueId":a,"description":"","labelIds":[],"taskId":null}]}),
            )
            .unwrap();
            let id = a.as_str().unwrap().to_string();
            let cleared = s.read(|t| read(t, "a", Some(&[id]), true)).unwrap().payload;
            assert_eq!(cleared["issues"][0]["labelIds"], json!([]));
            assert!(cleared["issues"][0]["taskId"].is_null());
            assert_eq!(cleared["issues"][0]["description"], "");
            submit("delete_labels", json!({"labelIds":[l]})).unwrap();
            let occupy = submit(
                "create_issues",
                json!({"issues":[{"title":"C","row":0,"column":0}]}),
            )
            .unwrap();
            let conflict = submit("reopen_issues", json!({"issues":[{"issueId":a}]}))
                .unwrap_err()
                .to_string();
            assert!(conflict.contains(occupy["issues"][0]["issueId"].as_str().unwrap()));
            assert!(conflict.contains("(0, 0)"));
            assert!(
                submit(
                    "update_issues",
                    json!({"issues":[{"issueId":a,"row":2,"column":0}]})
                )
                .is_err()
            );
            assert!(submit("close_issues", json!({"issueIds":[a]})).is_err());
            submit(
                "reopen_issues",
                json!({"issues":[{"issueId":a,"row":2,"column":0}]}),
            )
            .unwrap();
            assert!(submit("reopen_issues", json!({"issues":[{"issueId":a}]})).is_err());
            let after = view(&s);
            assert_eq!(after["edges"].as_array().unwrap().len(), 2);
            assert!(
                after["edges"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|e| e["labelId"].is_null())
            );
            submit("remove_issue_edges", json!({"edges":[ab]})).unwrap();
            submit(
                "update_issues",
                json!({"issues": [
                    {"issueId":a,"title":"updated","description":"","taskId":null,"labelIds":[]}
                ]}),
            )
            .unwrap();
            assert_eq!(view(&s)["tasks"], json!([]));
            assert_eq!(view(&s)["edges"][0]["sourceIssueId"], *b);
        }
    }
    #[test]
    fn box_order_is_stable_and_an_overflow_does_not_insert_part_of_a_batch() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        write(
            &s,
            "a",
            "create_boxes",
            json!({"boxes":[
                {"name":"Review","color":"blue","position":-2},
                {"name":"Publish","color":"green","position":-2},
                {"name":"Later","color":"pink"}
            ]}),
        )
        .unwrap();
        let before = view(&s);
        let boxes = &before["boxes"];
        assert_eq!(boxes[0]["position"], -2);
        assert_eq!(boxes[1]["position"], -2);
        assert!(boxes[0]["boxId"].as_str().unwrap() < boxes[1]["boxId"].as_str().unwrap());
        assert_eq!(boxes[2]["position"], -1);

        let error = write(
            &s,
            "a",
            "create_boxes",
            json!({"boxes":[
                {"name":"Last","color":"red","position":i64::MAX},
                {"name":"Next","color":"blue"}
            ]}),
        )
        .unwrap_err();
        assert!(error.to_string().contains("Item 2"));
        assert_eq!(view(&s), before);
    }

    #[test]
    fn final_cells_and_membership_commit_together() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let created = write(
            &s,
            "a",
            "create_boxes",
            json!({"boxes":[
                {"name":"Build","color":"blue"},{"name":"Review","color":"amber"}
            ]}),
        )
        .unwrap();
        let first = &created["boxes"][0]["boxId"];
        let second = &created["boxes"][1]["boxId"];
        assert_eq!(created["boxes"][1]["position"], 1);
        assert_eq!(
            created["boxes"][1]["path"],
            format!("/bots/a/board?box={}", second.as_str().unwrap())
        );
        let labels = write(
            &s,
            "a",
            "create_labels",
            json!({"labels":[{"name":"Test","color":"gray"}]}),
        )
        .unwrap();
        let label = &labels["labels"][0]["labelId"];
        let created = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[
                {"title":"Map","row":0,"column":1,"boxId":first,"description":"Before","labelIds":[label]},
                {"title":"Phone","row":1,"column":1,"boxId":first},
                {"title":"Other","row":-1,"column":0,"boxId":null}
            ]}),
        ).unwrap();
        let a = &created["issues"][0]["issueId"];
        let b = &created["issues"][1]["issueId"];
        let c = &created["issues"][2]["issueId"];
        let detail = || {
            s.read(|t| {
                read(
                    t,
                    "a",
                    Some(&[a.as_str().unwrap().into(), b.as_str().unwrap().into()]),
                    true,
                )
            })
            .unwrap()
            .payload
        };
        let before = detail();
        assert_eq!(before["issues"][1]["boxId"], *first);
        let duplicate = write(
            &s,
            "a",
            "update_issues",
            json!({"issues":[
                {"issueId":a,"row":1,"column":1,"boxId":second,"description":"After","labelIds":[]},
                {"issueId":b,"row":1,"column":1,"boxId":null}
            ]}),
        )
        .unwrap_err();
        assert!(duplicate.to_string().contains("Item 2"));
        assert_eq!(detail(), before);
        assert!(
            write(
                &s,
                "a",
                "update_issues",
                json!({"issues":[{"issueId":a,"row":-1,"column":0,"boxId":null}]})
            )
            .is_err()
        );
        assert_eq!(detail(), before);

        write(
            &s,
            "a",
            "update_issues",
            json!({"issues":[
                {"issueId":a,"row":1,"column":1,"boxId":second,"description":"After","labelIds":[]},
                {"issueId":b,"row":0,"column":1}
            ]}),
        )
        .unwrap();
        let after = detail();
        assert_eq!(after["issues"][0]["boxId"], *second);
        assert_eq!(after["issues"][0]["row"], 1);
        assert_eq!(after["issues"][0]["description"], "After");
        assert_eq!(after["issues"][0]["labelIds"], json!([]));
        assert_eq!(after["issues"][1]["boxId"], *first);
        assert_eq!(after["issues"][1]["row"], 0);

        write(&s, "a", "close_issues", json!({"issueIds":[a]})).unwrap();
        write(
            &s,
            "a",
            "update_issues",
            json!({"issues":[
                {"issueId":a,"boxId":first},{"issueId":b,"row":1,"column":1}
            ]}),
        )
        .unwrap();
        assert_eq!(
            s.read(|t| closed(t, "a", None)).unwrap()["issues"][0]["boxId"],
            *first
        );
        let conflict = write(
            &s,
            "a",
            "update_issues",
            json!({"issues":[
                {"issueId":a,"boxId":null},{"issueId":c,"row":1,"column":1}
            ]}),
        )
        .unwrap_err();
        assert!(conflict.to_string().contains("Item 2"));
        assert!(write(&s, "a", "reopen_issues", json!({"issues":[{"issueId":a}]})).is_err());
        write(
            &s,
            "a",
            "reopen_issues",
            json!({"issues":[{"issueId":a,"row":0,"column":1}]}),
        )
        .unwrap();
        assert_eq!(detail()["issues"][0]["boxId"], *first);
        write(
            &s,
            "a",
            "update_issues",
            json!({"issues":[{"issueId":a,"boxId":null}]}),
        )
        .unwrap();
        let cleared = detail();
        assert!(cleared["issues"][0]["boxId"].is_null());
        assert_eq!(cleared["issues"][1]["boxId"], *first);
    }

    #[test]
    fn box_edits_and_owner_cleanup_survive_reopening_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("boxes.redb");
        let s = TaskStore::redb(&path).unwrap();
        seed(&s);
        let created = write(
            &s,
            "a",
            "create_boxes",
            json!({"boxes":[
                {"name":"Build","color":"blue"}
            ]}),
        )
        .unwrap();
        let id = &created["boxes"][0]["boxId"];
        write(
            &s,
            "b",
            "create_boxes",
            json!({"boxes":[
                {"name":"Private","color":"gray"}
            ]}),
        )
        .unwrap();
        write(
            &s,
            "a",
            "update_boxes",
            json!({"boxes":[
                {"boxId":id,"name":"Review","position":-1}
            ]}),
        )
        .unwrap();
        s.transaction(|t| t.remove_bot_boxes("b")).unwrap();
        drop(s);

        let s = TaskStore::redb(&path).unwrap();
        let board = view(&s);
        assert_eq!(board["boxes"][0]["boxId"], *id);
        assert_eq!(board["boxes"][0]["position"], -1);
        assert_eq!(board["boxes"][0]["name"], "Review");
        assert_eq!(board["boxes"][0]["color"], "blue");
        assert!(s.read(|t| t.bot_boxes("b")).unwrap().is_empty());
    }

    #[test]
    fn deleting_boxes_clears_only_their_members_including_closed_issues() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("boxes.redb");
        let s = TaskStore::redb(&path).unwrap();
        seed(&s);
        let other = write(
            &s,
            "b",
            "create_boxes",
            json!({"boxes":[{"name":"Private","color":"red"}]}),
        )
        .unwrap();
        let foreign = &other["boxes"][0]["boxId"];
        let created = write(
            &s,
            "a",
            "create_boxes",
            json!({"boxes":[{"name":"QA","color":"pink"}]}),
        )
        .unwrap();
        let id = &created["boxes"][0]["boxId"];
        let invalid = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[{"title":"No","row":0,"column":0,"boxId":foreign}]}),
        )
        .unwrap_err();
        let unknown = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[{"title":"No","row":0,"column":0,"boxId":"missing"}]}),
        )
        .unwrap_err();
        assert_eq!(invalid.to_string(), unknown.to_string());
        assert_eq!(view(&s)["issues"], json!([]));
        let created = write(
            &s,
            "a",
            "create_issues",
            json!({"issues":[
                {"title":"First","row":0,"column":0,"boxId":id,"taskId":"worker"},
                {"title":"Second","row":0,"column":1,"boxId":id}
            ]}),
        )
        .unwrap();
        let a = created["issues"][0]["issueId"].as_str().unwrap();
        let b = created["issues"][1]["issueId"].as_str().unwrap();
        write(
            &s,
            "a",
            "set_issue_edges",
            json!({"edges":[{"sourceIssueId":a,"targetIssueId":b}]}),
        )
        .unwrap();
        write(
            &s,
            "a",
            "update_issues",
            json!({"issues":[{"issueId":b,"boxId":null}]}),
        )
        .unwrap();
        assert_eq!(
            s.read(|t| t.issue(a)).unwrap().unwrap().box_id.as_deref(),
            id.as_str()
        );
        write(
            &s,
            "a",
            "update_issues",
            json!({"issues":[{"issueId":b,"boxId":id}]}),
        )
        .unwrap();
        write(&s, "a", "close_issues", json!({"issueIds":[b]})).unwrap();
        drop(s);

        let s = TaskStore::redb(&path).unwrap();
        let before = view(&s);
        assert!(write(&s, "a", "delete_boxes", json!({"boxIds":[id,foreign]})).is_err());
        assert!(
            write(
                &s,
                "a",
                "update_boxes",
                json!({"boxes":[{"boxId":id,"position":2},{"boxId":foreign,"name":"fail"}]})
            )
            .is_err()
        );
        assert!(
            write(
                &s,
                "a",
                "update_issues",
                json!({"issues":[{"issueId":a,"boxId":null},{"issueId":b,"boxId":foreign}]})
            )
            .is_err()
        );
        assert_eq!(view(&s), before);
        let deletion = command("delete_boxes", json!({"boxIds":[id]}));
        let rolled_back = s.transaction(|t| {
            mutations::apply(t, "a", deletion)?;
            Err::<(), _>(TaskStoreError::InvalidRow("injected_transaction_failure"))
        });
        assert!(rolled_back.is_err());
        assert_eq!(view(&s), before);
        assert_eq!(
            s.read(|t| t.issue(b)).unwrap().unwrap().box_id.as_deref(),
            id.as_str()
        );

        write(&s, "a", "delete_boxes", json!({"boxIds":[id]})).unwrap();
        assert_eq!(view(&s)["boxes"], json!([]));
        assert!(s.read(|t| t.issue(a)).unwrap().unwrap().box_id.is_none());
        assert!(s.read(|t| t.issue(b)).unwrap().unwrap().box_id.is_none());
        write(&s, "a", "reopen_issues", json!({"issues":[{"issueId":b}]})).unwrap();
        let board = view(&s);
        assert_eq!(board["edges"][0]["sourceIssueId"], a);
        assert_eq!(
            s.read(|t| t.issue(a)).unwrap().unwrap().task_id.as_deref(),
            Some("worker")
        );
        assert_eq!(s.read(|t| t.bot_boxes("b")).unwrap().len(), 1);

        s.transaction(|t| {
            let mut row = t.issue(a)?.unwrap();
            row.box_id = Some(foreign.as_str().unwrap().into());
            t.update_issue(&row)
        })
        .unwrap();
        let detail = s
            .read(|t| read(t, "a", Some(&[a.into()]), false))
            .unwrap()
            .payload;
        assert_eq!(detail["issues"][0]["boxId"], Value::Null);
        assert_eq!(detail["boxes"], json!([]));
    }

    #[test]
    fn closed_page_has_a_stable_scoped_cursor_even_for_a_single_batch() {
        let s = TaskStore::memory().unwrap();
        seed(&s);
        let batch = (0..23)
            .map(|i| json!({"title":"x","row":i,"column":0}))
            .collect::<Vec<_>>();
        let created = write(&s, "a", "create_issues", json!({"issues":batch})).unwrap();
        let ids = created["issues"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| &v["issueId"])
            .collect::<Vec<_>>();
        write(&s, "a", "close_issues", json!({"issueIds":ids})).unwrap();
        let page = s.read(|t| closed(t, "a", None)).unwrap();
        let cursor = page["nextCursor"].as_str().unwrap();
        assert!(s.read(|t| closed(t, "b", Some(cursor))).is_err());
        assert!(s.read(|t| closed(t, "a", Some("a:1:no"))).is_err());
        let end = s.read(|t| closed(t, "a", Some(cursor))).unwrap();
        assert!(end["nextCursor"].is_null());
        let all = page["issues"]
            .as_array()
            .unwrap()
            .iter()
            .chain(end["issues"].as_array().unwrap())
            .map(|v| v["issueId"].as_str().unwrap())
            .collect::<HashSet<_>>();
        assert_eq!(all.len(), 23);
    }
    #[tokio::test]
    async fn independent_boards_receive_commits_and_detail_only_invalidations() {
        let dir = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(dir.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        seed(&state.task_store);
        let source = TaskLiveSource::new(&state);
        let mut streams = [
            Box::pin(source.bot_board("a".into())),
            Box::pin(source.bot_board("a".into())),
        ];
        for s in &mut streams {
            assert_eq!(s.next().await.unwrap()["payload"]["issues"], json!([]));
        }
        let call = |caller: &str, name: &str, args: Value| {
            execute(
                &state.task_runtime,
                &state.task_sessions,
                state.task_store.clone(),
                state.task_list_events.clone(),
                caller.to_owned(),
                command(name, args),
            )
        };
        assert!(call("worker", "get_board", json!({})).await.is_err());
        let boxes = call(
            "pm",
            "create_boxes",
            json!({"boxes":[{"name":"Build","color":"blue"}]}),
        )
        .await
        .unwrap();
        let box_id = &boxes["boxes"][0]["boxId"];
        for stream in &mut streams {
            assert_eq!(
                stream.next().await.unwrap()["payload"]["boxes"],
                boxes["boxes"]
            );
        }
        call(
            "pm",
            "update_boxes",
            json!({"boxes":[{"boxId":box_id,"name":"Review","color":"amber","position":-2}]}),
        )
        .await
        .unwrap();
        for stream in &mut streams {
            let event = stream.next().await.unwrap();
            assert_eq!(event["payload"]["boxes"][0]["name"], "Review");
            assert_eq!(event["payload"]["boxes"][0]["color"], "amber");
            assert_eq!(event["payload"]["boxes"][0]["position"], -2);
        }
        let args = json!({"issues":[{"title":"New","row":0,"column":0}]});
        call("editor", "create_issues", args.clone()).await.unwrap();
        let result = call("pm", "create_issues", args).await.unwrap();
        let id = result["issues"][0]["issueId"].as_str().unwrap();
        for s in &mut streams {
            assert_eq!(
                s.next().await.unwrap()["payload"]["issues"][0]["issueId"],
                id
            );
        }
        call(
            "pm",
            "update_issues",
            json!({"issues":[{"issueId":id,"boxId":box_id}]}),
        )
        .await
        .unwrap();
        for stream in &mut streams {
            assert_eq!(
                stream.next().await.unwrap()["payload"]["issues"][0]["boxId"],
                *box_id
            );
        }
        call(
            "pm",
            "update_issues",
            json!({"issues":[{"issueId":id,"description":"Body"}]}),
        )
        .await
        .unwrap();
        assert_eq!(
            streams[0].next().await.unwrap()["type"],
            "bot-board-invalidated"
        );
        assert_eq!(
            call("pm", "get_issues", json!({"issueIds":[id]}))
                .await
                .unwrap()["issues"][0]["description"],
            "Body"
        );
        assert!(delete(&state.task_store, &state.task_list_events, "a", id).is_err());
        call("pm", "close_issues", json!({"issueIds":[id]}))
            .await
            .unwrap();
        assert_eq!(
            call("pm", "list_closed_issues", json!({})).await.unwrap()["issues"][0]["issueId"],
            id
        );
        assert_eq!(
            streams[0].next().await.unwrap()["payload"]["issues"],
            json!([])
        );
        call(
            "pm",
            "update_issues",
            json!({"issues":[{"issueId":id,"boxId":null}]}),
        )
        .await
        .unwrap();
        assert_eq!(
            streams[0].next().await.unwrap()["type"],
            "bot-board-invalidated"
        );
        assert!(delete(&state.task_store, &state.task_list_events, "b", id).is_err());
        call(
            "pm",
            "update_issues",
            json!({"issues":[{"issueId":id,"boxId":box_id}]}),
        )
        .await
        .unwrap();
        delete(&state.task_store, &state.task_list_events, "a", id).unwrap();
        assert_eq!(
            call("pm", "get_board", json!({})).await.unwrap()["boxes"][0]["boxId"],
            *box_id
        );
        assert!(
            call("worker", "delete_boxes", json!({"boxIds":[box_id]}))
                .await
                .is_err()
        );
        call("pm", "delete_boxes", json!({"boxIds":[box_id]}))
            .await
            .unwrap();
        assert_eq!(
            call("pm", "get_board", json!({})).await.unwrap()["boxes"],
            json!([])
        );
        assert!(
            call("pm", "get_issues", json!({"issueIds":[id]}))
                .await
                .is_err()
        );
        assert_eq!(
            call("editor", "get_board", json!({})).await.unwrap()["issues"][0]["title"],
            "New"
        );
    }

    #[tokio::test]
    async fn http_detail_and_delete_recheck_owner_and_state_and_leave_the_promises() {
        use crate::{app::tasks::routes, task_store::BotSchedule};
        use axum::{
            body::Body,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;
        let dir = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(dir.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let s = &state.task_store;
        seed(s);
        let created = write(
            s,
            "a",
            "create_issues",
            json!({"issues":[{"title":"A","row":0,"column":0},{"title":"B","row":1,"column":0}]}),
        )
        .unwrap();
        let id = created["issues"][0]["issueId"].as_str().unwrap();
        let other = &created["issues"][1]["issueId"];
        write(
            s,
            "a",
            "set_issue_edges",
            json!({"edges": [
                {"sourceIssueId":id,"targetIssueId":other},
                {"sourceIssueId":other,"targetIssueId":id}
            ]}),
        )
        .unwrap();
        s.transaction(|t| {
            for (name, next) in [("active", Some(5000)), ("ended", None)] {
                t.insert_schedule(&BotSchedule {
                    schedule_id: name.into(),
                    bot_id: "a".into(),
                    name: name.into(),
                    prompt: "report".into(),
                    dtstart: "20990101T000000Z".into(),
                    rrule: None,
                    next_run_at: next,
                    issue_id: Some(id.into()),
                })?;
            }
            Ok(())
        })
        .unwrap();
        let app = routes::router(state.clone());
        let path = format!("/api/bots/a/issues/{id}");
        let status = async |request: axum::http::request::Builder| {
            app.clone()
                .oneshot(request.body(Body::empty()).unwrap())
                .await
                .unwrap()
                .status()
        };
        assert_eq!(status(Request::get(&path)).await, StatusCode::OK);
        assert_eq!(
            status(Request::get(format!("/api/bots/b/issues/{id}"))).await,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            status(Request::get("/api/bots/a/closed-issues?cursor=wrong")).await,
            StatusCode::BAD_REQUEST
        );
        let close = || write(s, "a", "close_issues", json!({"issueIds":[id]})).unwrap();
        close();
        assert_eq!(
            status(Request::get("/api/bots/a/closed-issues")).await,
            StatusCode::OK
        );
        write(
            s,
            "a",
            "update_issues",
            json!({"issues":[{"issueId":other,"row":0,"column":0}]}),
        )
        .unwrap();
        assert!(write(s, "a", "reopen_issues", json!({"issues":[{"issueId":id}]})).is_err());
        write(
            s,
            "a",
            "reopen_issues",
            json!({"issues":[{"issueId":id,"row":-1,"column":2}]}),
        )
        .unwrap();
        assert_eq!(status(Request::delete(&path)).await, StatusCode::CONFLICT);
        close();
        assert_eq!(status(Request::delete(&path)).await, StatusCode::OK);
        assert_eq!(status(Request::delete(&path)).await, StatusCode::NOT_FOUND);
        s.read(|t| {
            assert!(t.issue_edges(&[id.into()])?.is_empty());
            assert_eq!(t.issue_ids("a")?, vec![other.as_str().unwrap().to_string()]);
            for name in ["active", "ended"] {
                let row = t.schedule(name)?.unwrap();
                assert!(row.issue_id.is_none());
                assert_eq!(row.prompt, "report");
                assert_eq!(row.next_run_at.is_some(), name == "active");
            }
            Ok(())
        })
        .unwrap();
    }
}
