//! The real Caffold HTTP server against a scripted MSP peer. No installed agent.

mod support;

use reqwest::{Client, Method, RequestBuilder};
use serde_json::{Value, from_str, json};
use std::{fs, os::unix::net::UnixListener, path::PathBuf, time::Duration};
use support::{Backend, TurnState};

struct Peer {
    app: Backend,
    home: tempfile::TempDir,
    _socket: UnixListener,
}

impl Peer {
    async fn start(scenario: &str) -> Self {
        let home = tempfile::tempdir_in("/tmp").unwrap();
        let socket = home.path().join("muse/session-server/session-server.sock");
        fs::create_dir_all(socket.parent().unwrap()).unwrap();
        let listener = UnixListener::bind(socket).unwrap();
        let app = Backend::start_with_environment(&[
            (
                "CAFFOLD_MUSE_BIN",
                concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake-muse"),
            ),
            ("XDG_DATA_HOME", home.path().to_str().unwrap()),
            ("MSP_SCENARIO", scenario),
        ])
        .await;
        Self {
            app,
            home,
            _socket: listener,
        }
    }

    fn requests(&self) -> Vec<Value> {
        fs::read_to_string(self.home.path().join("muse/requests"))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    async fn create(&self) -> Value {
        self.app.post("/api/tasks",json!({
            "provider": "muse", "cwd": "notes", "titleSource": "Fixture", "permissionMode": ":ask-me"
        })).await.unwrap()
    }

    fn set_tools_digest(&self, id: &str, digest: &str) {
        let mut binding = self.binding(id);
        binding["toolsDigest"] = json!(digest);
        self.write_binding(id, &binding);
    }

    fn binding(&self, id: &str) -> Value {
        serde_json::from_slice(&fs::read(self.binding_path(id)).unwrap()).unwrap()
    }

    fn write_binding(&self, id: &str, binding: &Value) {
        fs::write(self.binding_path(id), binding.to_string()).unwrap();
    }

    fn binding_path(&self, id: &str) -> PathBuf {
        self.app
            .data_dir()
            .join("muse-bindings")
            .join(format!("{id}.json"))
    }

    async fn signed_tool(&self, task: &str, name: &str, arguments: Value) -> RequestBuilder {
        let binding = self.binding(task);
        let client = Client::new();
        let request = |id: u8, method: &str, params: Value| {
            let body = json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params});
            client
                .post(self.app.url("/api/muse/mcp"))
                .header(
                    "x-caffold-mcp-binding",
                    binding["mcpBinding"].as_str().unwrap(),
                )
                .header("content-type", "application/json")
                .body(body.to_string())
        };

        let init = request(1, "initialize", json!({"protocolVersion":"2025-06-18"}))
            .send()
            .await
            .unwrap();
        assert!(
            init.status().is_success(),
            "{name} initialization failed: {}",
            init.status()
        );
        let params = json!({"name": name, "arguments": arguments});
        request(2, "tools/call", params).header("mcp-session-id", &init.headers()["mcp-session-id"])
    }

    async fn call_tool(request: RequestBuilder) -> Value {
        let result = request.send().await.unwrap().text().await.unwrap();
        let reply: Value = serde_json::from_str(&result).unwrap();
        assert_eq!(reply["result"]["isError"], false, "{reply}");
        serde_json::from_str(reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
    }

    fn external_session(&self, id: &str, status: &str) -> PathBuf {
        let dir = self.home.path().join("muse/sessions/2026/12/12").join(id);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("session.jsonl");
        let record = json!({
            "session": {
                "sessionId": id, "name": "CLI notes", "path": path, "workspaceRoot": "/other/folder",
                "status": status, "turnCount": 1, "modelId": "test",
                "currentLimits": {"workspaceTrusted": true, "sandboxEnabled": true},
                "permissionState": {"profileId": ":auto-review"}
            },
            "history": {"mode": "inline", "items": [
                {"itemId": "1", "commandId": "a", "turnId": "turn1", "kind": "userMessage",
                 "text": "From outside", "status": "completed", "revision": 1}
            ]},
            "viewCursor": "saved",
            "lastTurn": {"turnId": "turn1", "terminal": "completed"}
        });
        fs::write(&path, record.to_string()).unwrap();
        path
    }
}

#[tokio::test]
async fn a_bot_sets_muse_model_and_effort_without_a_turn_or_permission_change() {
    let peer = Peer::start("providerCatalog").await;
    let created = peer
        .app
        .post(
            "/api/bots",
            json!({
                "workspaceName":"Research", "titleSource":"Review", "provider":"muse",
                "model":"muse-ember-1.0", "permissionMode":":read-only"
            }),
        )
        .await
        .unwrap();

    let detail = &created["detail"];
    let id = detail["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{created}"));

    for change in [
        json!({"model": "muse-ember-1.1"}),
        json!({"effort": "minimal"}),
    ] {
        let body = json!({
            "bot": {
                "botId": detail["task"]["botId"],
                "workspaceId": created["workspaceId"],
            },
            "change": change,
        });

        let reply = peer
            .app
            .request(Method::PATCH, &format!("/api/tasks/{id}/settings"))
            .header("content-type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .unwrap();

        let result: Value = from_str(&reply.text().await.unwrap()).unwrap();
        assert_eq!(
            result["settings"]["permissionMode"], ":read-only",
            "{result}"
        );
        assert_eq!(result["settings"]["model"], "muse-ember-1.1");
    }

    let calls = peer.requests();
    let methods: Vec<_> = calls
        .iter()
        .filter_map(|r| r["method"].as_str())
        .filter(|m| m.starts_with("session/set") || *m == "turn/start")
        .collect();
    assert_eq!(
        methods,
        [
            "session/setModel",
            "session/setReasoningEffort",
            "session/setReasoningEffort"
        ]
    );

    let sent = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt":"real"}),
        )
        .await
        .unwrap();
    assert!(sent.get("turnId").is_some(), "{sent}");
    assert!(
        peer.requests()
            .iter()
            .any(|r| r["method"] == "turn/start" && r["reasoningEffort"] == "minimal")
    );
}

#[tokio::test]
async fn mcp_saves_settings_across_backend_replacement_without_a_prompt() {
    let mut peer = Peer::start("providerCatalog").await;
    let caller = peer.create().await;
    let caller = caller["detail"]["taskId"].as_str().unwrap();
    let created = peer
        .app
        .post(
            "/api/bots",
            json!({
                "workspaceName":"Project", "titleSource":"Review", "provider":"muse",
                "model":"muse-ember-1.0", "permissionMode":":read-only"
            }),
        )
        .await
        .unwrap();
    let bot = &created["detail"]["task"]["botId"];
    let task = created["detail"]["taskId"].as_str().unwrap();

    let change = peer
        .signed_tool(
            caller,
            "update_bot_agent_settings",
            json!({"botId":bot, "model":"muse-ember-1.1"}),
        )
        .await;
    let changed = Peer::call_tool(change).await;
    assert_eq!(changed["appliedSettings"]["model"], "muse-ember-1.1");
    let detail = peer.app.get(&format!("/api/tasks/{task}")).await.unwrap();
    assert_eq!(detail["model"], "muse-ember-1.1");
    assert_eq!(detail["revision"], changed["revision"]);

    // Keep the bot's signed MCP session across replacement, as a running
    // Muse client would. The new server reads the Task from its store.
    let read = peer
        .signed_tool(task, "read_current_bot_agent_settings", json!({}))
        .await;
    peer.app.replace().await;
    let saved = Peer::call_tool(read).await;
    assert_eq!(&saved["botId"], bot);
    assert_eq!(saved["model"], "muse-ember-1.1");
    assert_eq!(saved["permissionMode"], ":read-only");
    assert!(!peer.requests().iter().any(|r| r["method"] == "turn/start"));
}

#[tokio::test]
async fn installation_is_passive_and_concurrent_readers_share_one_join() {
    let peer = Peer::start("catalog").await;
    let versions = peer.app.get("/api/agent/installations").await.unwrap();
    assert!(versions.to_string().contains("1.4.28"), "{versions}");
    assert!(peer.requests().is_empty());

    let (a, b) = tokio::join!(
        peer.app.get("/api/muse/status"),
        peer.app.get("/api/muse/status")
    );
    let a = a.unwrap();

    assert_eq!(a["daemonVersion"], "1.4.29", "{a}");
    assert_eq!(a["account"]["label"], "Test");
    assert!(!a.to_string().contains("secret"));
    assert_eq!(b.unwrap()["models"][0]["model"], "test");
    assert!(!peer.requests().iter().any(|r| r["method"] == "exec"));
    assert_eq!(
        peer.requests()
            .iter()
            .filter(|r| r["method"] == "initialize")
            .count(),
        1
    );
}

#[tokio::test]
async fn empty_meta_bundle_uses_the_same_order_and_default_in_settings_and_composer() {
    let peer = Peer::start("emptyBundle").await;
    let status = peer.app.get("/api/muse/status").await.unwrap();
    assert!(status["usage"].is_null());
    assert!(status["error"].is_null());

    let models = status["models"].as_array().unwrap();
    assert_eq!(models.len(), 4);
    assert_eq!(models[0]["model"], "muse-ember-1.1");
    assert_eq!(models[0]["displayName"], "muse-ember-1.1");
    assert_eq!(models[0]["isDefault"], false);
    assert_eq!(
        models[0]["efforts"],
        json!(["minimal", "low", "medium", "high", "xhigh", "max"])
    );

    assert_eq!(models[0]["defaultEffort"], "max");
    assert_eq!(models[1]["model"], "muse-ember-1.0");
    assert_eq!(models[1]["isDefault"], true);
    assert_eq!(models[2]["model"], "muse-spark-1.3");
    assert_eq!(models[3]["model"], "muse-spark-1.3-contributor");
    assert_eq!(models[3]["isDefault"], false);
    assert_eq!(models[3]["efforts"], json!([]));

    let picker = peer
        .app
        .get("/api/agent/models?provider=muse")
        .await
        .unwrap();
    let choices = picker["models"].as_array().unwrap();

    assert!(choices.iter().all(|m| m["provider"] == "muse"));
    assert_eq!(choices[0]["efforts"], models[0]["efforts"]);
    assert_eq!(choices[0]["defaultEffort"], "max");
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

    assert!(peer.requests().iter().any(|r| r["method"] == "discover"
        && r["args"]
            == json!([
                "--no-session-log",
                "--provider",
                "meta",
                "--model",
                "muse-ember-1.0"
            ])));

    assert!(!peer.requests().iter().any(|r| r["method"] == "exec"));
}

#[tokio::test]
async fn a_live_meta_catalog_uses_the_configured_model_without_discovery() {
    let peer = Peer::start("providerCatalog").await;
    let status = peer.app.get("/api/muse/status").await.unwrap();
    let models = &status["models"];

    assert_eq!(models[1]["isDefault"], true);
    assert_eq!(models[1]["defaultEffort"], "max");
    assert_eq!(models[3]["isDefault"], false);
    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "discover" || r["method"] == "exec")
    );
}

#[tokio::test]
async fn a_missing_configured_model_uses_a_cli_seed_and_preserves_the_provider_default() {
    let peer = Peer::start("noDefault").await;
    let status = peer.app.get("/api/muse/status").await.unwrap();
    assert_eq!(status["models"][0]["defaultEffort"], "max");
    assert_eq!(status["models"][0]["isDefault"], false);
    assert_eq!(status["models"][3]["isDefault"], true);
    assert!(
        peer.requests().iter().any(|r| r["method"] == "exec"
            && r["args"] == json!(["--provider", "meta", "--list-models"]))
    );

    assert!(
        peer.requests()
            .iter()
            .any(|r| r["method"] == "discover" && r["args"][4] == "muse-ember-1.1")
    );
}

#[tokio::test]
async fn cli_ids_alone_never_advertise_effort() {
    let peer = Peer::start("cliOnly").await;
    let status = peer.app.get("/api/muse/status").await.unwrap();
    assert_eq!(status["models"].as_array().unwrap().len(), 4);
    assert_eq!(status["models"][1]["isDefault"], true);
    assert_eq!(status["models"][0]["efforts"], json!([]));
    assert_eq!(status["models"][0]["defaultEffort"], Value::Null);
}

#[tokio::test]
async fn a_failed_cli_listing_keeps_only_the_configured_model() {
    let peer = Peer::start("cliFailure").await;
    let status = peer.app.get("/api/muse/status").await.unwrap();
    assert_eq!(status["models"].as_array().unwrap().len(), 1);
    assert_eq!(status["models"][0]["model"], "muse-ember-1.0");
    assert_eq!(status["models"][0]["isDefault"], true);
}

#[tokio::test]
async fn an_empty_custom_catalog_does_not_offer_meta_models() {
    let peer = Peer::start("emptyCustom").await;
    let picker = peer
        .app
        .get("/api/agent/models?provider=muse")
        .await
        .unwrap();

    assert_eq!(picker["models"], json!([]));
    assert!(!peer.requests().iter().any(|r| r["method"] == "exec"));
}

#[tokio::test]
async fn a_different_active_provider_cannot_supply_choices_for_an_empty_meta_catalog() {
    let peer = Peer::start("providerChanged").await;
    let status = peer.app.get("/api/muse/status").await.unwrap();
    assert_eq!(status["models"], json!([]));
    assert!(!peer.requests().iter().any(|r| r["method"] == "exec"));
}

#[tokio::test]
async fn the_selected_effort_is_checked_per_model_and_sent_only_to_the_shared_session() {
    let peer = Peer::start("emptyBundle").await;
    let created = peer.app.post("/api/tasks", json!({
        "provider": "muse", "cwd": "notes", "titleSource": "Effort", "model": "muse-ember-1.1", "effort": "max"
    })).await.unwrap();

    let id = created["detail"]["taskId"].as_str().unwrap();
    assert_eq!(created["detail"]["reasoningEffort"], "max");

    let rejected = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({
                "model": "muse-spark-1.3", "effort": "max", "prompt": "Unsupported"
            }),
        )
        .await
        .unwrap();

    assert!(rejected["error"].is_object(), "{rejected}");
    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "turn/start" || r["method"] == "session/setModel")
    );

    let receipt = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({
                "model": "muse-ember-1.1", "effort": "minimal", "prompt": "Supported"
            }),
        )
        .await
        .unwrap();

    assert!(receipt["turnId"].is_string(), "{receipt}");
    assert_eq!(peer.binding(id)["settings"]["effort"], "minimal");
    let requests = peer.requests();
    assert!(requests.iter().any(|r| r["method"] == "turn/start"
        && r["discovery"] == false
        && r["reasoningEffort"] == "minimal"));

    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "discover")
            .count(),
        1
    );
}

#[tokio::test]
async fn an_effort_without_a_model_uses_the_same_default_at_validation_and_creation() {
    let peer = Peer::start("emptyBundle").await;
    let created = peer
        .app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse", "cwd": "notes", "titleSource": "Default effort", "effort": "max"
            }),
        )
        .await
        .unwrap();

    assert_eq!(created["detail"]["model"], "muse-ember-1.0");
    assert_eq!(created["detail"]["reasoningEffort"], "max");
    assert!(
        peer.requests()
            .iter()
            .any(|r| r["method"] == "session/start" && r["modelId"] == "muse-ember-1.0")
    );
}

#[tokio::test]
async fn a_legacy_default_reports_the_session_model_and_a_switch_must_reach_the_session() {
    let peer = Peer::start("emptyBundle").await;
    let created = peer
        .app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse",
                "cwd": "notes",
                "titleSource": "Legacy",
                "permissionMode": ":ask-me",
                "model": "muse:default"
            }),
        )
        .await
        .unwrap();

    let id = created["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{created}"));
    assert_eq!(created["detail"]["model"], "muse-spark-1.3-contributor");
    assert_eq!(
        peer.binding(id)["settings"]["model"],
        "muse-spark-1.3-contributor"
    );

    let receipt = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Switch", "model": "muse-ember-1.1"}),
        )
        .await
        .unwrap();

    assert!(receipt["turnId"].is_string(), "{receipt}");
    assert_eq!(peer.binding(id)["settings"]["model"], "muse-ember-1.1");
    assert!(
        peer.requests()
            .iter()
            .any(|r| r["method"] == "session/setModel" && r["modelId"] == "muse-ember-1.1")
    );
}

#[tokio::test]
async fn the_daemon_cannot_substitute_a_different_model_at_start() {
    let peer = Peer::start("wrongStart").await;
    let created = peer
        .app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse",
                "cwd": "notes",
                "titleSource": "Unexpected model",
                "permissionMode": ":ask-me",
                "model": "muse-ember-1.1"
            }),
        )
        .await
        .unwrap();

    assert!(
        created["error"]["message"]
            .as_str()
            .unwrap()
            .contains("requested model"),
        "{created}"
    );

    assert!(
        peer.requests()
            .iter()
            .any(|r| r["method"] == "session/start" && r["modelId"] == "muse-ember-1.1")
    );
}

#[tokio::test]
async fn an_acknowledged_but_ineffective_model_switch_never_submits_the_prompt() {
    let peer = Peer::start("ignoredSwitch").await;
    let _ = peer
        .app
        .get("/api/agent/models?provider=muse")
        .await
        .unwrap();

    let created = peer
        .app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse",
                "cwd": "notes",
                "titleSource": "Switch",
                "permissionMode": ":ask-me",
                "model": "muse-ember-1.0"
            }),
        )
        .await
        .unwrap();
    let id = created["detail"]["taskId"].as_str().unwrap();
    assert_eq!(created["detail"]["model"], "muse-ember-1.0");

    let receipt = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Switch", "model": "muse-ember-1.1"}),
        )
        .await
        .unwrap();

    assert!(receipt["error"].is_object(), "{receipt}");
    assert!(
        peer.requests()
            .iter()
            .any(|r| r["method"] == "session/setModel")
    );

    assert!(!peer.requests().iter().any(|r| r["method"] == "turn/start"));
    assert_eq!(
        peer.requests()
            .iter()
            .filter(|r| r["method"] == "discover")
            .count(),
        1
    );

    assert_eq!(peer.binding(id)["settings"]["model"], "muse-ember-1.0");
}

#[tokio::test]
async fn an_older_daemon_cannot_use_the_newer_cli_as_proof_of_compatibility() {
    let peer = Peer::start("old").await;
    let status = peer.app.get("/api/muse/status").await.unwrap();
    assert_eq!(status["installation"]["state"], "ready");
    assert!(status["error"].as_str().unwrap().contains("1.4.28"));
}

#[tokio::test]
async fn a_standalone_peer_is_rejected_before_session_creation() {
    let peer = Peer::start("standalone").await;
    let status = peer.app.get("/api/muse/status").await.unwrap();
    assert!(status["error"].as_str().unwrap().contains("shared daemon"));
    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "session/start")
    );
}

#[tokio::test]
async fn a_daemon_must_grant_per_session_tools() {
    let peer = Peer::start("missingMcp").await;
    let status = peer.app.get("/api/muse/status").await.unwrap();
    assert!(status["error"].as_str().unwrap().contains("MCP"));
    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "session/start")
    );
}

#[tokio::test]
async fn a_daemon_that_cannot_trust_the_workspace_is_left_untouched() {
    let peer = Peer::start("untrusted").await;
    let status = peer.app.get("/api/muse/status").await.unwrap();
    assert_eq!(status["workspaceTrust"], false);

    let err = peer.create().await;

    assert!(
        err["error"]["message"]
            .as_str()
            .unwrap()
            .contains("allow-workspace-trust"),
        "{err}"
    );

    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "session/start")
    );
}

#[tokio::test]
async fn queue_admission_is_not_a_steer_and_reclaim_never_stops_the_other_turn() {
    let peer = Peer::start("race").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{created}"));

    let task = peer.app.task(id);
    let receipt = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Queue this"}),
        )
        .await
        .unwrap();

    assert_eq!(receipt["queued"], true, "{receipt}");
    assert_eq!(receipt["steered"], false);
    let queued = receipt["turnId"].as_str().unwrap();
    let active = task
        .wait_for(TurnState::Running, Duration::from_secs(8))
        .await
        .turn_id
        .unwrap();

    assert_ne!(queued, active);

    let running_archive = peer
        .app
        .post(&format!("/api/tasks/{id}/archive"), json!({}))
        .await
        .unwrap();

    assert!(running_archive.get("error").is_some(), "{running_archive}");

    let late = peer
        .app
        .post(
            &format!("/api/tasks/{id}/interrupt?expectedTurnId={queued}"),
            json!({}),
        )
        .await
        .unwrap();

    assert!(late.get("error").is_some());

    let reclaimed = peer
        .app
        .post(
            &format!("/api/tasks/{id}/interrupt?queuedTurnId={queued}"),
            json!({}),
        )
        .await
        .unwrap();

    assert!(reclaimed.get("error").is_none(), "{reclaimed}");
    assert_eq!(task.state().await.turn_id.as_deref(), Some(active.as_str()));
    let requests = peer.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "turn/start")
            .count(),
        1
    );

    assert!(
        !requests
            .iter()
            .any(|r| r["method"] == "turn/steer" || r["method"] == "turn/interrupt")
    );

    assert!(
        requests
            .iter()
            .any(|r| r["method"] == "turn/unqueue" && r["turnId"] == queued)
    );

    let stopped = peer
        .app
        .post(
            &format!("/api/tasks/{id}/interrupt?expectedTurnId={active}"),
            json!({}),
        )
        .await
        .unwrap();

    assert!(stopped.get("error").is_none(), "{stopped}");
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
}

#[tokio::test]
async fn a_lost_receipt_is_recovered_by_command_without_replaying_the_prompt() {
    let peer = Peer::start("lostAck").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{created}"));

    let receipt = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Only once"}),
        )
        .await
        .unwrap();

    assert!(receipt["turnId"].is_string(), "{receipt}");
    let requests = peer.requests();
    let starts: Vec<_> = requests
        .iter()
        .filter(|r| r["method"] == "turn/start")
        .collect();

    assert_eq!(starts.len(), 1);
    assert_eq!(receipt["userMessageId"], starts[0]["commandId"]);
    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "initialize")
            .count(),
        2
    );

    let task = peer.app.task(id);
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
    let detail = task.detail().await;
    assert_eq!(
        detail["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["type"] == "user_message")
            .count(),
        1
    );
}

#[tokio::test]
async fn a_catalog_change_refreshes_only_the_affected_tasks_tools_before_the_next_input() {
    let mut peer = Peer::start("catalog").await;
    let first = peer.create().await;
    let id = first["detail"]["taskId"].as_str().unwrap();
    let other = peer.create().await;

    let other_id = other["detail"]["taskId"].as_str().unwrap();
    let task = peer.app.task(id);
    task.say("Before the update").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;

    let original = peer.binding(id);
    peer.app.stop_backend().await;
    peer.set_tools_digest(id, "old");
    peer.app.spawn().await;

    let other = peer.app.task(other_id);
    other.say("Unaffected").await;
    other
        .wait_for(TurnState::Idle, Duration::from_secs(8))
        .await;

    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "session/leave")
    );

    task.say("First prompt after the update").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
    let updated = peer.binding(id);
    assert_eq!(updated["toolsDigest"], original["toolsDigest"]);
    assert!(updated["mcpBinding"] == original["mcpBinding"]);
    assert_eq!(updated["nativeId"], original["nativeId"]);

    let requests = peer.requests();
    let leave = requests
        .iter()
        .position(|r| r["method"] == "session/leave")
        .unwrap();

    assert_eq!(requests[leave]["sessionId"], id);
    assert_ne!(requests[leave]["stop"], true);
    let reattach = requests[..leave]
        .iter()
        .find(|r| r["method"] == "session/resume" && r["sessionId"] == id)
        .unwrap();

    assert_eq!(reattach["tools"], false);

    let after: Vec<_> = requests[leave + 1..]
        .iter()
        .filter(|r| r["sessionId"] == id)
        .collect();
    let resume = after
        .iter()
        .position(|r| r["method"] == "session/resume")
        .unwrap();

    assert_eq!(after[resume]["tools"], true);
    assert_eq!(after[resume]["naming"], false);
    let inspect = after
        .iter()
        .position(|r| r["method"] == "mcpServer/readInventory" && r["includeTools"] == true)
        .unwrap();
    let submit = after
        .iter()
        .position(|r| r["method"] == "turn/start")
        .unwrap();

    assert!(resume < inspect && inspect < submit);

    task.say("Same catalog").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
    let requests = peer.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "session/leave")
            .count(),
        1
    );

    assert!(
        !requests
            .iter()
            .any(|r| r["method"] == "mcpServer/reconnect")
    );

    assert_eq!(
        requests
            .iter()
            .filter(|r| r["includeTools"] == true)
            .count(),
        1
    );

    let snapshot = task.detail().await;

    let record: Value =
        serde_json::from_slice(&fs::read(original["log"].as_str().unwrap()).unwrap()).unwrap();
    assert_eq!(record["session"]["turnCount"], 3);
    let prompts: Vec<_> = snapshot["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["type"] == "user_message")
        .map(|item| item["payload"]["text"].as_str().unwrap())
        .collect();

    assert_eq!(
        prompts,
        [
            "Before the update",
            "First prompt after the update",
            "Same catalog"
        ]
    );
}

#[tokio::test]
async fn background_work_defers_the_catalog_refresh_until_a_later_prompt() {
    let peer = Peer::start("catalog").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let task = peer.app.task(id);
    let original = peer.binding(id);
    let log = original["log"].as_str().unwrap();

    let mut record: Value = serde_json::from_slice(&fs::read(log).unwrap()).unwrap();
    record["tasks"] = json!([{"executionMode": "background", "status": "inProgress"}]);
    fs::write(log, record.to_string()).unwrap();
    peer.set_tools_digest(id, "old");

    task.say("While the background tool runs").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "session/leave")
    );

    assert_eq!(peer.binding(id)["toolsDigest"], "old");

    let mut record: Value = serde_json::from_slice(&fs::read(log).unwrap()).unwrap();
    record["tasks"] = json!([]);
    fs::write(log, record.to_string()).unwrap();
    task.say("After completion").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;

    assert_eq!(peer.binding(id)["toolsDigest"], original["toolsDigest"]);
    assert_eq!(
        peer.requests()
            .iter()
            .filter(|r| r["method"] == "turn/start")
            .count(),
        2
    );
}

#[tokio::test]
async fn another_client_holding_the_session_leaves_the_old_catalog_usable() {
    let peer = Peer::start("catalogBusy").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let task = peer.app.task(id);
    let original = peer.binding(id);
    peer.set_tools_digest(id, "old");
    task.say("With the other client").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;

    assert_eq!(peer.binding(id)["toolsDigest"], "old");
    assert_eq!(
        peer.requests()
            .iter()
            .filter(|r| r["method"] == "turn/start")
            .count(),
        1
    );

    task.say("After the other client left").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
    assert_eq!(peer.binding(id)["toolsDigest"], original["toolsDigest"]);
    let requests = peer.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "session/leave")
            .count(),
        2
    );

    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "turn/start")
            .count(),
        2
    );
}

#[tokio::test]
async fn a_release_for_another_command_cannot_complete_a_failed_catalog_refresh() {
    let peer = Peer::start("catalogRejected").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let task = peer.app.task(id);
    peer.set_tools_digest(id, "old");
    let before = peer.requests().len();
    task.say("Keep this session").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;

    let requests = peer.requests();
    let after = &requests[before..];
    let leave = after
        .iter()
        .position(|r| r["method"] == "session/leave")
        .unwrap();

    assert!(
        !after[leave..]
            .iter()
            .any(|r| r["method"] == "session/resume")
    );

    assert!(after[leave..].iter().any(|r| r["method"] == "turn/start"));
    assert_eq!(peer.binding(id)["toolsDigest"], "old");
}

#[tokio::test]
async fn an_unrelated_admission_cannot_acknowledge_a_catalog_release() {
    let peer = Peer::start("catalogWrongAck").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    peer.set_tools_digest(id, "old");
    let answer = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Wrong admission"}),
        )
        .await
        .unwrap();

    assert!(answer["error"].is_object(), "{answer}");
    assert_eq!(peer.binding(id)["toolsDigest"], "old");
    assert!(!peer.requests().iter().any(|r| r["method"] == "turn/start"));
}

#[tokio::test]
async fn an_unknown_release_outcome_cannot_authorize_input_or_a_new_digest() {
    let peer = Peer::start("catalogUnknown").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    peer.set_tools_digest(id, "old");
    let answer = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Unknown outcome"}),
        )
        .await
        .unwrap();

    assert!(answer["error"].is_object(), "{answer}");
    assert_eq!(peer.binding(id)["toolsDigest"], "old");
    assert!(!peer.requests().iter().any(|r| r["method"] == "turn/start"));
}

#[tokio::test]
async fn a_failed_resume_does_not_send_input_through_a_released_subscription() {
    let peer = Peer::start("catalogResumeError").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let task = peer.app.task(id);
    let original = peer.binding(id);
    peer.set_tools_digest(id, "old");

    let receipt = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Do not replay"}),
        )
        .await
        .unwrap();

    assert!(!receipt["turnId"].is_string(), "{receipt}");
    assert!(!peer.requests().iter().any(|r| r["method"] == "turn/start"));
    assert_eq!(peer.binding(id)["toolsDigest"], "old");

    fs::write(peer.home.path().join("muse/reopenable"), "").unwrap();
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
    task.say("Explicit retry").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
    assert_eq!(peer.binding(id)["toolsDigest"], original["toolsDigest"]);
    assert_eq!(
        peer.requests()
            .iter()
            .filter(|r| r["method"] == "turn/start")
            .count(),
        1
    );
}

#[tokio::test]
async fn a_connected_catalog_with_the_wrong_names_is_not_recorded_as_current() {
    let peer = Peer::start("catalogMismatch").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let task = peer.app.task(id);
    let original = peer.binding(id);
    peer.set_tools_digest(id, "old");
    task.say("Incomplete inventory").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;

    assert_eq!(peer.binding(id)["toolsDigest"], "old");

    task.say("Retry with all tools").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
    assert_eq!(peer.binding(id)["toolsDigest"], original["toolsDigest"]);
    let requests = peer.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|r| r["includeTools"] == true)
            .count(),
        2
    );

    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "turn/start")
            .count(),
        2
    );
}

#[tokio::test]
async fn a_disconnected_http_server_reloads_once_before_submitting_input() {
    let peer = Peer::start("catalogDisconnected").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let task = peer.app.task(id);
    task.say("Recover the HTTP connection").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;

    let requests = peer.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "session/leave")
            .count(),
        1
    );

    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "turn/start")
            .count(),
        1
    );

    assert!(
        !requests
            .iter()
            .any(|r| r["method"] == "mcpServer/reconnect")
    );
}

#[tokio::test]
async fn a_failed_http_inventory_prevents_submission_without_a_second_release() {
    let peer = Peer::start("catalogUnavailable").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    peer.set_tools_digest(id, "old");
    let answer = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Unavailable tools"}),
        )
        .await
        .unwrap();

    assert!(answer["error"].is_object(), "{answer}");
    assert_eq!(peer.binding(id)["toolsDigest"], "old");
    let requests = peer.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "session/leave")
            .count(),
        1
    );

    assert!(!requests.iter().any(|r| r["method"] == "turn/start"));
}

#[tokio::test]
async fn another_connected_server_cannot_stand_in_for_an_unknown_caffold_state() {
    let peer = Peer::start("catalogUnknownState").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let answer = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Unknown server state"}),
        )
        .await
        .unwrap();

    assert!(answer["error"].is_object(), "{answer}");
    let requests = peer.requests();
    assert!(
        requests
            .iter()
            .any(|r| r["method"] == "mcpServer/readInventory")
    );

    assert!(
        !requests
            .iter()
            .any(|r| r["method"] == "session/leave" || r["method"] == "turn/start")
    );
}

#[tokio::test]
async fn a_device_change_keeps_the_same_session_for_both_tasks_and_forks() {
    let mut peer = Peer::start("managedFork").await;
    let created = peer.create().await;
    let parent = created["detail"]["taskId"].as_str().unwrap();
    let fork = peer
        .app
        .post(&format!("/api/tasks/{parent}/fork"), json!({"cwd":"notes"}))
        .await
        .unwrap();
    let child = fork["detail"]["taskId"].as_str().unwrap();

    // Simulate a remount by changing only the old device number in each binding.
    peer.app.stop_backend().await;
    for task in [parent, child] {
        let mut binding = peer.binding(task);
        assert_eq!(binding["version"], 1);
        assert_eq!(binding["nativeId"] == task, task == parent);
        binding["directory"][0] = json!(binding["directory"][0].as_u64().unwrap() + 1);
        peer.write_binding(task, &binding);
    }
    let before = peer.requests().len();
    peer.app.spawn().await;

    for task in [parent, child] {
        let binding = peer.binding(task);
        let native = binding["nativeId"].as_str().unwrap();
        let preview = peer
            .app
            .post(
                "/api/task-forks/preview",
                json!({"provider":"muse","sourceId":native}),
            )
            .await
            .unwrap();
        assert_eq!(preview["sourceId"], native, "{preview}");
        assert!(peer.binding(task) == binding);

        let route = format!("/api/tasks/{task}");
        for action in ["archive", "restore"] {
            let result = peer
                .app
                .post(&format!("{route}/{action}"), json!({}))
                .await
                .unwrap();
            assert!(result.get("error").is_none(), "{result}");
        }

        let sent = peer
            .app
            .post(
                &format!("{route}/prompts"),
                json!({"prompt":"After remount"}),
            )
            .await
            .unwrap();
        assert!(sent["turnId"].is_string(), "{sent}");
        assert!(
            peer.requests()[before..]
                .iter()
                .any(|r| r["method"] == "session/resume" && r["sessionId"] == native)
        );
        peer.app
            .task(task)
            .wait_for(TurnState::Idle, Duration::from_secs(8))
            .await;

        let read = peer
            .signed_tool(task, "read_task_history", json!({"taskId":task, "limit":1}))
            .await;
        let history = Peer::call_tool(read).await;
        assert_eq!(history["source"]["taskId"], task);
        assert!(!history["turns"].as_array().unwrap().is_empty());
        let first = sent["turnId"].as_str().unwrap();
        let older = peer
            .app
            .get(&format!("{route}?cursor={first}"))
            .await
            .unwrap();
        assert_eq!(older["events"], json!([]), "{older}");

        let archived = peer
            .app
            .post(&format!("{route}/archive"), json!({}))
            .await
            .unwrap();
        assert!(archived.get("error").is_none(), "{archived}");
        let deleted = peer.app.delete(&route).await.unwrap();
        assert_eq!(deleted["taskId"], task, "{deleted}");
    }
}

#[tokio::test]
async fn a_different_session_or_log_cannot_be_restored_or_deleted() {
    use std::os::unix::fs::symlink;
    use uuid::Uuid;

    let peer = Peer::start("erase").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let route = format!("/api/tasks/{id}");
    let archived = peer
        .app
        .post(&format!("{route}/archive"), json!({}))
        .await
        .unwrap();
    assert!(archived.get("error").is_none(), "{archived}");

    let binding = peer.binding(id);
    let log = binding["log"].as_str().unwrap();
    let original: Value = serde_json::from_slice(&fs::read(log).unwrap()).unwrap();
    let other = peer.home.path().join("other.jsonl");
    let link = peer.home.path().join("link.jsonl");
    fs::copy(log, &other).unwrap();
    symlink(log, &link).unwrap();

    for (field, value) in [
        ("sessionId", json!(Uuid::now_v7())),
        ("path", json!(other)),
        ("path", json!(link)),
    ] {
        let mut reply = original.clone();
        reply["session"][field] = value;
        fs::write(log, reply.to_string()).unwrap();

        let restored = peer
            .app
            .post(&format!("{route}/restore"), json!({}))
            .await
            .unwrap();
        assert!(restored.get("error").is_some(), "{restored}");
        let deleted = peer.app.delete(&route).await.unwrap();
        assert!(deleted.get("error").is_some(), "{deleted}");
        assert_eq!(fs::read_to_string(log).unwrap(), reply.to_string());
        assert!(peer.binding(id) == binding);
    }
}

#[tokio::test]
async fn a_retry_only_removes_the_directory_recorded_when_deletion_started() {
    use std::path::Path;

    for already_moved in [false, true] {
        let mut peer = Peer::start("erase").await;
        let created = peer.create().await;
        let id = created["detail"]["taskId"].as_str().unwrap();
        let route = format!("/api/tasks/{id}");
        let archived = peer
            .app
            .post(&format!("{route}/archive"), json!({}))
            .await
            .unwrap();
        assert!(archived.get("error").is_none(), "{archived}");

        // Simulate interruption on either side of the move to quarantine.
        peer.app.stop_backend().await;
        let mut binding = peer.binding(id);
        binding["erasing"] = json!(true);
        let log = Path::new(binding["log"].as_str().unwrap());
        let dir = log.parent().unwrap();
        let parked = dir.with_file_name(format!(".caffold-erasing-{id}"));
        let remaining = if already_moved {
            fs::rename(dir, &parked).unwrap();
            parked.join("session.jsonl")
        } else {
            log.to_owned()
        };

        let mut mismatch = binding.clone();
        mismatch["directory"][0] = json!(binding["directory"][0].as_u64().unwrap() + 1);
        peer.write_binding(id, &mismatch);
        peer.app.spawn().await;
        let denied = peer.app.delete(&route).await.unwrap();
        assert!(denied.get("error").is_some(), "{denied}");
        assert!(remaining.is_file());
        assert!(peer.binding(id) == mismatch);

        peer.app.stop_backend().await;
        peer.write_binding(id, &binding);
        peer.app.spawn().await;
        let deleted = peer.app.delete(&route).await.unwrap();
        assert_eq!(deleted["taskId"], id, "{deleted}");
        assert!(!dir.exists());
        assert!(!parked.exists());
        assert!(!peer.binding_path(id).exists());
    }
}

#[tokio::test]
async fn questions_return_to_the_conversation_without_an_approval_card() {
    let peer = Peer::start("question").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let sent = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Ask me"}),
        )
        .await
        .unwrap();

    assert!(sent["turnId"].is_string(), "{sent}");
    let task = peer.app.task(id);
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
    let detail = task.detail().await;
    assert_eq!(detail["pendingApprovals"], json!([]));
    assert_eq!(
        peer.requests()
            .iter()
            .filter(|r| r["method"] == "userInput/clarify")
            .count(),
        1
    );
}

#[tokio::test]
async fn native_options_are_validated_before_session_creation() {
    let peer = Peer::start("catalog").await;
    let missing = peer
        .app
        .post(
            "/api/tasks",
            json!({
                "provider": "muse", "cwd": "notes", "titleSource": "Model", "model": "unknown"
            }),
        )
        .await
        .unwrap();

    assert_eq!(missing["error"]["code"], "unsupported_model", "{missing}");

    let effort=peer.app.post("/api/tasks",json!({
        "provider": "muse", "cwd": "notes", "titleSource": "Effort", "model": "test", "effort": "maximum"
    })).await.unwrap();
    assert_eq!(effort["error"]["code"], "unsupported_effort", "{effort}");

    let unsafe_profile=peer.app.post("/api/tasks",json!({
        "provider": "muse", "cwd": "notes", "titleSource": "Sandbox", "permissionMode": ":unrestricted"
    })).await.unwrap();

    assert!(unsafe_profile.get("error").is_some());
    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "session/start")
    );
}

#[tokio::test]
async fn a_reopened_session_keeps_its_tools_and_drops_the_first_prompt_naming_hint() {
    let mut peer = Peer::start("catalog").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let sent = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Name it"}),
        )
        .await
        .unwrap();

    assert!(sent["turnId"].is_string(), "{sent}");

    peer.app.replace().await;
    peer.app
        .task(id)
        .wait_for(TurnState::Idle, Duration::from_secs(8))
        .await;

    let requests = peer.requests();
    let start = requests
        .iter()
        .find(|r| r["method"] == "session/start")
        .unwrap();

    assert_eq!(start["naming"], true);
    let resume = requests
        .iter()
        .rev()
        .find(|r| r["method"] == "session/resume")
        .unwrap();

    assert_eq!(resume["naming"], false);

    peer.app.stop_backend().await;
    let path = peer
        .app
        .data_dir()
        .join("muse-bindings")
        .join(format!("{id}.json"));

    let mut binding: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    binding["endpoint"] = json!("http://localhost:9/api/muse/mcp");
    fs::write(&path, binding.to_string()).unwrap();
    peer.app.spawn().await;

    let refused = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Again"}),
        )
        .await
        .unwrap();

    assert!(refused.get("error").is_some());
    assert_eq!(
        peer.requests()
            .iter()
            .filter(|r| r["method"] == "turn/start")
            .count(),
        1
    );
}

#[tokio::test]
async fn a_different_session_in_the_receipt_is_never_adopted_or_released() {
    let peer = Peer::start("identityMismatch").await;
    let refused = peer.create().await;
    assert!(refused.get("error").is_some(), "{refused}");
    let requests = peer.requests();

    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "session/start")
            .count(),
        1
    );

    assert!(
        !requests
            .iter()
            .any(|r| r["method"] == "session/leave" || r["method"] == "session/resume")
    );
    let day = peer.home.path().join("muse/sessions/2026/12/12");

    assert_eq!(fs::read_dir(day).unwrap().count(), 1);
}

#[tokio::test]
async fn losing_the_creation_receipt_does_not_repeat_the_start() {
    let peer = Peer::start("creationLost").await;
    let refused = peer.create().await;
    assert!(refused.get("error").is_some(), "{refused}");
    let requests = peer.requests();

    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "session/start")
            .count(),
        1
    );

    assert!(!requests.iter().any(|r| r["method"] == "session/leave"));
}

#[tokio::test]
async fn a_gap_recovers_a_completed_turn_and_deduplicates_overlap_during_resume() {
    let peer = Peer::start("gap").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let sent = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Recover me"}),
        )
        .await
        .unwrap();

    assert!(sent["turnId"].is_string(), "{sent}");
    tokio::time::timeout(Duration::from_secs(8), async {
        while !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "session/resume")
        {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("resume after the missing event");

    let task = peer.app.task(id);
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
    let detail = task.detail().await;
    let events = detail["events"].as_array().unwrap();
    assert_eq!(
        events
            .iter()
            .filter(|e| e["type"] == "user_message" && e.to_string().contains("Recover me"))
            .count(),
        1,
        "{detail}"
    );

    assert_eq!(
        peer.requests()
            .iter()
            .filter(|r| r["method"] == "turn/start")
            .count(),
        1
    );
}

#[tokio::test]
async fn a_handoff_in_an_ordinary_directory_keeps_both_sessions_usable() {
    let peer = Peer::start("handoff").await;
    let source = peer.create().await;
    let id = source["detail"]["taskId"].as_str().unwrap();
    let sent = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Before handoff"}),
        )
        .await
        .unwrap();

    assert!(sent["turnId"].is_string(), "{sent}");
    peer.app
        .task(id)
        .wait_for(TurnState::Idle, Duration::from_secs(8))
        .await;

    let created = peer
        .app
        .post(
            &format!("/api/tasks/{id}/handoff"),
            json!({"provider": "muse", "permissionMode": ":ask-me"}),
        )
        .await
        .unwrap();

    let next = created["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{created}"));
    assert_ne!(id, next);
    assert_eq!(
        source["detail"]["task"]["cwd"],
        created["detail"]["task"]["cwd"]
    );

    let old = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Old owner"}),
        )
        .await
        .unwrap();

    assert!(old["turnId"].is_string(), "{old}");
    let previous = peer.app.task(id).detail().await;
    assert!(
        previous["events"].to_string().contains("Before handoff"),
        "{previous}"
    );

    let accepted = peer
        .app
        .post(
            &format!("/api/tasks/{next}/prompts"),
            json!({"prompt": "New owner"}),
        )
        .await
        .unwrap();

    assert!(accepted["turnId"].is_string(), "{accepted}");
}

#[tokio::test]
async fn an_external_preview_never_claims_the_source_or_accepts_a_different_session() {
    let peer = Peer::start("preview").await;
    let source = uuid::Uuid::now_v7().to_string();
    let request = json!({"provider": "muse", "sourceId": source});

    let missing = peer
        .app
        .post("/api/task-forks/preview", request.clone())
        .await
        .unwrap();

    assert_eq!(
        missing["error"]["code"], "task_fork_source_unresolved",
        "{missing}"
    );

    let path = peer.external_session(&source, "notLoaded");
    let preview = peer
        .app
        .post("/api/task-forks/preview", request.clone())
        .await
        .unwrap();

    assert_eq!(preview["displayName"], "CLI notes", "{preview}");
    assert_eq!(preview["status"]["type"], "notLoaded");
    assert_eq!(preview["canFork"], true);
    assert_eq!(preview["cwd"], "/other/folder");
    assert_eq!(
        preview["recentHistory"],
        json!([{"role": "user", "text": "From outside"}])
    );

    assert!(
        !peer
            .app
            .get("/api/tasks")
            .await
            .unwrap()
            .to_string()
            .contains(&source)
    );

    assert!(
        !peer
            .app
            .data_dir()
            .join("muse-bindings")
            .join(format!("{source}.json"))
            .exists()
    );

    let mut data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    data["session"]["sessionId"] = json!(uuid::Uuid::now_v7().to_string());
    fs::write(path, data.to_string()).unwrap();
    let different = peer
        .app
        .post("/api/task-forks/preview", request)
        .await
        .unwrap();

    assert!(different.get("error").is_some(), "{different}");
    assert!(
        peer.requests()
            .iter()
            .filter(|r| r["sessionId"] == source)
            .all(|r| r["method"] == "session/read")
    );
}

#[tokio::test]
async fn external_preview_reads_compacted_pages_only_to_the_original_cursor() {
    let peer = Peer::start("pagedPreview").await;
    let source = uuid::Uuid::now_v7().to_string();
    let log = peer.external_session(&source, "notLoaded");
    let mut record: Value = serde_json::from_slice(&fs::read(&log).unwrap()).unwrap();
    let item = record["history"]["items"][0].take();
    record["history"] = json!({"mode": "anchoredSnapshot"});
    record["pages"] = json!({
        "first": {
            "nextCursor": "next",
            "events": [
                {
                    "method": "item/completed",
                    "params": {"sessionId": source, "viewCursor": "input", "item": item}
                }
            ]
        },
        "next": {
            "events": [
                {
                    "method": "turn/completed",
                    "params": {
                        "sessionId": source,
                        "viewCursor": "saved",
                        "turnId": "turn1",
                        "terminal": "completed"
                    }
                },
                {"method": "view/gap", "params": {"sessionId": source, "viewCursor": "newer"}}
            ]
        }
    });
    fs::write(&log, record.to_string()).unwrap();

    let preview = peer
        .app
        .post(
            "/api/task-forks/preview",
            json!({"provider": "muse", "sourceId": source}),
        )
        .await
        .unwrap();

    assert_eq!(
        preview["recentHistory"],
        json!([{"role": "user", "text": "From outside"}]),
        "{preview}"
    );
    let calls = peer.requests();

    assert_eq!(
        calls
            .iter()
            .filter(|r| r["sessionId"] == source)
            .map(|r| r["method"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["session/read", "view/page", "view/page"]
    );
}

#[tokio::test]
async fn a_running_external_session_cannot_be_forked() {
    let peer = Peer::start("activeSource").await;
    let anchor = peer.create().await;
    let source = uuid::Uuid::now_v7().to_string();
    peer.external_session(&source, "running");
    let result = peer.app.post("/api/task-forks",json!({
        "provider": "muse", "sourceId": source, "sectionId": anchor["activeTopPlacement"]["section"]["id"]
    })).await.unwrap();

    assert_eq!(
        result["error"]["code"], "task_fork_source_not_idle",
        "{result}"
    );
    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "session/fork")
    );
}

#[tokio::test]
async fn an_unrelated_fork_receipt_cannot_authorize_adoption_or_deletion() {
    let peer = Peer::start("unrelatedFork").await;
    let anchor = peer.create().await;
    let source = uuid::Uuid::now_v7().to_string();
    let log = peer.external_session(&source, "notLoaded");
    let result = peer.app.post("/api/task-forks",json!({
        "provider": "muse", "sourceId": source, "sectionId": anchor["activeTopPlacement"]["section"]["id"]
    })).await.unwrap();

    assert!(
        result["error"]["message"]
            .as_str()
            .is_some_and(|m| m.contains("new child")),
        "{result}"
    );

    assert!(log.is_file());
    // The peer persisted an unknown third session. It belongs to neither Task.
    assert_eq!(
        fs::read_dir(log.parent().unwrap().parent().unwrap())
            .unwrap()
            .count(),
        3
    );

    assert_eq!(
        fs::read_dir(peer.app.data_dir().join("muse-bindings"))
            .unwrap()
            .count(),
        1
    );

    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "session/leave")
    );
}

#[tokio::test]
async fn an_external_fork_must_confirm_the_requested_permission_profile() {
    let peer = Peer::start("refusedProfile").await;
    let anchor = peer.create().await;
    let source = uuid::Uuid::now_v7().to_string();
    let log = peer.external_session(&source, "notLoaded");
    let original = fs::read(&log).unwrap();
    let result = peer.app.post("/api/task-forks",json!({
        "provider": "muse", "sourceId": source, "sectionId": anchor["activeTopPlacement"]["section"]["id"]
    })).await.unwrap();

    assert!(
        result["error"]["message"]
            .as_str()
            .is_some_and(|m| m.contains("permission profile")),
        "{result}"
    );

    assert_eq!(fs::read(&log).unwrap(), original);
    assert_eq!(
        fs::read_dir(log.parent().unwrap().parent().unwrap())
            .unwrap()
            .count(),
        2
    );

    assert_eq!(
        fs::read_dir(peer.app.data_dir().join("muse-bindings"))
            .unwrap()
            .count(),
        1
    );
}

#[tokio::test]
async fn a_changed_external_source_discards_the_unclaimed_child() {
    let peer = Peer::start("sourceChanged").await;
    let anchor = peer.create().await;
    let source = uuid::Uuid::now_v7().to_string();
    let log = peer.external_session(&source, "notLoaded");
    let result = peer.app.post("/api/task-forks",json!({
        "provider": "muse", "sourceId": source, "sectionId": anchor["activeTopPlacement"]["section"]["id"]
    })).await.unwrap();

    assert_eq!(
        result["error"]["code"], "task_fork_source_changed",
        "{result}"
    );
    assert!(log.is_file());
    assert_eq!(
        fs::read_dir(log.parent().unwrap().parent().unwrap())
            .unwrap()
            .count(),
        2
    );

    assert_eq!(
        fs::read_dir(peer.app.data_dir().join("muse-bindings"))
            .unwrap()
            .count(),
        1
    );
}

#[tokio::test]
async fn a_busy_external_fork_retries_only_its_release_and_binds_only_the_child() {
    let peer = Peer::start("busyFork").await;
    let anchor = peer.create().await;
    let source = uuid::Uuid::now_v7().to_string();
    let log = peer.external_session(&source, "notLoaded");
    let original = fs::read(&log).unwrap();
    let result = peer.app.post("/api/task-forks",json!({
        "provider": "muse", "sourceId": source, "sectionId": anchor["activeTopPlacement"]["section"]["id"]
    })).await.unwrap();

    let task = result["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{result}"));
    let bindings = peer.app.data_dir().join("muse-bindings");
    assert!(!bindings.join(format!("{source}.json")).exists());

    let child: Value =
        serde_json::from_slice(&fs::read(bindings.join(format!("{task}.json"))).unwrap()).unwrap();
    let native = child["nativeId"].as_str().unwrap();
    assert_ne!(native, source);

    let requests = peer.requests();
    let parent: Vec<_> = requests
        .iter()
        .filter(|r| r["sessionId"] == source)
        .collect();

    assert!(parent.iter().all(|r| r["tools"] == false));
    assert_eq!(
        parent
            .iter()
            .map(|r| r["method"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "session/read",
            "session/read",
            "session/fork",
            "session/read"
        ]
    );

    let releases: Vec<_> = requests
        .iter()
        .filter(|r| r["sessionId"] == native && r["method"] == "session/leave")
        .collect();
    assert_eq!(releases.len(), 3);
    assert_eq!(releases[0]["commandId"], releases[1]["commandId"]);
    assert_ne!(releases[1]["commandId"], releases[2]["commandId"]);

    let moved = requests
        .iter()
        .find(|r| r["sessionId"] == native && r["workspaceRoots"].is_array())
        .unwrap();

    assert_eq!(moved["tools"], true);
    assert_eq!(
        moved["workspaceRoots"],
        json!([
            peer.app
                .data_dir()
                .parent()
                .unwrap()
                .join("notes")
                .canonicalize()
                .unwrap(),
            peer.app.data_dir().join("previews").canonicalize().unwrap()
        ])
    );

    assert!(
        result["detail"]["events"]
            .to_string()
            .contains("From outside")
    );

    assert_eq!(fs::read(log).unwrap(), original);
}

#[tokio::test]
async fn the_native_id_of_a_relocated_fork_resolves_to_its_managed_directory() {
    let peer = Peer::start("managedFork").await;
    let anchor = peer.create().await;
    let parent = anchor["detail"]["taskId"].as_str().unwrap();
    let result = peer
        .app
        .post(&format!("/api/tasks/{parent}/fork"), json!({"cwd": ""}))
        .await
        .unwrap();

    let task = result["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{result}"));
    let binding: Value = serde_json::from_slice(
        &fs::read(
            peer.app
                .data_dir()
                .join("muse-bindings")
                .join(format!("{task}.json")),
        )
        .unwrap(),
    )
    .unwrap();

    let native = binding["nativeId"].as_str().unwrap();
    assert_ne!(native, task);

    let preview = peer
        .app
        .post(
            "/api/task-forks/preview",
            json!({"provider": "muse", "sourceId": native}),
        )
        .await
        .unwrap();

    assert_eq!(preview["sourceId"], native, "{preview}");
    let cwd = std::path::Path::new(preview["cwd"].as_str().unwrap())
        .canonicalize()
        .unwrap();
    assert_eq!(
        cwd,
        peer.app
            .data_dir()
            .parent()
            .unwrap()
            .canonicalize()
            .unwrap()
    );
}

#[tokio::test]
async fn a_failed_fork_discards_only_its_new_child_and_a_retry_has_its_own_binding() {
    let peer = Peer::start("forkFail").await;
    let original = peer.create().await;
    let id = original["detail"]["taskId"].as_str().unwrap();
    let request = json!({
        "provider": "muse",
        "sourceId": id,
        "sectionId": original["activeTopPlacement"]["section"]["id"]
    });

    let failed = peer
        .app
        .post("/api/task-forks", request.clone())
        .await
        .unwrap();

    assert!(failed.get("error").is_some(), "{failed}");
    let day = peer.home.path().join("muse/sessions/2026/12/12");
    assert!(day.join(id).join("session.jsonl").is_file());
    assert_eq!(fs::read_dir(&day).unwrap().count(), 1);
    let bindings = peer.app.data_dir().join("muse-bindings");

    assert_eq!(fs::read_dir(&bindings).unwrap().count(), 1);

    let created = peer.app.post("/api/task-forks", request).await.unwrap();
    let child = created["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{created}"));
    assert_ne!(child, id);
    assert!(bindings.join(format!("{child}.json")).is_file());
    assert_eq!(fs::read_dir(&day).unwrap().count(), 2);
    assert!(day.join(id).join("session.jsonl").is_file());
}

#[tokio::test]
async fn a_failed_absence_check_keeps_the_task_until_the_daemon_confirms_deletion() {
    let mut peer = Peer::start("verifyDelete").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let archived = peer
        .app
        .post(&format!("/api/tasks/{id}/archive"), json!({}))
        .await
        .unwrap();

    assert!(archived.get("error").is_none(), "{archived}");
    let path = peer
        .app
        .data_dir()
        .join("muse-bindings")
        .join(format!("{id}.json"));

    let refused = peer.app.delete(&format!("/api/tasks/{id}")).await.unwrap();
    assert!(refused.get("error").is_some(), "{refused}");
    let binding: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(binding["erasing"], true);
    assert!(!std::path::Path::new(binding["log"].as_str().unwrap()).exists());

    peer.app.replace().await;

    let finished = peer.app.delete(&format!("/api/tasks/{id}")).await.unwrap();
    assert_eq!(finished["taskId"], id, "{finished}");
    assert!(!path.exists());
}

#[tokio::test]
async fn a_committed_deletion_leaves_the_list_even_when_the_binding_cannot_be_unlinked() {
    use std::os::unix::fs::PermissionsExt;

    let mut peer = Peer::start("verifyDelete").await;
    let task = peer.create().await;
    let id = task["detail"]["taskId"].as_str().unwrap();
    let archived = peer
        .app
        .post(&format!("/api/tasks/{id}/archive"), json!({}))
        .await
        .unwrap();

    assert!(archived.get("error").is_none(), "{archived}");

    let first = peer.app.delete(&format!("/api/tasks/{id}")).await.unwrap();
    assert!(first.get("error").is_some(), "{first}");
    let before = peer.app.get("/api/tasks/archived").await.unwrap();
    assert!(before["tasks"].to_string().contains(id), "{before}");

    let directory = peer.app.data_dir().join("muse-bindings");
    let permissions = fs::metadata(&directory).unwrap().permissions();
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o555)).unwrap();
    let response = peer.app.delete(&format!("/api/tasks/{id}")).await;
    fs::set_permissions(&directory, permissions).unwrap();

    assert_eq!(response.unwrap()["taskId"], id);
    assert!(directory.join(format!("{id}.json")).is_file());
    let after = peer.app.get("/api/tasks/archived").await.unwrap();
    assert_eq!(after["tasks"], json!([]), "{after}");

    peer.app.replace().await;

    let restored = peer.app.get("/api/tasks/archived").await.unwrap();
    assert_eq!(restored["tasks"], json!([]), "{restored}");
}

#[tokio::test]
async fn an_unconfirmed_decision_waits_for_a_person_to_retry_the_same_pending_stage() {
    let peer = Peer::start("approval").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let task = peer.app.task(id);
    let sent = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "Ask before changes"}),
        )
        .await
        .unwrap();

    assert!(sent["turnId"].is_string(), "{sent}");
    let question = task.wait_for_a_question(Duration::from_secs(8)).await;

    let path = format!("/api/tasks/{id}/approvals/{question}");
    let lost = peer
        .app
        .post(&path, json!({"decision": "allow"}))
        .await
        .unwrap();

    assert!(lost.get("error").is_some(), "{lost}");
    tokio::time::timeout(Duration::from_secs(8), async {
        while !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "approval/listPending")
        {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("pending list on reconnect");

    let restored = task.wait_for_a_question(Duration::from_secs(8)).await;
    assert_eq!(restored, question);
    assert_eq!(
        task.detail().await["pendingApprovals"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    assert_eq!(
        peer.requests()
            .iter()
            .filter(|r| r["method"] == "approval/decide")
            .count(),
        1
    );

    let (first, second) = tokio::join!(
        peer.app.post(&path, json!({"decision": "allow"})),
        peer.app.post(&path, json!({"decision": "allow"}))
    );

    assert_ne!(
        first.unwrap().get("error").is_some(),
        second.unwrap().get("error").is_some()
    );
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;

    assert_eq!(
        peer.requests()
            .iter()
            .filter(|r| r["method"] == "approval/decide")
            .count(),
        2
    );

    assert!(
        task.detail().await["pendingApprovals"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn without_a_reviewer_the_permission_list_explains_why_caffold_cannot_decide() {
    let peer = Peer::start("catalog").await;
    let modes = peer
        .app
        .get("/api/agent/permissions?cwd=notes&provider=muse")
        .await
        .unwrap();

    let options = modes["options"]
        .as_array()
        .unwrap_or_else(|| panic!("{modes}"));
    let reviewed = options
        .iter()
        .find(|o| o["mode"] == "caffold:decides")
        .unwrap();

    assert_eq!(reviewed["allowed"], false);
    assert!(
        reviewed["unavailableReason"]
            .as_str()
            .is_some_and(|reason| !reason.is_empty())
    );

    assert!(
        options
            .iter()
            .any(|o| o["mode"] == ":ask-me" && o["allowed"] == true)
    );
}

#[tokio::test]
async fn a_context_report_replaces_the_meter_independently_of_spending() {
    let peer = Peer::start("context").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let task = peer.app.task(id);
    let path = format!("/api/tasks/{id}/prompts");

    let first = peer
        .app
        .post(&path, json!({"prompt": "report"}))
        .await
        .unwrap();

    assert!(first["turnId"].is_string(), "{first}");
    tokio::time::timeout(Duration::from_secs(6), async {
        while task.detail().await["context"].is_null() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("context with zero tokens");

    assert_eq!(
        task.detail().await["context"],
        json!({"usedTokens": 0, "windowTokens": 100000})
    );

    let second = peer
        .app
        .post(&path, json!({"prompt": "clear"}))
        .await
        .unwrap();

    assert!(second["turnId"].is_string(), "{second}");
    tokio::time::timeout(Duration::from_secs(6), async {
        while !task.detail().await["context"].is_null() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("a missing limit clears the previous meter");
}

#[tokio::test]
async fn prior_terminal_outcomes_and_context_survive_reopening_inline_history() {
    let mut peer = Peer::start("outcomes").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    peer.app.stop_backend().await;

    let path = peer
        .home
        .path()
        .join("muse/sessions/2026/12/12")
        .join(id)
        .join("session.jsonl");
    let mut data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    data["session"]["turnCount"] = json!(3);
    data["viewCursor"] = json!("end");
    data["history"]["items"] = json!([
        {
            "itemId": "1",
            "turnId": "a",
            "kind": "userMessage",
            "text": "first",
            "status": "completed",
            "revision": 1
        },
        {
            "itemId": "2",
            "turnId": "b",
            "kind": "userMessage",
            "text": "second",
            "status": "completed",
            "revision": 1
        },
        {
            "itemId": "3",
            "turnId": "c",
            "kind": "userMessage",
            "text": "third",
            "status": "completed",
            "revision": 1
        }
    ]);
    data["lastTurn"] = json!({"turnId": "c", "terminal": "completed"});
    data["pages"] = json!({
        "first": {
            "events": [
                {
                    "method": "item/completed",
                    "params": {
                        "sessionId": id,
                        "viewCursor": "1",
                        "item": data["history"]["items"][0]
                    }
                },
                {
                    "method": "turn/completed",
                    "params": {
                        "sessionId": id,
                        "viewCursor": "2",
                        "turnId": "a",
                        "terminal": "cancelled"
                    }
                },
                {
                    "method": "item/completed",
                    "params": {
                        "sessionId": id,
                        "viewCursor": "3",
                        "item": data["history"]["items"][1]
                    }
                },
                {
                    "method": "turn/completed",
                    "params": {
                        "sessionId": id,
                        "viewCursor": "4",
                        "turnId": "b",
                        "terminal": "failed",
                        "error": {"kind": "authRequired"}
                    }
                }
            ],
            "nextCursor": "again"
        },
        "again": {
            "events": [
                {
                    "method": "turn/completed",
                    "params": {
                        "sessionId": id,
                        "viewCursor": "4",
                        "turnId": "b",
                        "terminal": "failed",
                        "error": {"kind": "authRequired"}
                    }
                },
                {
                    "method": "item/completed",
                    "params": {
                        "sessionId": id,
                        "viewCursor": "5",
                        "item": data["history"]["items"][2]
                    }
                },
                {
                    "method": "session/contextUsage",
                    "params": {
                        "sessionId": id,
                        "viewCursor": "6",
                        "usedTokens": 3318,
                        "windowTokens": 200000
                    }
                },
                {
                    "method": "turn/completed",
                    "params": {
                        "sessionId": id,
                        "viewCursor": "end",
                        "turnId": "c",
                        "terminal": "completed"
                    }
                },
                {
                    "method": "session/contextUsage",
                    "params": {
                        "sessionId": id,
                        "viewCursor": "future",
                        "usedTokens": 999,
                        "windowTokens": 1000
                    }
                }
            ]
        }
    });
    fs::write(&path, data.to_string()).unwrap();
    peer.app.spawn().await;

    let task = peer.app.task(id);
    let detail = tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let detail = task.detail().await;
            if detail["syncState"] == "ready" && !detail["context"].is_null() {
                break detail;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("reopened meter and turn history");

    assert_eq!(
        detail["context"],
        json!({"usedTokens": 3318, "windowTokens": 200000})
    );

    let events = detail["events"].as_array().unwrap();
    let endings: Vec<_> = events
        .iter()
        .filter(|e| e["type"] == "turn_completed")
        .map(|e| (&e["payload"]["turnId"], &e["payload"]["status"]))
        .collect();

    assert_eq!(
        json!(endings),
        json!([["a", "interrupted"], ["b", "failed"], ["c", "completed"]])
    );

    let failures: Vec<_> = events
        .iter()
        .filter(|e| e["type"] == "agent_failure")
        .collect();

    assert_eq!(failures.len(), 1);
    assert_eq!(failures[0]["payload"]["turnId"], "b");
    assert_eq!(
        failures[0]["payload"]["text"],
        "Sign in with the Muse CLI on the server."
    );
}

#[tokio::test]
async fn the_command_dialog_reads_only_its_tasks_full_output_in_short_byte_ranges() {
    let peer = Peer::start("output").await;
    let source = peer.create().await;
    let id = source["detail"]["taskId"].as_str().unwrap();
    let sent = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "long output"}),
        )
        .await
        .unwrap();

    assert!(sent["turnId"].is_string(), "{sent}");
    let task = peer.app.task(id);
    task.wait_for(TurnState::Idle, Duration::from_secs(8)).await;
    let detail = task.detail().await;
    let command = detail["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["type"] == "command_execution")
        .expect("command in history");

    assert_eq!(command["payload"]["output"], "1234...tail");
    assert_eq!(command["payload"]["outputTruncated"], true);
    assert!(!command.to_string().contains("stored"));
    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "item/readOutput")
    );

    let other = peer.create().await;
    let other_id = other["detail"]["taskId"].as_str().unwrap();

    let command_output = |task: &str| {
        peer.app.request(
            reqwest::Method::GET,
            &format!("/api/tasks/{task}/commands/command/output"),
        )
    };

    let absent = command_output(other_id).send().await.unwrap();
    assert_eq!(absent.status(), 404);
    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "item/readOutput")
    );

    let response = command_output(id).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let expected = "1234한글 middle 🙂 tail";
    assert_eq!(response.content_length(), Some(expected.len() as u64));
    assert_eq!(response.text().await.unwrap(), expected);
    assert_eq!(
        peer.requests()
            .iter()
            .filter(|r| r["method"] == "item/readOutput")
            .count(),
        expected.len().div_ceil(5)
    );
}

#[tokio::test]
async fn a_background_workload_blocks_fork_and_archive_until_the_last_tool_finishes() {
    let mut peer = Peer::start("background").await;
    let created = peer.create().await;
    let id = created["detail"]["taskId"].as_str().unwrap();
    let sent = peer
        .app
        .post(
            &format!("/api/tasks/{id}/prompts"),
            json!({"prompt": "background"}),
        )
        .await
        .unwrap();

    assert!(sent["turnId"].is_string(), "{sent}");
    let task = peer.app.task(id);
    tokio::time::timeout(Duration::from_secs(6), async {
        while task.detail().await["task"]["backgroundWork"] != true {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("live background work");

    let busy = task.detail().await;
    assert_eq!(busy["task"]["threadStatus"]["type"], "idle");
    assert_eq!(busy["task"]["backgroundBlocksArchive"], true);
    let preview = peer
        .app
        .post(
            "/api/task-forks/preview",
            json!({"provider": "muse", "sourceId": id}),
        )
        .await
        .unwrap();

    assert_eq!(preview["backgroundWork"], true, "{preview}");
    assert_eq!(preview["canFork"], false);

    let fork = peer
        .app
        .post(&format!("/api/tasks/{id}/fork"), json!({"cwd": "notes"}))
        .await
        .unwrap();

    assert_eq!(fork["error"]["code"], "task_fork_source_not_idle");
    let archive = peer
        .app
        .post(&format!("/api/tasks/{id}/archive"), json!({}))
        .await
        .unwrap();

    assert_eq!(archive["error"]["code"], "task_active", "{archive}");
    assert!(
        !peer
            .requests()
            .iter()
            .any(|r| r["method"] == "session/fork" || r["method"] == "session/leave")
    );

    let previous = peer.requests().len();
    peer.app.replace().await;
    tokio::time::timeout(Duration::from_secs(8), async {
        while !peer
            .requests()
            .iter()
            .skip(previous)
            .any(|r| r["method"] == "session/resume")
        {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }

        while task.detail().await["task"]["backgroundWork"] != true {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("reattach without a viewer after restart");

    let path = peer
        .home
        .path()
        .join("muse/sessions/2026/12/12")
        .join(id)
        .join("session.jsonl");

    let mut data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    data["tasks"] = json!([
        {"executionMode": "foreground", "status": "inProgress"},
        {"executionMode": "future", "status": "inProgress"},
        {"executionMode": "background", "status": "future"}
    ]);
    let update = path.with_extension("tmp");
    fs::write(&update, data.to_string()).unwrap();
    fs::rename(update, path).unwrap();
    tokio::time::timeout(Duration::from_secs(6), async {
        while task.detail().await["task"]["backgroundWork"] != false {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("inventory observes completion without another notification");

    assert!(
        task.detail().await["task"]
            .get("backgroundBlocksArchive")
            .is_none()
    );

    let preview = peer
        .app
        .post(
            "/api/task-forks/preview",
            json!({"provider": "muse", "sourceId": id}),
        )
        .await
        .unwrap();

    assert_eq!(preview["backgroundWork"], false);
    assert_eq!(preview["canFork"], true);
    let archived = peer
        .app
        .post(&format!("/api/tasks/{id}/archive"), json!({}))
        .await
        .unwrap();

    assert!(archived.get("error").is_none(), "{archived}");
}
