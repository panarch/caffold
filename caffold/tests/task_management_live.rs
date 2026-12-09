//! Real agent-to-agent MCP calls on a disposable Caffold host.
mod support;

use serde_json::{Value, json};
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
    let id = created["detail"]["threadId"]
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
                .any(|row| row["threadId"] == task)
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

async fn task_message(host: &Backend, task: &str, peer: &str, prefix: &str, marker: &str) -> Value {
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
            e["type"] == "user_message"
                && e["payload"]["text"]
                    .as_str()
                    .is_some_and(|s| s.starts_with(prefix) && s.contains(marker))
        });
        if let Some(event) = matching.next() {
            assert!(matching.next().is_none(), "duplicate Task message");
            return event["payload"].clone();
        }
        if Instant::now() >= deadline {
            let peer_summary = host.task(peer).what_happened().await;
            let summary = host.task(task).what_happened().await;
            panic!("Missing {prefix} at {task}. Recipient: {summary}. Peer {peer}: {peer_summary}");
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
            _ => continue,
        };
        if !matches!(
            name,
            Some(
                "rename_current_task"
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
            )
        ) {
            continue;
        }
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
    let id = event["text"]
        .as_str()
        .unwrap()
        .lines()
        .nth(1)
        .unwrap()
        .strip_prefix("Request ID: ")
        .unwrap();
    Uuid::parse_str(id).unwrap()
}

fn reply_instruction(marker: &str) -> String {
    format!(
        "Use the Caffold send_task_prompt tool to report {marker} once to the sending Task. Set replyTo to the Request ID in the Caffold header. Send the report using taskId, prompt and replyTo. End after the report."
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
         In continueWith include the caller Task ID {caller}, the incoming Request ID from your \
         own user message, and this work to do in the new worktree: {report} \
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
    let job = task_message(
        &host,
        &worker,
        &caller,
        &format!("Caffold Task request from [{caller}]"),
        &marker,
    )
    .await;
    let original = request_id(&job);
    eprintln!(
        "Request {original} delivered to {worker}, turn {}, item {}",
        job["turnId"], job["itemId"]
    );
    let report = task_message(
        &host,
        &caller,
        &worker,
        &format!("Caffold Task reply from [{worker}]"),
        &original.to_string(),
    )
    .await;
    assert!(report["text"].as_str().unwrap().contains(&marker));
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
                && event["payload"]["text"].as_str().is_some_and(|s| {
                    s.starts_with("Caffold finished moving") && s.contains(&marker)
                })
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
            .find(|t| t["threadId"] != caller)
        {
            break row["threadId"].as_str().unwrap().to_string();
        }
        if Instant::now() >= deadline {
            panic!(
                "Copilot did not create its worker. {}",
                host.task(&caller).what_happened().await
            );
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    };
    let job = task_message(
        &host,
        &worker,
        &caller,
        &format!("Caffold Task request from [{caller}]"),
        &marker,
    )
    .await;
    let original = request_id(&job);
    eprintln!(
        "Request {original} delivered to {worker}, turn {}, item {}",
        job["turnId"], job["itemId"]
    );
    let report = task_message(
        &host,
        &caller,
        &worker,
        &format!("Caffold Task reply from [{worker}]"),
        &original.to_string(),
    )
    .await;
    assert!(report["text"].as_str().unwrap().contains(&marker));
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
    let job = task_message(
        &host,
        &worker,
        &caller,
        &format!("Caffold Task request from [{caller}]"),
        &marker,
    )
    .await;
    let original = request_id(&job);
    eprintln!(
        "Request {original} delivered to {worker}, turn {}, item {}",
        job["turnId"], job["itemId"]
    );
    let report = task_message(
        &host,
        &caller,
        &worker,
        &format!("Caffold Task reply from [{worker}]"),
        &original.to_string(),
    )
    .await;
    assert!(report["text"].as_str().unwrap().contains(&marker));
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
