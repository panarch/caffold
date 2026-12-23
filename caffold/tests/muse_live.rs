//! A real Muse daemon and HTTP Task API. All sessions use disposable data.
//! Only the last case needs an account or makes a paid provider request.

mod support;

use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use support::{Backend, TurnState};
use tokio::{
    sync::Notify,
    time::{sleep, timeout},
};

struct Daemon(Child);

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

async fn listen(data: &Path, local: bool) -> Daemon {
    let mut cmd = Command::new("muse");
    cmd.args(["serve", "--listen", "--allow-workspace-trust"])
        .env("XDG_DATA_HOME", data)
        .env("MUSE_NO_AUTO_UPDATE", "1")
        .env("MUSE_LOGIN", "0")
        .current_dir(data)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if local {
        cmd.args(["--model", "fixture-model"])
            .env("XDG_CONFIG_HOME", data)
            .env("HOME", data)
            .env("META_API_KEY", "local-test-only");
    }

    start_daemon(data, cmd).await
}

async fn start_daemon(data: &Path, mut cmd: Command) -> Daemon {
    let mut host = Daemon(cmd.spawn().unwrap());
    let deadline = Instant::now() + Duration::from_secs(35);
    while tokio::net::UnixStream::connect(data.join("muse/session-server/session-server.sock"))
        .await
        .is_err()
    {
        assert!(
            host.0.try_wait().unwrap().is_none(),
            "Muse socket host exited"
        );

        assert!(Instant::now() < deadline, "Muse did not listen");
        sleep(Duration::from_millis(50)).await;
    }
    host
}

#[derive(Default)]
struct HeldResponse {
    calls: AtomicUsize,
    effort: OnceLock<Value>,
    background_started: AtomicBool,
    submitted: Notify,
    release: Notify,
}

// Exercise Muse's own MCP client and approval engine. Other model requests,
// including its background summaries, only receive a text completion.
async fn local_provider(root: &Path) -> Arc<HeldResponse> {
    let held = Arc::new(HeldResponse::default());
    let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();

    let url = format!("http://{}", tcp.local_addr().unwrap());
    let server = Router::new()
        .route(
            "/muse-code/models",
            get(|| async {
                Json(json!({
                    "object": "list",
                    "data": [{
                        "id": "fixture-model",
                        "object": "model",
                        "metadata": {"muse-code": {
                            "is_hidden": false, "release_date": "2026-01-01",
                            "limit": {"context": 65536, "output": 2048},
                        }},
                    }],
                }))
            }),
        )
        .route("/responses", post(fixture_response))
        .with_state(held.clone());
    tokio::spawn(async move { axum::serve(tcp, server).await.unwrap() });

    fs::create_dir_all(root.join("muse")).unwrap();

    let settings = json!({
        "schema_version": 1,
        "provider": "meta",
        "model": "fixture-model",
        "endpoint_transport": {"base_url": url, "auth": "bearer"},
    });
    fs::write(root.join("muse/settings.json"), settings.to_string()).unwrap();
    held
}

async fn fixture_response(
    State(held): State<Arc<HeldResponse>>,
    Json(body): Json<Value>,
) -> impl axum::response::IntoResponse {
    let input = body["input"].to_string();
    let has_server = body["tools"]
        .as_array()
        .is_some_and(|tools| tools.iter().any(|t| t["name"] == "mcp__task_tools"));

    if has_server && input.contains("Wait for backend replacement") {
        held.calls.fetch_add(1, Ordering::SeqCst);
        held.effort
            .get_or_init(|| body["reasoning"]["effort"].clone());
        held.submitted.notify_one();
        held.release.notified().await;
    }

    let call = if !has_server || input.contains("function_call_output") {
        None
    } else if input.contains("Isolate my test Task") {
        Some((
            "isolate_current_task",
            json!({
                "branchName": "test-muse-isolation",
                "continueWith": "Confirm the new workspace once",
            }),
        ))
    } else if input.contains("Prepare the test browser") {
        Some(("get_browser_setup", json!({})))
    } else if input.contains("Name the release bot") {
        Some(("rename_current_bot", json!({"name": "📡 Releases"})))
    } else if input.contains("Name A") {
        Some(("rename_current_task", json!({"name": "Apple"})))
    } else if input.contains("Name B") {
        Some(("rename_current_task", json!({"name": "Banana"})))
    } else {
        None
    };

    let id = uuid::Uuid::new_v4().to_string();
    let start = json!({
        "type": "response.created",
        "sequence_number": 1,
        "response": {
            "id": id,
            "model": "fixture-model",
            "object": "response",
            "status": "in_progress",
            "output": []
        },
    });

    let step = if has_server
        && (input.contains("Run the background command")
            || input.contains("Continue the checklist"))
        && !held.background_started.swap(true, Ordering::SeqCst)
    {
        let arguments = if input.contains("Continue the checklist") {
            json!({"command":"pwd > continued.txt", "description":"Record the bot's working directory"})
        } else {
            json!({
                "command": "sleep 6 && printf 'fixture finished'",
                "description": "Wait six seconds and print the test marker",
                "yield_time_ms": 100
            })
        };

        json!({
            "type": "response.function_call_arguments.done", "sequence_number": 2, "output_index": 0,
            "item_id": format!("fc_{id}"), "call_id": format!("call_{id}"),
            "name": "bash", "arguments": arguments.to_string(),
        })
    } else if let Some((tool, args)) = call {
        json!({
            "type": "response.function_call_arguments.done", "sequence_number": 2, "output_index": 0,
            "item_id": format!("fc_{id}"), "call_id": format!("call_{id}"),
            "name": format!("mcp__task_tools__{tool}"), "arguments": args.to_string(),
        })
    } else {
        json!({
            "type": "response.output_text.delta", "sequence_number": 2, "output_index": 0,
            "content_index": 0, "item_id": format!("msg_{id}"), "delta": "Fixture complete",
        })
    };

    let end = json!({
        "type": "response.completed", "sequence_number": 3,
        "response": {"id": id, "model": "fixture-model", "object": "response",
            "status": "completed", "output": [], "usage": {"input_tokens": 1, "output_tokens": 1}},
    });
    (
        [("content-type", "text/event-stream")],
        format!("data: {start}\n\ndata: {step}\n\ndata: {end}\n\n"),
    )
}

#[tokio::test]
#[ignore = "requires the installed Muse CLI, loopback model only"]
async fn one_pending_approval_survives_replacement_and_only_authorizes_its_task() {
    let temp = tempfile::tempdir_in("/tmp").unwrap();
    let data = temp.path().to_str().unwrap();
    local_provider(temp.path()).await;

    let host = listen(temp.path(), true).await;
    let mut app = Backend::start_with_environment(&[
        ("XDG_DATA_HOME", data),
        ("XDG_CONFIG_HOME", data),
        ("HOME", data),
        ("META_API_KEY", "local-test-only"),
        ("MUSE_NO_AUTO_UPDATE", "1"),
    ])
    .await;

    let status = app.get("/api/muse/status").await.unwrap();
    assert_eq!(status["workspaceTrust"], true);
    assert_eq!(status["models"][0]["model"], "fixture-model");

    let first = app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse",
                "cwd": "notes",
                "titleSource": "First",
                "permissionMode": ":ask-me",
                "model": "fixture-model"
            }),
        )
        .await
        .unwrap();

    let a = first["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("create A: {first}"));
    let second = app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse",
                "cwd": "notes",
                "titleSource": "Second",
                "permissionMode": ":ask-me"
            }),
        )
        .await
        .unwrap();

    let b = second["detail"]["taskId"].as_str().unwrap();

    let receipt = app
        .post(
            &format!("/api/tasks/{a}/prompts"),
            json!({"prompt": "Name A", "images": []}),
        )
        .await
        .unwrap();

    let turn = receipt["turnId"]
        .as_str()
        .unwrap_or_else(|| panic!("prompt A: {receipt}"));
    let task = app.task(a);
    let before = task.wait_for_a_question(Duration::from_secs(25)).await;

    assert_eq!(
        task.detail().await["pendingApprovals"][0]["payload"]["turnId"],
        turn
    );

    app.shutdown_backend().await;
    app.spawn().await;

    assert_eq!(
        task.wait_for_a_question(Duration::from_secs(25)).await,
        before
    );

    app.replace().await;

    let restored = task.wait_for_a_question(Duration::from_secs(25)).await;
    assert_eq!(restored, before);
    let pending = task.detail().await;
    assert_eq!(pending["pendingApprovals"].as_array().unwrap().len(), 1);
    assert_eq!(pending["pendingApprovals"][0]["payload"]["turnId"], turn);
    assert_ne!(pending["task"]["title"], "Apple");

    task.answer(&restored, "allow").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(25))
        .await;

    let done = task.detail().await;
    assert_eq!(done["task"]["title"], "Apple");
    let tools = done["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["type"] == "tool_call")
        .count();

    assert_eq!(tools, 1);

    let other = app.task(b);
    other.wait_until_known(Duration::from_secs(10)).await;
    assert!(
        other.detail().await["events"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    app.post(
        &format!("/api/tasks/{b}/prompts"),
        json!({"prompt": "Name B", "images": []}),
    )
    .await
    .unwrap();

    let approval = other.wait_for_a_question(Duration::from_secs(25)).await;
    other.answer(&approval, "allow").await;
    other
        .wait_for(TurnState::Idle, Duration::from_secs(25))
        .await;

    assert_eq!(other.detail().await["task"]["title"], "Banana");
    assert_eq!(task.detail().await["task"]["title"], "Apple");

    let fork = app
        .post(
            "/api/task-forks",
            json!({
                "provider": "muse",
                "sourceId": a,
                "sectionId": first["activeTopPlacement"]["section"]["id"]
            }),
        )
        .await
        .unwrap();

    let child = fork["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("fork: {fork}"));
    assert_ne!(child, a);

    let archived = app
        .post(&format!("/api/tasks/{a}/archive"), json!({}))
        .await
        .unwrap();

    assert!(archived.get("error").is_none(), "{archived}");
    let binding_path = app
        .data_dir()
        .join("muse-bindings")
        .join(format!("{a}.json"));

    let binding: Value = serde_json::from_slice(&fs::read(&binding_path).unwrap()).unwrap();
    let log = Path::new(binding["log"].as_str().unwrap());
    let writer = fs::File::open(log.parent().unwrap().join(".session.lock")).unwrap();
    writer.lock().unwrap();
    let refused = app.delete(&format!("/api/tasks/{a}")).await.unwrap();

    assert!(refused.get("error").is_some(), "{refused}");
    assert!(log.is_file());
    assert!(binding_path.is_file());

    drop(writer);
    app.replace().await;

    let deleted = app.delete(&format!("/api/tasks/{a}")).await.unwrap();
    assert_eq!(deleted["taskId"], a, "{deleted}");
    assert!(!log.exists());
    assert!(!binding_path.exists());

    let empty = app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse", "cwd": "notes", "titleSource": "Empty", "permissionMode": ":ask-me"
            }),
        )
        .await
        .unwrap();

    let idle = empty["detail"]["taskId"].as_str().unwrap();
    app.stop_backend().await;
    drop(host);
    let _restarted = listen(temp.path(), true).await;
    app.spawn().await;

    let restored_child = app.task(child);
    restored_child
        .wait_until_known(Duration::from_secs(15))
        .await;
    assert!(
        restored_child.detail().await["events"]
            .to_string()
            .contains("Name A")
    );
    other.wait_until_known(Duration::from_secs(15)).await;

    assert_eq!(other.detail().await["task"]["title"], "Banana");

    let first_prompt = app
        .post(
            &format!("/api/tasks/{idle}/prompts"),
            json!({"prompt": "First input after restart", "images": []}),
        )
        .await
        .unwrap();

    assert!(first_prompt["turnId"].is_string(), "{first_prompt}");
    let after = app.task(idle);
    after
        .wait_for(TurnState::Idle, Duration::from_secs(25))
        .await;

    assert!(
        after.detail().await["events"]
            .to_string()
            .contains("Fixture complete")
    );

    assert!(!log.exists());
}

#[tokio::test]
#[ignore = "requires the installed Muse CLI, offline echo provider only"]
async fn an_external_cli_conversation_stays_independent_of_its_fork() {
    let temp = tempfile::tempdir_in("/tmp").unwrap();
    let data = temp.path().to_str().unwrap();
    let environment = [
        ("XDG_DATA_HOME", data),
        ("XDG_CONFIG_HOME", data),
        ("HOME", data),
        ("MUSE_NO_AUTO_UPDATE", "1"),
        ("MUSE_LOGIN", "0"),
    ];

    let cli = || {
        let mut cmd = Command::new("muse");
        cmd.envs(environment)
            .current_dir(temp.path())
            .stdin(Stdio::null());
        cmd
    };

    let result = cli()
        .args([
            "exec",
            "--provider",
            "echo",
            "--json",
            "--workspace",
            data,
            "External CLI history",
        ])
        .output()
        .unwrap();

    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let event: Value =
        serde_json::from_slice(result.stdout.split(|&c| c == b'\n').next().unwrap()).unwrap();
    let source = event["stream"]["id"].as_str().unwrap();

    let mut daemon = cli();
    daemon
        .args([
            "serve",
            "--listen",
            "--provider",
            "echo",
            "--allow-workspace-trust",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    let host = start_daemon(temp.path(), daemon).await;
    let mut app = Backend::start_with_environment(&environment).await;
    let lookup = json!({"provider": "muse", "sourceId": source});

    let preview = app
        .post("/api/task-forks/preview", lookup.clone())
        .await
        .unwrap();

    assert_eq!(preview["sourceId"], source, "{preview}");
    assert_eq!(preview["status"]["type"], "notLoaded");
    assert_eq!(preview["recentHistory"][0]["text"], "External CLI history");
    assert_eq!(
        Path::new(preview["cwd"].as_str().unwrap()),
        temp.path().canonicalize().unwrap()
    );
    let bindings = app.data_dir().join("muse-bindings");

    assert!(!bindings.join(format!("{source}.json")).exists());

    let anchor = app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse", "cwd": "notes", "titleSource": "Target", "permissionMode": ":ask-me"
            }),
        )
        .await
        .unwrap();

    let section = anchor["activeTopPlacement"]["section"]["id"]
        .as_str()
        .unwrap_or_else(|| panic!("{anchor}"));
    let request = json!({"provider": "muse", "sourceId": source, "sectionId": section});

    // CLI sessions without a stored trust choice take the daemon default.
    let refused = app.post("/api/task-forks", request.clone()).await.unwrap();
    assert!(
        refused["error"]["message"]
            .as_str()
            .is_some_and(|m| m.contains("trust")),
        "{refused}"
    );

    assert_eq!(fs::read_dir(&bindings).unwrap().count(), 1);

    app.stop_backend().await;
    drop(host);

    let mut trusted = cli();
    trusted
        .args([
            "serve",
            "--listen",
            "--provider",
            "echo",
            "--trust-workspace",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    let _host = start_daemon(temp.path(), trusted).await;
    app.spawn().await;

    let fork = app.post("/api/task-forks", request).await.unwrap();
    let child = fork["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{fork}"));

    assert_ne!(child, source);
    assert_eq!(fork["activeTopPlacement"]["section"]["id"], section);
    assert!(
        fork["detail"]["events"]
            .to_string()
            .contains("External CLI history")
    );
    let binding: Value =
        serde_json::from_slice(&fs::read(bindings.join(format!("{child}.json"))).unwrap()).unwrap();

    assert_ne!(binding["nativeId"], source);
    assert!(Path::new(binding["cwd"].as_str().unwrap()).ends_with("notes"));

    let prompt = app
        .post(
            &format!("/api/tasks/{child}/prompts"),
            json!({"prompt": "Only the child sees this", "images": []}),
        )
        .await
        .unwrap();

    assert!(prompt["turnId"].is_string(), "{prompt}");
    let task = app.task(child);
    task.wait_for(TurnState::Idle, Duration::from_secs(20))
        .await;
    assert!(
        task.detail().await["events"]
            .to_string()
            .contains("Only the child sees this")
    );

    let archived = app
        .post(&format!("/api/tasks/{child}/archive"), json!({}))
        .await
        .unwrap();
    assert!(archived.get("error").is_none(), "{archived}");
    let deleted = app.delete(&format!("/api/tasks/{child}")).await.unwrap();

    assert_eq!(deleted["taskId"], child, "{deleted}");
    assert!(!bindings.join(format!("{child}.json")).exists());

    let original = app.post("/api/task-forks/preview", lookup).await.unwrap();
    assert_eq!(original["status"]["type"], "notLoaded", "{original}");
    assert_eq!(original["recentHistory"], preview["recentHistory"]);
    assert!(!bindings.join(format!("{source}.json")).exists());
}

#[tokio::test]
#[ignore = "requires the installed Muse CLI, loopback model only"]
async fn isolation_continues_once_in_the_managed_checkout() {
    let temp = tempfile::tempdir_in("/tmp").unwrap();
    let data = temp.path().to_str().unwrap();
    local_provider(temp.path()).await;

    let _host = listen(temp.path(), true).await;
    let mut app = Backend::start_with_environment(&[
        ("XDG_DATA_HOME", data),
        ("XDG_CONFIG_HOME", data),
        ("HOME", data),
        ("META_API_KEY", "local-test-only"),
        ("MUSE_NO_AUTO_UPDATE", "1"),
    ])
    .await;
    app.make_notes_a_repository();

    let created = app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse", "cwd": "notes", "titleSource": "Isolation", "permissionMode": ":ask-me"
            }),
        )
        .await
        .unwrap();

    let id = created["detail"]["taskId"].as_str().unwrap();
    let task = app.task(id);

    let receipt = app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Isolate my test Task", "images": []}),
        )
        .await
        .unwrap();

    assert!(receipt["turnId"].is_string(), "{receipt}");
    let question = task.wait_for_a_question(Duration::from_secs(25)).await;
    task.answer(&question, "allow").await;

    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let detail = task.detail().await;

        // The isolation tool arguments already contain the continuation text.
        // Wait for its separate user message and the end of that exact turn.
        let events = detail["events"].as_array().unwrap();
        let follow_up = events.iter().find(|event| {
            event["type"] == "user_message"
                && event["payload"]["text"] == "Confirm the new workspace once"
        });
        if let Some(message) = follow_up
            && message["payload"]["turnId"].is_string()
            && events.iter().any(|e| {
                e["type"] == "turn_completed"
                    && e["payload"]["turnId"] == message["payload"]["turnId"]
            })
            && detail["task"]["threadStatus"]["type"] == "idle"
            && detail["task"]["worktree"].is_object()
        {
            assert_ne!(message["payload"]["turnId"], receipt["turnId"]);
            break;
        }

        assert!(
            detail["worktreeContinuation"]["status"] != "failed" && Instant::now() < deadline,
            "continuation: {}, worktree: {}, events: {}",
            detail["worktreeContinuation"],
            detail["task"]["worktree"],
            task.what_happened().await
        );
        sleep(Duration::from_millis(200)).await;
    }

    app.replace().await;
    task.wait_for(TurnState::Idle, Duration::from_secs(15))
        .await;
    let detail = task.detail().await;
    let prompts = detail["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| {
            e["type"] == "user_message" && e["payload"]["text"] == "Confirm the new workspace once"
        })
        .count();

    assert_eq!(prompts, 1, "{}", task.what_happened().await);
    let cwd = Path::new(detail["task"]["cwd"].as_str().unwrap())
        .canonicalize()
        .unwrap();
    assert!(cwd.starts_with(app.data_dir().canonicalize().unwrap().join("worktrees")));

    let started = app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Run the background command"}),
        )
        .await
        .unwrap();

    assert!(started["turnId"].is_string(), "{started}");
    timeout(Duration::from_secs(15), async {
        loop {
            let current = task.detail().await;
            if current["task"]["backgroundWork"] == true
                && current["task"]["threadStatus"]["type"] == "idle"
            {
                break;
            }

            sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("a tool still running after the turn ended");

    let refused = app
        .post(
            &format!("/api/tasks/{id}/handoff"),
            json!({"provider": "muse", "permissionMode": ":ask-me"}),
        )
        .await
        .unwrap();

    assert!(
        refused["error"]["message"]
            .as_str()
            .is_some_and(|s| s.contains("Finish the source Task")),
        "{refused}"
    );

    timeout(Duration::from_secs(20), async {
        loop {
            let current = task.detail().await;

            if current["task"]["backgroundWork"] == false
                && current["task"]["threadStatus"]["type"] == "idle"
            {
                break;
            }

            sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("the tool finished");

    let dirty = cwd.join("handoff.txt");
    fs::write(&dirty, "Changes made in the isolated test checkout").unwrap();
    let handoff = app
        .post(
            &format!("/api/tasks/{id}/handoff"),
            json!({
                "provider": "muse", "permissionMode": ":ask-me"
            }),
        )
        .await
        .unwrap();

    let next = handoff["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{handoff}"));
    assert_eq!(handoff["detail"]["task"]["cwd"], detail["task"]["cwd"]);
    assert!(dirty.exists());

    let blocked = app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Old owner"}),
        )
        .await
        .unwrap();

    assert!(
        blocked["error"]["message"]
            .as_str()
            .is_some_and(|msg| msg.contains(next)),
        "{blocked}"
    );

    // The former owner has read-only history, one turn at a time. Muse
    // may also have recorded a separate turn for the background result.
    let mut page = task.detail().await;
    let mut prompts = Vec::new();
    let mut cursors = HashSet::new();
    loop {
        let events = page["events"]
            .as_array()
            .unwrap_or_else(|| panic!("{page}"));

        for event in events.iter().filter(|e| e["type"] == "user_message") {
            prompts.push(event["payload"].clone());
        }

        let Some(cursor) = page["eventsPage"]["nextCursor"].as_str() else {
            break;
        };

        assert!(cursors.insert(cursor.to_owned()), "repeated history page");
        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("cursor", cursor)
            .finish();
        page = app.get(&format!("/api/tasks/{id}?{query}")).await.unwrap();
    }

    assert!(prompts.iter().any(|p| p["turnId"] == started["turnId"]));
    assert_eq!(
        prompts
            .iter()
            .filter(|p| p["text"] == "Confirm the new workspace once")
            .count(),
        1
    );

    let accepted = app
        .post(
            &format!("/api/tasks/{next}/prompts"),
            json!({"prompt": "New owner"}),
        )
        .await
        .unwrap();

    assert!(accepted["turnId"].is_string(), "{accepted}");
    app.task(next)
        .wait_for(TurnState::Idle, Duration::from_secs(25))
        .await;

    let protected = app
        .post(&format!("/api/tasks/{next}/archive"), json!({}))
        .await
        .unwrap();

    assert_eq!(
        protected["error"]["code"], "managed_worktree_dirty",
        "{protected}"
    );
    assert!(dirty.exists());

    let archived = app
        .post(
            &format!("/api/tasks/{next}/archive/force"),
            json!({
                "expectedWorktreeId": protected["error"]["worktreeId"]
            }),
        )
        .await
        .unwrap();

    assert_eq!(archived["taskId"], next, "{archived}");
    assert!(!cwd.exists());
}

#[tokio::test]
#[ignore = "requires the installed Muse CLI, loopback model only"]
async fn a_running_model_call_survives_both_kinds_of_backend_replacement() {
    let temp = tempfile::tempdir_in("/tmp").unwrap();
    let data = temp.path().to_str().unwrap();
    let held = local_provider(temp.path()).await;

    let _host = listen(temp.path(), true).await;
    let mut app = Backend::start_with_environment(&[
        ("XDG_DATA_HOME", data),
        ("XDG_CONFIG_HOME", data),
        ("HOME", data),
        ("META_API_KEY", "local-test-only"),
        ("MUSE_NO_AUTO_UPDATE", "1"),
    ])
    .await;

    let created = app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse", "cwd": "notes", "titleSource": "Replacing", "permissionMode": ":ask-me"
            }),
        )
        .await
        .unwrap();

    let id = created["detail"]["taskId"].as_str().unwrap();
    let task = app.task(id);

    let receipt = app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({
                "prompt": "Wait for backend replacement", "images": [],
                "model": "fixture-model", "effort": "xhigh"
            }),
        )
        .await
        .unwrap();

    let turn_id = receipt["turnId"].as_str().unwrap();
    timeout(Duration::from_secs(25), held.submitted.notified())
        .await
        .expect("request reached the model");
    assert_eq!(held.effort.get(), Some(&json!("xhigh")));

    app.shutdown_backend().await;
    app.spawn().await;

    let first = task
        .wait_for(TurnState::Running, Duration::from_secs(15))
        .await;
    assert_eq!(first.turn_id.as_deref(), Some(turn_id));

    app.replace().await;
    let second = task
        .wait_for(TurnState::Running, Duration::from_secs(15))
        .await;
    assert_eq!(second.turn_id.as_deref(), Some(turn_id));

    held.release.notify_one();
    task.wait_for(TurnState::Idle, Duration::from_secs(25))
        .await;

    assert_eq!(held.calls.load(Ordering::SeqCst), 1);
    let detail = task.detail().await;
    assert_eq!(detail["reasoningEffort"], "xhigh");
    let events = detail["events"].as_array().unwrap();
    assert_eq!(
        events
            .iter()
            .filter(|e| e["type"] == "user_message")
            .count(),
        1
    );

    assert!(!events.iter().any(|e| e["type"] == "tool_call"));
    assert!(detail["events"].to_string().contains("Fixture complete"));
}

#[tokio::test]
#[ignore = "requires the installed Muse CLI, loopback model only"]
async fn moved_bot_resumes_after_its_old_workspace_and_backend_are_gone() {
    check_workspace_move(true).await;
}

#[tokio::test]
#[ignore = "requires the installed Muse CLI, loopback model only"]
async fn moved_bot_resumes_when_its_old_workspace_remains() {
    check_workspace_move(false).await;
}

async fn check_workspace_move(remove_source: bool) {
    let temp = tempfile::tempdir_in("/tmp").unwrap();
    let data = temp.path().to_str().unwrap();
    local_provider(temp.path()).await;
    let _host = listen(temp.path(), true).await;
    let mut app = Backend::start_with_environment(&[
        ("XDG_DATA_HOME", data),
        ("XDG_CONFIG_HOME", data),
        ("HOME", data),
        ("META_API_KEY", "local-test-only"),
        ("MUSE_NO_AUTO_UPDATE", "1"),
    ])
    .await;

    let create = |name: &str| {
        app.post(
            "/api/bots",
            json!({
                "provider": "muse",
                "workspaceName": name,
                "titleSource": "Bot",
                "permissionMode": ":ask-me"
            }),
        )
    };

    let source = create("Source").await.unwrap();
    let target = create("Destination").await.unwrap();
    let task = source["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{source}"));
    let bot = source["detail"]["task"]["botId"].as_str().unwrap();
    let old = Path::new(source["detail"]["task"]["cwd"].as_str().unwrap());
    let new = Path::new(target["detail"]["task"]["cwd"].as_str().unwrap());
    assert_ne!(old, new);

    let binding = app
        .data_dir()
        .join("muse-bindings")
        .join(format!("{task}.json"));
    let native = || {
        serde_json::from_slice::<Value>(&fs::read(&binding).unwrap()).unwrap()["nativeId"].clone()
    };
    let before = native();
    assert!(before.is_string(), "{before}");

    let chat = app.task(task);
    let prompt = |text: &str| json!({"prompt":text,"images":[]});
    let url = format!("/api/tasks/{task}/prompts");
    let first = app
        .post(&url, prompt("Remember the release checklist"))
        .await
        .unwrap();
    assert!(first["turnId"].is_string(), "first input: {first}");
    chat.wait_for(TurnState::Idle, Duration::from_secs(25))
        .await;
    assert!(
        chat.detail().await["events"]
            .to_string()
            .contains("Fixture complete")
    );

    let path = format!("/api/bots/{bot}/workspace");
    let preview = app.get(&path).await.unwrap();
    let moved = app
        .post(
            &path,
            json!({"workspaceId":target["workspaceId"],"preview":preview}),
        )
        .await
        .unwrap();
    assert!(moved.is_null(), "{moved}");

    if remove_source {
        let deleted = app
            .delete(&format!(
                "/api/workspaces/{}",
                source["workspaceId"].as_str().unwrap()
            ))
            .await
            .unwrap();
        assert!(deleted.is_null(), "{deleted}");
    }
    assert_eq!(old.exists(), !remove_source);

    app.shutdown_backend().await;
    app.spawn().await;
    let resumed = app.task(task);

    let next = app
        .post(&url, prompt("Continue the checklist"))
        .await
        .unwrap();
    assert!(
        next["turnId"].is_string(),
        "second input: {next}, new binding: {}",
        serde_json::from_slice::<Value>(&fs::read(&binding).unwrap()).unwrap()["cwd"]
            == new.to_str().unwrap()
    );

    let question = resumed.wait_for_a_question(Duration::from_secs(12)).await;
    resumed.answer(&question, "allow").await;
    resumed
        .wait_for(TurnState::Idle, Duration::from_secs(25))
        .await;

    let detail = resumed.detail().await;
    assert_eq!(native(), before);
    assert_eq!(detail["task"]["cwd"], new.to_str().unwrap());
    assert_eq!(
        fs::read_to_string(new.join("continued.txt"))
            .unwrap()
            .trim(),
        new.to_str().unwrap()
    );
    assert!(!old.join("continued.txt").exists());
    assert_eq!(old.exists(), !remove_source);

    let prompts = detail["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["type"] == "user_message")
        .map(|e| e["payload"]["text"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(
        prompts,
        ["Remember the release checklist", "Continue the checklist"]
    );
    assert!(
        detail["events"]
            .to_string()
            .matches("Fixture complete")
            .count()
            >= 2
    );
}

#[tokio::test]
#[ignore = "requires the installed Muse CLI, loopback model only"]
async fn a_bot_keeps_its_own_tools_alongside_a_task_after_restart() {
    let temp = tempfile::tempdir_in("/tmp").unwrap();
    let data = temp.path().to_str().unwrap();
    local_provider(temp.path()).await;

    let _host = listen(temp.path(), true).await;
    let mut app = Backend::start_with_environment(&[
        ("XDG_DATA_HOME", data),
        ("XDG_CONFIG_HOME", data),
        ("HOME", data),
        ("META_API_KEY", "local-test-only"),
        ("MUSE_NO_AUTO_UPDATE", "1"),
    ])
    .await;

    let created = app
        .post(
            "/api/tasks",
            json!({"provider": "muse", "cwd":"notes", "titleSource":"Task", "permissionMode":":ask-me"}),
        )
        .await.unwrap();
    let task_id = created["detail"]["taskId"].as_str().unwrap();
    let created = app
        .post(
            "/api/bots",
            json!({"provider":"muse", "workspaceName":"Release", "titleSource":"Bot", "permissionMode":":ask-me"}),
        )
        .await
        .unwrap();
    let thread = created["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("create bot: {created}"));
    let bot_id = created["detail"]["task"]["botId"].as_str().unwrap();
    assert_ne!(thread, bot_id);

    let bindings = app.data_dir().join("muse-bindings");
    let task_binding: Value =
        serde_json::from_slice(&fs::read(bindings.join(format!("{task_id}.json"))).unwrap())
            .unwrap();
    let bot_binding: Value =
        serde_json::from_slice(&fs::read(bindings.join(format!("{thread}.json"))).unwrap())
            .unwrap();
    assert_ne!(bot_binding["toolsDigest"], task_binding["toolsDigest"]);

    let task = app.task(task_id);
    task.say("Name A").await;
    let question = task.wait_for_a_question(Duration::from_secs(25)).await;
    task.answer(&question, "allow").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(25))
        .await;
    assert_eq!(task.detail().await["task"]["title"], "Apple");

    app.shutdown_backend().await;
    app.spawn().await;
    let bot = app.task(thread);
    bot.say("Name the release bot").await;
    let question = bot.wait_for_a_question(Duration::from_secs(25)).await;
    bot.answer(&question, "allow").await;
    bot.wait_for(TurnState::Idle, Duration::from_secs(25)).await;
    let detail = bot.detail().await;
    assert_eq!(detail["task"]["title"], "📡 Releases");
    assert_eq!(detail["task"]["botId"], bot_id);

    // This is the first read of the Task since the backend restarted.
    task.wait_for(TurnState::Idle, Duration::from_secs(25))
        .await;
    assert_eq!(task.detail().await["task"]["title"], "Apple");
}

#[tokio::test]
#[ignore = "requires the installed Muse CLI, loopback model only"]
async fn a_catalog_update_preserves_the_native_session_and_its_http_tool_binding() {
    let temp = tempfile::tempdir_in("/tmp").unwrap();
    let data = temp.path().to_str().unwrap();
    local_provider(temp.path()).await;

    let _host = listen(temp.path(), true).await;
    let mut app = Backend::start_with_environment(&[
        ("XDG_DATA_HOME", data),
        ("XDG_CONFIG_HOME", data),
        ("HOME", data),
        ("META_API_KEY", "local-test-only"),
        ("MUSE_NO_AUTO_UPDATE", "1"),
    ])
    .await;

    let created = app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse",
                "cwd": "notes",
                "titleSource": "Catalog",
                "permissionMode": ":ask-me"
            }),
        )
        .await
        .unwrap();
    let id = created["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("creating the catalog test Task failed: {created}"));

    let task = app.task(id);
    task.say("Before the catalog update").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(25))
        .await;

    assert!(
        task.detail().await["events"]
            .to_string()
            .contains("Fixture complete")
    );

    // Simulate a Caffold upgrade while Muse still has this session loaded.
    app.stop_backend().await;
    let path = app
        .data_dir()
        .join("muse-bindings")
        .join(format!("{id}.json"));

    let mut binding: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let current_digest = binding["toolsDigest"].take();
    binding["toolsDigest"] = json!("previous-release");
    fs::write(&path, binding.to_string()).unwrap();
    app.spawn().await;

    assert_eq!(task.detail().await["browserPrepared"], false);

    task.say("Prepare the test browser").await;
    let pending = task.wait_for_a_question(Duration::from_secs(25)).await;
    task.answer(&pending, "allow").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(25))
        .await;

    let updated: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(updated["toolsDigest"], current_digest);
    assert_eq!(updated["nativeId"], binding["nativeId"]);
    assert_eq!(updated["log"], binding["log"]);
    assert!(updated["mcpBinding"] == binding["mcpBinding"]);
    let detail = task.detail().await;

    assert_eq!(detail["browserPrepared"], true);
    let events = detail["events"].as_array().unwrap();
    assert_eq!(
        events
            .iter()
            .filter(|e| e["type"] == "user_message")
            .count(),
        2
    );

    assert_eq!(
        events.iter().filter(|e| e["type"] == "tool_call").count(),
        1
    );
}

#[tokio::test]
#[ignore = "requires a signed-in Muse Code account and consumes one Ember prompt"]
async fn a_single_live_ember_prompt_rejoins_its_original_turn() {
    let data = tempfile::tempdir_in("/tmp").unwrap();
    let _host = listen(data.path(), false).await;

    let mut app = Backend::start_with_environment(&[
        ("XDG_DATA_HOME", data.path().to_str().unwrap()),
        ("MUSE_NO_AUTO_UPDATE", "1"),
    ])
    .await;

    let status = app.get("/api/muse/status").await.unwrap();
    assert_eq!(status["installation"]["state"], "ready");
    assert_eq!(status["workspaceTrust"], true);
    assert_ne!(status["account"]["state"], "loggedOut");

    let picker = app.get("/api/agent/models?provider=muse").await.unwrap();

    let choices = picker["models"].as_array().unwrap();
    assert!(choices.iter().all(|m| m["provider"] == "muse"));
    assert!(
        choices
            .iter()
            .map(|m| (&m["model"], &m["displayName"], &m["isDefault"]))
            .eq(status["models"].as_array().unwrap().iter().map(|m| (
                &m["model"],
                &m["displayName"],
                &m["isDefault"]
            )))
    );

    let ember = choices
        .iter()
        .find(|m| m["model"] == "muse-ember-1.1")
        .unwrap();
    let tiers = ember["efforts"].as_array().unwrap();

    assert!(tiers.contains(&ember["defaultEffort"]));
    assert!(tiers.contains(&json!("medium")));
    let offered = status["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["model"] == "muse-ember-1.1")
        .unwrap();

    assert_eq!(offered["efforts"], ember["efforts"]);
    assert_eq!(offered["defaultEffort"], ember["defaultEffort"]);

    let created = app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse",
                "cwd": "notes",
                "model": "muse-ember-1.1",
                "effort": "medium",
                "permissionMode": ":ask-me",
                "titleSource": "Ember reconnect check"
            }),
        )
        .await
        .unwrap();

    let id = created["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("creation failed: {}", created["error"]));
    assert_eq!(created["detail"]["model"], "muse-ember-1.1");
    assert_eq!(created["detail"]["reasoningEffort"], "medium");

    let receipt = app.post(&format!("/api/tasks/{id}/prompts"), json!({
        "model": "muse-ember-1.1",
        "effort": "medium",
        "prompt": "Use rename_current_task to name this Task Ember check. Then reply MUSE_CONNECTED. Do not read files or call any other tools.",
        "images": []
    })).await.unwrap();

    let turn = receipt["turnId"]
        .as_str()
        .unwrap_or_else(|| panic!("prompt failed: {}", receipt["error"]));

    app.replace().await;
    let task = app.task(id);
    let approval = task.wait_for_a_question(Duration::from_secs(90)).await;

    let pending = task.detail().await;
    let request = &pending["pendingApprovals"][0]["payload"];
    assert_eq!(request["approvalId"], approval);
    assert_eq!(request["turnId"], turn);
    assert_eq!(request["title"], "mcp__task_tools__rename_current_task");

    task.answer(&approval, "allow").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;

    let result = task.detail().await;
    assert_eq!(result["model"], "muse-ember-1.1");
    assert_eq!(result["reasoningEffort"], "medium");
    assert_eq!(result["task"]["title"], "Ember check");
    let events = result["events"].as_array().unwrap();

    assert_eq!(
        events
            .iter()
            .filter(|e| e["type"] == "user_message")
            .count(),
        1
    );

    assert!(
        events.iter().any(|e| e["type"] == "assistant_message"
            && e["payload"]["turnId"] == turn
            && e.to_string().contains("MUSE_CONNECTED")),
        "{}",
        task.what_happened().await
    );
}
