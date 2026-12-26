//! Real agent-to-agent MCP calls on a disposable Caffold host.
mod support;

use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};
use support::Backend;
use uuid::Uuid;

async fn model(host: &Backend, provider: &str, id: &str) -> String {
    let versions = host.get("/api/agent/installations").await.unwrap();
    let installed = versions["agents"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["provider"] == provider)
        .unwrap();
    let catalog = host
        .get(&format!("/api/agent/models?provider={provider}"))
        .await
        .expect("read model catalog");
    let models = catalog["models"].as_array().expect("model catalog");
    let option = models
        .iter()
        .find(|m| m["model"] == id)
        .unwrap_or_else(|| panic!("Requested {provider} {id}; available: {catalog}"));
    eprintln!(
        "{provider} {}: {} ({})",
        installed["version"], option["displayName"], option["model"]
    );
    option["model"].as_str().unwrap().to_string()
}

async fn create(host: &Backend, provider: &str, model: &str, title: &str) -> String {
    let created = host
        .post(
            "/api/tasks",
            json!({"cwd":"notes","provider":provider,"model":model,"titleSource":title}),
        )
        .await
        .expect("Task creation answered");
    let id = created["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("create {provider}: {created}"))
        .to_owned();
    eprintln!("Created {provider} Task {id}");
    id
}

/// Read the Section and the provider's initial Task projection through the public API.
async fn initial_state(host: &Backend, task: &str) -> (String, Value, Value, usize) {
    let list = host.get("/api/tasks").await.unwrap();
    let section = list["sections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|section| {
            section["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["taskId"] == task)
        })
        .expect("created Task appears in a Section");
    let detail = host.task(task).detail().await;
    (
        section["name"].as_str().unwrap().to_owned(),
        detail["task"]["activeTurn"].clone(),
        detail["task"]["latestTurnStatus"].clone(),
        detail["events"].as_array().unwrap().len(),
    )
}

async fn prompt(host: &Backend, task: &str, model: &str, message: &str) {
    let sent = host
        .post(
            &format!("/api/tasks/{task}/prompts"),
            json!({"prompt":message,"model":model}),
        )
        .await
        .expect("prompt submission answered");
    assert!(sent["turnId"].is_string(), "initial prompt: {sent}");
}

/// The one message `peer` sent to `task` that carries `marker`, a reply to
/// `reply_to` when that is given.
async fn task_message(
    host: &Backend,
    task: &str,
    peer: &str,
    reply_to: Option<&str>,
    marker: &str,
) -> Value {
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        let detail = host
            .get(&format!("/api/tasks/{task}"))
            .await
            .expect("Task detail");
        allow_test_tool(host, task, &detail).await;
        let other = host.task(peer).detail().await;
        allow_test_tool(host, peer, &other).await;

        let events = detail["events"].as_array().unwrap();
        let mut matching = events.iter().filter(|e| {
            let sender = &e["payload"]["sentByAgent"];
            e["type"] == "user_message"
                && sender["type"] == "task-prompt"
                && if let Some(id) = other["task"]["botId"].as_str() {
                    sender["fromBotId"] == id && sender.get("fromTaskId").is_none()
                } else {
                    sender["fromTaskId"] == peer && sender.get("fromBotId").is_none()
                }
                && sender["replyTo"].as_str() == reply_to
                && e["payload"]["text"]
                    .as_str()
                    .is_some_and(|s| s.contains(marker))
        });
        if let Some(event) = matching.next() {
            assert!(matching.next().is_none(), "duplicate Task message");
            return event["payload"].clone();
        }

        if Instant::now() >= deadline {
            let peer_summary = host.task(peer).what_happened().await;
            let summary = host.task(task).what_happened().await;
            panic!(
                "Missing message from {peer} at {task}. Recipient: {summary}. Peer {peer}: {peer_summary}"
            );
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// Exercise the same one-time permission decision offered by the Task UI.
async fn allow_test_tool(host: &Backend, task: &str, detail: &Value) {
    let Some(pending) = detail["pendingApprovals"].as_array() else {
        return;
    };
    for card in pending {
        let request = &card["payload"];
        let tool = &request["tool"];
        let name = match tool["serverName"].as_str() {
            Some("caffold") => tool["appName"].as_str().or_else(|| {
                request["title"]
                    .as_str()?
                    .strip_prefix("Use tool `")?
                    .strip_suffix('`')
            }),
            Some("Antigravity") => {
                let arg = |name| {
                    tool["arguments"]
                        .as_array()?
                        .iter()
                        .find(|arg| arg["name"] == name)?["value"]
                        .as_str()
                };
                if arg("ServerName") != Some("caffold") {
                    continue;
                }
                arg("ToolName")
            }
            None => request["title"]
                .as_str()
                .and_then(|title| title.strip_prefix("Use mcp__caffold__")),
            _ => continue,
        };
        if !matches!(
            name,
            Some(
                "rename_current_task"
                    | "rename_current_bot"
                    | "list_notes"
                    | "read_note"
                    | "read_current_bot_name"
                    | "read_current_bot_agent_settings"
                    | "isolate_current_task"
                    | "read_current_task_name"
                    | "read_current_task_agent_settings"
                    | "list_sections"
                    | "list_tasks"
                    | "get_task"
                    | "read_task_history"
                    | "list_agent_options"
                    | "create_task"
                    | "send_task_prompt"
                    | "read_bot_history"
                    | "send_bot_prompt"
            )
        ) {
            continue;
        }
        // Claude starts with exact grants for these Caffold tools. Answering
        // here would hide a regression in the driver's launch arguments.
        assert!(
            detail["provider"] != "claude",
            "Unexpected Claude approval for {name:?}"
        );
        if request["decisions"]
            .as_array()
            .is_some_and(|choices| choices.iter().any(|c| c == "allow"))
            && let Some(id) = request["approvalId"].as_str()
        {
            host.task(task).answer(id, "allow").await;
        }
    }
}

fn request_id(event: &Value) -> Uuid {
    Uuid::parse_str(event["sentByAgent"]["requestId"].as_str().unwrap()).unwrap()
}

fn reply_instruction(marker: &str) -> String {
    format!(
        "Use the Caffold send_task_prompt tool to report {marker} once to the sending Task. Set replyTo to the requestId in the caffold block at the top of the message. Send the report using taskId, prompt and replyTo. End after the report."
    )
}

#[tokio::test]
#[ignore = "uses an authenticated Codex Sol and the latest Claude Sonnet"]
async fn codex_reads_an_existing_claude_task_and_receives_its_report() {
    let host = Backend::start().await;
    host.make_notes_a_repository();
    let sol = model(&host, "codex", "gpt-6.2-sol").await;
    let sonnet = model(&host, "claude", "sonnet").await;
    let worker = create(&host, "claude", &sonnet, "Compatibility worker").await;
    let caller = create(&host, "codex", &sol, "Compatibility coordinator").await;

    let marker = Uuid::new_v4().to_string();
    let report = reply_instruction(&marker);
    let instruction = format!(
        "Create a managed worktree from main using Caffold isolate_current_task with continueWith. \
         In continueWith include the caller Task ID {caller}, the incoming requestId from the \
         caffold block of your own user message, and this work to do in the new worktree: {report} \
         End the preparation turn after isolation. Send the report from the follow-up."
    );
    let instruction = format!(
        "Using only Caffold tools, call list_sections, list_tasks, get_task and read_task_history to \
         find and inspect the existing Compatibility worker in the notes Section (target {worker}, its \
         history can be empty). Send exactly one new prompt to it with this instruction: {instruction} \
         Finish your turn immediately after dispatch. When the report arrives, finish without sending \
         further work."
    );

    prompt(&host, &caller, &sol, &instruction).await;
    let job = task_message(&host, &worker, &caller, None, &marker).await;
    let original = request_id(&job);
    eprintln!(
        "Request {original} delivered to {worker}, turn {}, item {}",
        job["turnId"], job["itemId"]
    );

    let report = task_message(
        &host,
        &caller,
        &worker,
        Some(&original.to_string()),
        &marker,
    )
    .await;

    let detail = host.task(&worker).detail().await;
    assert_eq!(
        detail["task"]["worktree"]["linked"], true,
        "worker worktree"
    );
    let continuation = detail["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|event| {
            event["type"] == "user_message"
                && event["payload"]["sentByAgent"]["type"] == "worktree-continuation"
                && event["payload"]["text"]
                    .as_str()
                    .is_some_and(|s| s.contains(&marker))
        })
        .expect("the requested follow-up was delivered in the worker worktree");
    assert_ne!(continuation["payload"]["turnId"], job["turnId"]);

    eprintln!(
        "{caller} -> {worker}: {original} {} {} ; reply {} {} {}",
        job["turnId"],
        job["itemId"],
        request_id(&report),
        report["turnId"],
        report["itemId"]
    );
}

#[tokio::test]
#[ignore = "uses authenticated Copilot MAI Code 2 and Antigravity Gemini 4 Hydrogen"]
async fn copilot_creates_an_antigravity_task_and_receives_its_first_turn_report() {
    let host = Backend::start().await;
    let mai = model(&host, "copilot", "mai-code-2").await;

    // A fresh host has no Antigravity catalog until Settings observes the signed-in CLI.
    let refresh = host
        .post("/api/antigravity/refresh", json!({}))
        .await
        .expect("Antigravity Settings refresh answered");
    assert!(
        refresh.get("error").is_none(),
        "Antigravity refresh: {}",
        refresh["error"]
    );
    let hydrogen = model(&host, "antigravity", "gemini-4-hydrogen").await;

    let caller = create(&host, "copilot", &mai, "Coordinator").await;
    let marker = Uuid::new_v4().to_string();
    let instruction = reply_instruction(&marker);
    let instruction = format!(
        "Use only Caffold tools. Find the notes Section and call list_agent_options for antigravity. \
         Call create_task exactly once in that Section with title Hydrogen worker, provider antigravity \
         and model {hydrogen}. Inspect the empty Task with read_task_history, then start its first turn \
         with send_task_prompt using this instruction: {instruction} End your turn after dispatch and do \
         not send more work after the report."
    );

    prompt(&host, &caller, &mai, &instruction).await;
    let deadline = Instant::now() + Duration::from_secs(120);
    let worker = loop {
        let detail = host.task(&caller).detail().await;
        allow_test_tool(&host, &caller, &detail).await;
        let list = host.get("/api/tasks").await.unwrap();
        if let Some(row) = list["sections"][0]["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["taskId"] != caller)
        {
            break row["taskId"].as_str().unwrap().to_string();
        }
        if Instant::now() >= deadline {
            panic!(
                "Copilot did not create its worker. {}",
                host.task(&caller).what_happened().await
            );
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    };

    let job = task_message(&host, &worker, &caller, None, &marker).await;
    let original = request_id(&job);
    eprintln!(
        "Request {original} delivered to {worker}, turn {}, item {}",
        job["turnId"], job["itemId"]
    );

    let report = task_message(
        &host,
        &caller,
        &worker,
        Some(&original.to_string()),
        &marker,
    )
    .await;

    let detail = host.task(&worker).detail().await;
    assert_eq!(detail["model"], hydrogen);

    eprintln!(
        "{caller} -> {worker}: {original} {} {} ; reply {} {} {}",
        job["turnId"],
        job["itemId"],
        request_id(&report),
        report["turnId"],
        report["itemId"]
    );
}

#[tokio::test]
#[ignore = "uses one Grok 4.7 worker turn and an authenticated Codex Sol"]
async fn grok_47_reports_back_in_one_worker_turn() {
    let host = Backend::start().await;
    let sol = model(&host, "codex", "gpt-6.2-sol").await;
    let grok = model(&host, "grok", "grok-4.7").await;
    let worker = create(&host, "grok", &grok, "Report worker").await;
    let caller = create(&host, "codex", &sol, "Report coordinator").await;

    let marker = Uuid::new_v4().to_string();
    let instruction = reply_instruction(&marker);
    let instruction = format!(
        "Use the Caffold send_task_prompt tool exactly once, targeting {worker} on model {grok}. Send \
         this instruction: {instruction} End after dispatch. Do not retry or send a second worker \
         prompt. When a reply arrives, finish without any tool calls."
    );

    prompt(&host, &caller, &sol, &instruction).await;
    let job = task_message(&host, &worker, &caller, None, &marker).await;
    let original = request_id(&job);
    eprintln!(
        "Request {original} delivered to {worker}, turn {}, item {}",
        job["turnId"], job["itemId"]
    );

    let report = task_message(
        &host,
        &caller,
        &worker,
        Some(&original.to_string()),
        &marker,
    )
    .await;

    let detail = host.task(&worker).detail().await;
    assert_eq!(
        detail["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["type"] == "user_message")
            .count(),
        1
    );

    eprintln!(
        "{caller} -> {worker}: {original} {} {} ; reply {} {} {}",
        job["turnId"],
        job["itemId"],
        request_id(&report),
        report["turnId"],
        report["itemId"]
    );
}

#[tokio::test]
#[ignore = "uses five signed-in CLIs for empty Task creation with zero model prompts"]
async fn every_agent_lists_its_empty_task_before_the_first_prompt() {
    let host = Backend::start().await;
    let codex = create(&host, "codex", "gpt-6.2-sol", "Empty Codex Task").await;
    assert_eq!(
        initial_state(&host, &codex).await,
        ("notes".into(), Value::Null, Value::Null, 0)
    );

    let claude = create(&host, "claude", "sonnet", "Empty Claude Task").await;
    assert_eq!(
        initial_state(&host, &claude).await,
        ("notes".into(), Value::Null, Value::Null, 0)
    );

    let grok = create(&host, "grok", "grok-4.7", "Empty Grok Task").await;
    assert_eq!(
        initial_state(&host, &grok).await,
        ("notes".into(), Value::Null, Value::Null, 0)
    );

    host.post("/api/antigravity/refresh", json!({}))
        .await
        .expect("Antigravity Settings answered");
    let antigravity = create(
        &host,
        "antigravity",
        "gemini-4-hydrogen",
        "Empty Antigravity Task",
    )
    .await;
    assert_eq!(
        initial_state(&host, &antigravity).await,
        ("notes".into(), Value::Null, Value::Null, 0)
    );

    let copilot = create(&host, "copilot", "mai-code-2", "Empty Copilot Task").await;
    assert_eq!(
        initial_state(&host, &copilot).await,
        ("notes".into(), Value::Null, Value::Null, 0)
    );
}

async fn new_bot(host: &Backend, provider: &str, model: &str) -> Value {
    let created = host
        .post(
            "/api/bots",
            json!({"workspaceName":"Release","provider":provider,"model":model,"titleSource":"Release checks"}),
        )
        .await
        .expect("bot creation answered");
    let id = created["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("create {provider} bot: {created}"));
    let bot_id = created["detail"]["task"]["botId"].as_str().unwrap();
    assert_ne!(id, bot_id);
    assert_eq!(Uuid::parse_str(bot_id).unwrap().get_version_num(), 7);
    eprintln!("Created {provider} bot with {model} at {id}");
    created["detail"].clone()
}

#[tokio::test]
#[ignore = "opens the five signed-in CLIs on a disposable host without a model prompt"]
async fn workspace_order_and_shared_directories_survive_a_host_restart() {
    let mut host = Backend::start().await;
    let created = new_bot(&host, "codex", "gpt-6.2-sol").await;
    assert_eq!(created["events"], json!([]));
    let codex_bot = created["task"]["botId"].as_str().unwrap().to_owned();
    let codex = created["taskId"].as_str().unwrap().to_owned();
    let created = new_bot(&host, "claude", "sonnet").await;
    assert_eq!(created["events"], json!([]));
    let claude = created["taskId"].as_str().unwrap().to_owned();
    let created = new_bot(&host, "grok", "grok-4.7").await;
    assert_eq!(created["events"], json!([]));
    let grok = created["taskId"].as_str().unwrap().to_owned();
    host.post("/api/antigravity/refresh", json!({}))
        .await
        .unwrap();
    let created = new_bot(&host, "antigravity", "gemini-4-hydrogen").await;
    assert_eq!(created["events"], json!([]));
    let agy = created["taskId"].as_str().unwrap().to_owned();
    let created = new_bot(&host, "copilot", "mai-code-2").await;
    assert_eq!(created["events"], json!([]));

    let copilot = created["taskId"].as_str().unwrap().to_owned();

    let tasks = host.get("/api/tasks").await.unwrap();
    assert_eq!(tasks, json!({"sections":[],"unsectioned":[],"pinned":[]}));
    let list = host.get("/api/workspaces").await.unwrap();
    assert_eq!(list[0]["bots"][0]["taskId"], copilot);
    assert_eq!(list[4]["bots"][0]["taskId"], codex);

    let workspace = list[4]["workspaceId"].as_str().unwrap();
    let before = host.task(&codex).detail().await;
    let cwd = before["task"]["cwd"].as_str().unwrap();
    assert!(cwd.ends_with(&format!("/workspaces/{workspace}")), "{cwd}");
    assert_ne!(host.task(&claude).detail().await["task"]["cwd"], cwd);

    let moved = host
        .post(
            &format!("/api/workspaces/{workspace}/reorder"),
            json!({"beforeWorkspaceId":list[0]["workspaceId"]}),
        )
        .await
        .unwrap();
    assert!(moved.is_null(), "{moved}");

    host.replace().await;
    let list = host.get("/api/workspaces").await.unwrap();
    assert_eq!(
        list[0]["bots"][0]["taskId"], codex,
        "reopened bot list: {list}"
    );
    assert_eq!(list[1]["bots"][0]["taskId"], copilot);
    assert_eq!(list[2]["bots"][0]["taskId"], agy);
    assert_eq!(list[3]["bots"][0]["taskId"], grok);
    assert_eq!(list[4]["bots"][0]["taskId"], claude);

    let deadline = Instant::now() + Duration::from_secs(30);
    let reopened = loop {
        let detail = host.task(&codex).detail().await;
        if detail["syncState"] != "loading" {
            break detail;
        }
        assert!(
            Instant::now() < deadline,
            "Codex detail still loading: {detail}"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    };
    assert_eq!(reopened["task"]["cwd"], cwd, "reopened: {reopened}");
    assert_eq!(reopened["task"]["botId"], codex_bot);

    let deleted = host
        .delete(&format!("/api/bots/{codex_bot}"))
        .await
        .unwrap();
    assert!(deleted.is_null(), "{deleted}");
    assert!(Path::new(cwd).exists());
    assert_eq!(
        host.get("/api/workspaces").await.unwrap()[0]["bots"],
        json!([])
    );

    host.delete(&format!("/api/workspaces/{workspace}"))
        .await
        .unwrap();
    assert!(!Path::new(cwd).exists());
    assert_eq!(
        host.get("/api/workspaces")
            .await
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        4
    );
}

#[tokio::test]
#[ignore = "uses a Claude Sonnet bot and Task on a disposable host"]
async fn bot_receives_a_delegated_tasks_report() {
    let mut host = Backend::start().await;
    let worker = create(&host, "claude", "sonnet", "Release worker").await;
    let created = new_bot(&host, "claude", "sonnet").await;
    assert_eq!(created["events"], json!([]));
    let bot = created["taskId"].as_str().unwrap().to_owned();

    let marker = Uuid::new_v4().to_string();
    let instruction = format!(
        "Use only Caffold MCP tools. Name this bot exactly 📡 Release checks with rename_current_bot. Find the Release worker via list_tasks and use send_task_prompt exactly once to send it this instruction: {} Finish your current turn immediately after dispatch. When you receive its report, use get_task on {worker} to confirm the worker exists and reply to the user with REPORT RECEIVED. Never send another prompt.",
        format_args!(
            "Use send_bot_prompt with botId from fromBotId, replyTo from requestId and prompt {marker}. Send once and stop."
        )
    );

    prompt(&host, &bot, "sonnet", &instruction).await;
    let job = task_message(&host, &worker, &bot, None, &marker).await;
    assert_eq!(job["sentByAgent"]["fromBotId"], created["task"]["botId"]);
    let request = request_id(&job).to_string();

    host.replace().await;
    let report = task_message(&host, &bot, &worker, Some(&request), &marker).await;
    assert_eq!(report["sentByAgent"]["fromTaskId"], worker);
    assert_eq!(report["sentByAgent"]["replyTo"], request);

    let reference = host
        .get(&format!("/api/tasks/{bot}/reference"))
        .await
        .unwrap();
    assert_eq!(reference["botId"], created["task"]["botId"]);
    assert_eq!(reference["displayName"], "📡 Release checks");

    let until = Instant::now() + Duration::from_secs(90);
    loop {
        let detail = host.task(&bot).detail().await;
        allow_test_tool(&host, &bot, &detail).await;
        if detail["events"]
            .as_array()
            .unwrap()
            .iter()
            .rev()
            .take_while(|event| event["type"] != "user_message")
            .any(|event| {
                event["type"] == "assistant_message"
                    && event["payload"]["text"]
                        .as_str()
                        .is_some_and(|text| text.contains("REPORT RECEIVED"))
            })
        {
            break;
        }
        assert!(Instant::now() < until, "waiting for report handling");
        tokio::time::sleep(Duration::from_millis(500)).await;
    }

    let tasks = host.get("/api/tasks").await.unwrap();
    assert_eq!(tasks["sections"][0]["tasks"][0]["taskId"], worker);
    assert_eq!(tasks["sections"][0]["tasks"].as_array().unwrap().len(), 1);
}
