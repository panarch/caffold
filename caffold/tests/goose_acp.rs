//! The shipped HTTP server and Runner against a scripted ACP executable.
//! The ignored compatibility test replaces only the executable and serves
//! deterministic Ollama responses over loopback. No API keys or paid requests.
mod support;
use reqwest::{Client, Method};
use serde_json::{Value, from_str, json};
use std::{fs, time::Duration};
use support::{Backend, Task, TurnState};

const FAKE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake-goose");
const WAIT: Duration = Duration::from_secs(20);

struct Peer {
    app: Backend,
    profile: tempfile::TempDir,
}

impl Peer {
    async fn start(cli: &str, ollama: &str) -> Self {
        let profile = tempfile::tempdir_in("/tmp").unwrap();
        let path = profile.path().to_str().unwrap();
        let app = Backend::start_with_environment(&[
            ("GOOSE_PATH_ROOT", path),
            ("HOME", path),
            ("XDG_DATA_HOME", path),
            (
                "CAFFOLD_MUSE_BIN",
                concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake-muse"),
            ),
            ("GOOSE_DISABLE_KEYRING", "1"),
            ("GOOSE_TELEMETRY_OFF", "1"),
            ("GOOSE_DISABLE_SESSION_NAMING", "true"),
            ("GOOSE_MODE", "approve"),
            ("GOOSE_PROVIDER", "ollama"),
            ("GOOSE_MODEL", "local-test"),
            ("OLLAMA_HOST", ollama),
            ("CAFFOLD_GOOSE_BIN", cli),
            (
                "CAFFOLD_CODEX_BIN",
                concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake-codex"),
            ),
        ])
        .await;
        Self { app, profile }
    }

    async fn create(&self) -> Task {
        let result = self
            .app
            .post(
                "/api/tasks",
                json!({"provider":"goose","cwd":"notes","titleSource":"Fixture"}),
            )
            .await
            .unwrap();
        self.app.task(
            result["detail"]["taskId"]
                .as_str()
                .unwrap_or_else(|| panic!("{result}")),
        )
    }

    fn db(&self) -> rusqlite::Connection {
        rusqlite::Connection::open(self.profile.path().join("data/sessions/sessions.db")).unwrap()
    }

    fn binding(&self, task: &Task) -> Value {
        let file = self
            .app
            .data_dir()
            .join("goose/bindings")
            .join(format!("{}.json", task.thread_id()));
        serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap()
    }

    fn native_name(&self, task: &Task) -> String {
        let binding = self.binding(task);
        self.db()
            .query_row(
                "SELECT name FROM sessions WHERE id=?1",
                [binding["nativeId"].as_str().unwrap()],
                |row| row.get(0),
            )
            .unwrap()
    }

    async fn rename(&self, task: &Task, name: &str) -> Value {
        self.tool(task, "rename_current_task", json!({"name":name}))
            .await
    }

    async fn tool(&self, task: &Task, name: &str, arguments: Value) -> Value {
        let binding = self.binding(task);
        let client = Client::new();
        let request = |id: u8, method: &str, params: Value| {
            client
                .post(self.app.url("/api/goose/mcp"))
                .header(
                    "x-caffold-mcp-binding",
                    binding["mcpBinding"].as_str().unwrap(),
                )
                .header("content-type", "application/json")
                .body(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string())
        };
        let init = request(1, "initialize", json!({"protocolVersion":"2025-06-18"}))
            .send()
            .await
            .unwrap();
        let result = request(2, "tools/call", json!({"name":name,"arguments":arguments}))
            .header("mcp-session-id", &init.headers()["mcp-session-id"])
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        serde_json::from_str(&result).unwrap()
    }

    async fn fork(&self, source: &Task) -> Value {
        std::fs::create_dir_all(self.app.data_dir().with_file_name("copy")).unwrap();
        self.app
            .post(
                &format!("/api/tasks/{}/fork", source.thread_id()),
                json!({"cwd":"copy"}),
            )
            .await
            .unwrap()
    }

    async fn models(&self, task: Option<&Task>) -> Value {
        let suffix = task
            .map(|t| format!("&taskId={}", t.thread_id()))
            .unwrap_or_default();
        self.app
            .get(&format!("/api/agent/models?provider=goose{suffix}"))
            .await
            .unwrap()
    }

    async fn efforts(&self, task: Option<&Task>, model: &str) -> Value {
        let mut request = self
            .app
            .request(Method::GET, "/api/agent/efforts")
            .query(&[("provider", "goose"), ("model", model)]);
        if let Some(task) = task {
            request = request.query(&[("taskId", task.thread_id())]);
        }

        let response = request.send().await.unwrap();
        from_str(&response.text().await.unwrap()).unwrap()
    }

    async fn prompt(&self, task: &Task, body: Value) -> Value {
        self.app
            .post(&format!("/api/tasks/{}/prompts", task.thread_id()), body)
            .await
            .unwrap()
    }
}

#[tokio::test]
async fn goose_catalog_only_admits_configured_native_providers_and_persists_one_choice() {
    let mut peer = Peer::start(FAKE, "").await;
    let first = peer.models(None).await;
    assert_eq!(
        first["models"][0]["model"], r#"["chatgpt_codex","test"]"#,
        "{first}"
    );
    let status = peer
        .app
        .post("/api/goose/refresh?force=true", json!({}))
        .await
        .unwrap();
    assert_eq!(status["providers"].as_array().unwrap().len(), 2);
    assert_eq!(status["providers"][0]["state"], "skipped");
    let key = &status["providers"][1]["models"][0]["key"];
    assert_eq!(key, r#"["openrouter","org/test"]"#);
    for id in ["codex-acp", "cursor-agent", "anonymous"] {
        let forbidden = json!([id, "excluded"]).to_string();
        let response = peer
            .app
            .post(
                "/api/goose/visibility",
                json!({"key":forbidden,"visible":true}),
            )
            .await
            .unwrap();
        assert!(response.get("error").is_some());
        let direct = peer
            .app
            .post(
                "/api/tasks",
                json!({"provider":"goose","cwd":"notes","model":forbidden}),
            )
            .await
            .unwrap();
        assert!(direct.get("error").is_some());
    }
    let change = peer
        .app
        .post("/api/goose/visibility", json!({"key":key,"visible":true}))
        .await
        .unwrap();
    assert_eq!(change["providers"][1]["models"][0]["visibility"], "shown");
    peer.app.replace().await;
    assert_eq!(
        peer.models(None).await["models"].as_array().unwrap().len(),
        2
    );
    assert!(!peer.app.data_dir().join("goose/bindings").exists());
}

#[tokio::test]
async fn goose_keeps_an_unlisted_default_when_its_isolated_probe_is_rejected() {
    let peer = Peer::start(FAKE, "").await;
    std::fs::write(peer.profile.path().join("unlisted-default"), "").unwrap();
    let selected = r#"["openrouter","org/test"]"#;
    peer.app
        .post(
            "/api/goose/visibility",
            json!({"key":selected,"visible":true}),
        )
        .await
        .unwrap();
    let menu = peer.models(None).await;
    let models = &menu["models"];
    assert_eq!(
        models[0]["model"], r#"["openrouter","org/unlisted"]"#,
        "{menu}"
    );
    assert_eq!(models[0]["isDefault"], true);
    assert_eq!(models[0]["effortStatus"], "deferred");
    assert_eq!(models[1]["model"], selected);
    assert_eq!(models[1]["effortStatus"], "deferred");

    let rejected = peer.efforts(None, r#"["openrouter","org/unlisted"]"#).await;
    assert!(rejected.get("error").is_some(), "{rejected}");
    assert_eq!(peer.models(None).await, menu);

    let levels = peer.efforts(None, selected).await;
    assert_eq!(levels["effortStatus"], "available");
    assert_eq!(levels["efforts"], json!(["off", "low", "high"]));
}

#[tokio::test]
async fn a_bot_stops_after_the_provider_changes_but_the_model_fails() {
    let peer = Peer::start(FAKE, "").await;
    let original = r#"["chatgpt_codex","test"]"#;
    let rejected = r#"["openrouter","org/slow"]"#;
    let valid = r#"["openrouter","org/test"]"#;

    for key in [rejected, valid] {
        let result = peer
            .app
            .post("/api/goose/visibility", json!({"key":key,"visible":true}))
            .await
            .unwrap();
        assert!(result.get("error").is_none(), "{result}");
    }

    let bot = peer
        .app
        .post(
            "/api/bots",
            json!({
                "workspaceName":"Research", "titleSource":"Check", "provider":"goose",
                "model":original, "permissionMode":"smart_approve"
            }),
        )
        .await
        .unwrap();

    let detail = &bot["detail"];
    let task = detail["taskId"].as_str().unwrap_or_else(|| panic!("{bot}"));
    let settings = format!("/api/tasks/{task}/settings");

    let select = |model: &str| {
        let body = json!({
            "bot": {
                "botId": detail["task"]["botId"],
                "workspaceId": bot["workspaceId"],
            },
            "change": {"model": model},
        });

        peer.app
            .request(Method::PATCH, &settings)
            .header("content-type", "application/json")
            .body(body.to_string())
    };

    let trace = peer.profile.path().join("trace-settings");
    fs::write(&trace, "").unwrap();

    let response = select(rejected).send().await.unwrap();
    assert!(!response.status().is_success());
    assert_eq!(
        fs::read_to_string(&trace).unwrap(),
        "provider openrouter\nmodel org/slow\n"
    );

    let stored = peer.app.get(&format!("/api/tasks/{task}")).await.unwrap();
    assert_eq!(stored["model"], original, "{stored}");

    let response = select(valid).send().await.unwrap();
    assert!(
        response.status().is_success(),
        "{}",
        response.text().await.unwrap()
    );

    let changed: Value = from_str(&response.text().await.unwrap()).unwrap();
    assert_eq!(changed["settings"]["model"], valid);
    assert_eq!(changed["settings"]["permissionMode"], "smart_approve");
    assert_eq!(
        peer.db()
            .query_row("SELECT count(*) FROM messages", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn a_model_only_change_uses_the_live_level_with_or_without_a_preview() {
    let peer = Peer::start(FAKE, "").await;
    let model = r#"["openrouter","org/test"]"#;
    peer.app
        .post("/api/goose/visibility", json!({"key":model,"visible":true}))
        .await
        .unwrap();

    for preview in [false, true] {
        let task = peer.create().await;
        if preview {
            assert_eq!(peer.efforts(None, model).await["defaultEffort"], "low");
        }

        let response = peer
            .app
            .request(
                Method::PATCH,
                &format!("/api/tasks/{}/settings", task.thread_id()),
            )
            .header("content-type", "application/json")
            .body(json!({"change":{"model": model}}).to_string())
            .send()
            .await
            .unwrap();
        let changed: Value = from_str(&response.text().await.unwrap()).unwrap();

        assert_eq!(changed["settings"]["model"], model, "{changed}");
        assert_eq!(changed["settings"]["effort"], "off", "{changed}");
        assert_eq!(
            peer.efforts(Some(&task), model).await["defaultEffort"],
            "off"
        );
    }
}

#[tokio::test]
async fn goose_offers_model_specific_efforts_before_sending_and_preserves_the_live_choice() {
    let peer = Peer::start(FAKE, "").await;
    let selected = r#"["openrouter","org/test"]"#;
    for key in [selected, r#"["openrouter","org/slow"]"#] {
        peer.app
            .post("/api/goose/visibility", json!({"key":key,"visible":true}))
            .await
            .unwrap();
    }
    let initial = peer.models(None).await;
    for model in initial["models"].as_array().unwrap() {
        assert_eq!(model["effortStatus"], "deferred", "{initial}");
    }

    let levels = peer.efforts(None, selected).await;
    assert_eq!(levels["efforts"], json!(["off", "low", "high"]));
    assert_eq!(levels["defaultEffort"], "low");

    let cached = peer.models(None).await;
    assert_eq!(cached["models"][0]["effortStatus"], "deferred");
    assert_eq!(cached["models"][1]["effortStatus"], "available");
    assert_eq!(cached["models"][2]["effortStatus"], "deferred");

    let fixed = peer.efforts(None, r#"["chatgpt_codex","test"]"#).await;
    assert_eq!(fixed["effortStatus"], "unsupported");
    assert_eq!(fixed["efforts"], json!([]));

    let before = peer.models(None).await;
    assert_eq!(before["models"][0]["effortStatus"], "unsupported");
    assert_eq!(
        peer.db()
            .query_row("SELECT count(*) FROM sessions", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let task = peer.create().await;
    assert_eq!(peer.models(Some(&task)).await, before);
    let response = peer
        .prompt(
            &task,
            json!({"prompt":"switch","model":selected,"effort":"high"}),
        )
        .await;
    assert!(response.get("turnId").is_some(), "{response}");
    task.wait_for(TurnState::Idle, WAIT).await;
    assert_eq!(
        peer.models(Some(&task)).await["models"][1]["defaultEffort"],
        "high"
    );
    assert_eq!(peer.models(None).await, before);
    std::fs::write(peer.profile.path().join("effort"), "off").unwrap();
    peer.app
        .post("/api/goose/refresh?force=true", json!({}))
        .await
        .unwrap();
    assert_eq!(
        peer.models(None).await["models"][1]["effortStatus"],
        "deferred"
    );
    assert_eq!(peer.efforts(None, selected).await["defaultEffort"], "off");
    assert_eq!(
        peer.models(Some(&task)).await["models"][1]["defaultEffort"],
        "high"
    );
}

#[tokio::test]
async fn a_hidden_or_mismatched_pair_cannot_lend_its_levels_to_the_picker() {
    let peer = Peer::start(FAKE, "").await;
    let hidden = r#"["openrouter","org/test"]"#;
    let wrong = r#"["openrouter","org/slow"]"#;

    for key in [hidden, "invalid", r#"["openrouter","missing"]"#, ""] {
        let result = peer.efforts(None, key).await;
        assert!(result.get("error").is_some(), "{result}");
    }

    peer.app
        .post("/api/goose/visibility", json!({"key":wrong,"visible":true}))
        .await
        .unwrap();
    let mismatch = peer.efforts(None, wrong).await;
    assert!(mismatch.get("error").is_some(), "{mismatch}");
    assert_eq!(
        peer.models(None).await["models"][1]["effortStatus"],
        "deferred"
    );
}

#[tokio::test]
async fn mcp_resolves_the_requested_pair_and_keeps_the_catalog_on_failure() {
    let peer = Peer::start(FAKE, "").await;
    let task = peer.create().await;
    let valid = r#"["openrouter","org/test"]"#;
    let wrong = r#"["openrouter","org/slow"]"#;
    for key in [valid, wrong] {
        peer.app
            .post("/api/goose/visibility", json!({"key":key,"visible":true}))
            .await
            .unwrap();
    }

    for key in [wrong, valid] {
        let response = peer
            .tool(
                &task,
                "list_agent_options",
                json!({"provider":"goose","model":key}),
            )
            .await;
        assert_eq!(response["result"]["isError"], false, "{response}");
        let answer: Value =
            from_str(response["result"]["content"][0]["text"].as_str().unwrap()).unwrap();

        assert_eq!(answer["models"][2]["effortStatus"], "deferred");
        if key == wrong {
            assert!(answer["effortsUnavailable"].is_string(), "{answer}");
            assert_eq!(answer["models"][1]["effortStatus"], "deferred");
        } else {
            assert!(answer.get("effortsUnavailable").is_none(), "{answer}");
            assert_eq!(answer["models"][1]["effortStatus"], "available");
            assert_eq!(
                answer["models"][1]["efforts"],
                json!(["off", "low", "high"])
            );
        }
    }
}

#[tokio::test]
async fn goose_names_the_bound_session_and_preserves_the_name_across_caffold_archive() {
    let peer = Peer::start(FAKE, "").await;
    let task = peer.create().await;
    assert_eq!(peer.native_name(&task), "[REQ] Fixture");
    let result = peer.rename(&task, "  Goose 이름  ").await;
    assert_eq!(result["result"]["isError"], false, "{result}");
    assert_eq!(peer.native_name(&task), "Goose 이름");
    assert_eq!(task.detail().await["task"]["title"], "Goose 이름");

    for action in ["archive", "restore"] {
        let path = format!("/api/tasks/{}/{action}", task.thread_id());
        let result = peer.app.post(&path, json!({})).await.unwrap();
        assert!(result.get("error").is_none(), "{result}");
        assert_eq!(peer.native_name(&task), "Goose 이름");
    }
    task.wait_for(TurnState::Idle, WAIT).await;
    let restored = task.detail().await;
    assert_eq!(restored["task"]["title"], "Goose 이름", "{restored}");
    assert_eq!(restored["commands"], json!([]));
}

#[tokio::test]
async fn goose_rename_rejection_cleans_up_only_unclaimed_sessions() {
    let peer = Peer::start(FAKE, "").await;
    let original = peer.create().await;
    peer.prompt(&original, json!({"prompt":"seed"})).await;
    original.wait_for(TurnState::Idle, WAIT).await;
    std::fs::write(peer.profile.path().join("reject-rename"), "").unwrap();
    let result = peer.rename(&original, "Rejected").await;
    assert_eq!(result["result"]["isError"], true, "{result}");
    assert!(
        result
            .to_string()
            .contains("Goose rejected the session name.")
    );
    assert!(!result.to_string().contains("private rename details"));
    let creation = peer
        .app
        .post(
            "/api/tasks",
            json!({"provider":"goose","cwd":"notes","titleSource":"Rejected"}),
        )
        .await
        .unwrap();
    assert!(creation.get("error").is_some(), "{creation}");
    let fork = peer.fork(&original).await;
    assert!(fork.get("error").is_some(), "{fork}");
    assert_eq!(
        peer.db()
            .query_row("SELECT count(*) FROM sessions", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        std::fs::read_dir(peer.app.data_dir().join("goose/bindings"))
            .unwrap()
            .count(),
        1
    );
    assert_eq!(peer.native_name(&original), "[REQ] Fixture");
    assert_eq!(original.detail().await["task"]["title"], "[REQ] Fixture");
}

#[tokio::test]
async fn goose_refuses_to_rename_a_session_whose_id_has_been_reused() {
    let peer = Peer::start(FAKE, "").await;
    let task = peer.create().await;
    peer.db()
        .execute("UPDATE session_tags SET value='foreign'", [])
        .unwrap();
    let result = peer.rename(&task, "Wrong session").await;
    assert_eq!(result["result"]["isError"], true, "{result}");
    assert_eq!(peer.native_name(&task), "[REQ] Fixture");
}

#[tokio::test]
async fn goose_commands_follow_one_child_through_reconnect_and_refresh_on_load() {
    let mut peer = Peer::start(FAKE, "").await;
    let task = peer.create().await;
    let other = peer.create().await;
    let initial = json!([
        {"name":"status","description":"Check status","argumentHint":null},
        {"name":"notes","description":"Workspace skill","argumentHint":"file"}
    ]);
    assert_eq!(task.detail().await["commands"], initial);
    peer.prompt(&task, json!({"prompt":"/skills"})).await;
    task.wait_for(TurnState::Idle, WAIT).await;
    let updated = json!([{"name":"review","description":"Review","argumentHint":null}]);
    assert_eq!(task.detail().await["commands"], updated);
    assert_eq!(other.detail().await["commands"], initial);

    peer.app.replace().await;
    task.wait_for(TurnState::Idle, WAIT).await;
    assert_eq!(task.detail().await["commands"], updated);
    peer.prompt(&task, json!({"prompt":"/empty"})).await;
    task.wait_for(TurnState::Idle, WAIT).await;
    assert_eq!(task.detail().await["commands"], json!([]));

    peer.app
        .post("/api/goose/restart", json!({}))
        .await
        .unwrap();
    other.wait_for(TurnState::Idle, WAIT).await;
    assert_eq!(other.detail().await["commands"], json!([]));
    peer.prompt(&other, json!({"prompt":"/status"})).await;
    other.wait_for(TurnState::Idle, WAIT).await;
    assert_eq!(other.detail().await["commands"], initial);
}

#[tokio::test]
async fn goose_compaction_is_one_live_event_and_is_not_inferred_from_a_saved_prompt() {
    let peer = Peer::start(FAKE, "").await;
    let task = peer.create().await;
    peer.prompt(&task, json!({"prompt":"/compact"})).await;
    task.wait_for(TurnState::Idle, WAIT).await;
    let live = task.detail().await;
    let events = live["events"].as_array().unwrap();
    let compacted = events
        .iter()
        .filter(|e| e["type"] == "context_compaction")
        .collect::<Vec<_>>();
    assert_eq!(compacted.len(), 1, "{live}");
    assert_eq!(compacted[0]["payload"]["status"], "completed");
    assert!(
        events
            .iter()
            .any(|e| e["type"] == "assistant_message" && e["payload"]["text"] == "fixture reply")
    );

    peer.app
        .post("/api/goose/restart", json!({}))
        .await
        .unwrap();
    task.wait_for(TurnState::Idle, WAIT).await;
    let restored = task.detail().await;
    assert!(restored["events"].to_string().contains("/compact"));
    assert!(
        !restored["events"]
            .to_string()
            .contains("context_compaction")
    );
}

#[tokio::test]
async fn goose_offers_native_permissions_before_creating_a_session_and_applies_the_choice() {
    let peer = Peer::start(FAKE, "").await;
    let url = "/api/agent/permissions?provider=goose&cwd=notes";
    let initial = peer.app.get(url).await.unwrap();
    assert_eq!(initial["defaultMode"], "smart_approve");
    let options = initial["options"].as_array().unwrap();
    assert_eq!(
        options
            .iter()
            .map(|o| o["mode"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["caffold:decides", "auto", "approve", "smart_approve"]
    );
    assert_eq!(options[1]["dangerous"], true);
    assert_eq!(options[2]["label"], "Ask each time");
    assert_eq!(options[2]["description"], "Ask before every tool call");
    assert_eq!(
        peer.db()
            .query_row("SELECT count(*) FROM sessions", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );

    let started = peer
        .app
        .post(
            "/api/tasks",
            json!({
                "provider":"goose", "cwd":"notes", "permissionMode":"approve"
            }),
        )
        .await
        .unwrap();
    let task = started["detail"]["taskId"].as_str().unwrap();
    let active = peer.app.get(&format!("{url}&taskId={task}")).await.unwrap();
    assert_eq!(active["defaultMode"], "approve", "{active}");
    assert_eq!(
        active["options"][0], options[2],
        "keep the live session's order"
    );
    assert_eq!(peer.app.get(url).await.unwrap(), initial);
}

#[tokio::test]
async fn goose_switches_in_place_while_other_tasks_keep_their_settings() {
    let peer = Peer::start(FAKE, "").await;
    let a = peer.create().await;
    let b = peer.create().await;
    let changed = r#"["openrouter","org/test"]"#;
    let message =
        json!({"prompt":"same","model":changed,"effort":"high","permissionMode":"approve"});
    let response = peer.prompt(&a, message.clone()).await;
    assert!(response.get("turnId").is_some(), "{response}");
    a.wait_for(TurnState::Idle, WAIT).await;
    let mine = peer.models(Some(&a)).await;
    assert_eq!(mine["models"][1]["model"], changed, "{mine}");
    assert_eq!(mine["models"][1]["efforts"], json!(["off", "low", "high"]));
    assert_eq!(
        peer.models(Some(&b)).await["models"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        peer.models(None).await["models"].as_array().unwrap().len(),
        1
    );
    let modes = format!(
        "/api/agent/permissions?provider=goose&cwd=notes&taskId={}",
        a.thread_id()
    );
    let live = peer.app.get(&modes).await.unwrap();
    assert_eq!(live["defaultMode"], "approve", "{live}");
    assert!(
        live["options"]
            .as_array()
            .unwrap()
            .iter()
            .any(|o| o["mode"] == "auto")
    );
    let failed = peer
        .prompt(
            &a,
            json!({"prompt":"do not deliver","model":r#"["openrouter","org/slow"]"#}),
        )
        .await;
    assert!(failed.get("error").is_some(), "{failed}");
    assert!(!failed.to_string().contains("private upstream details"));
    let again = peer.prompt(&a, message).await;
    assert!(again.get("turnId").is_some(), "{again}");
    a.wait_for(TurnState::Idle, WAIT).await;
    peer.app
        .post("/api/goose/restart", json!({}))
        .await
        .unwrap();
    let cold = a.detail().await;
    assert_eq!(cold["model"], changed);
    assert_eq!(cold["reasoningEffort"], "high", "{cold}");
    let stopped = peer.efforts(Some(&a), changed).await;
    assert_eq!(stopped["defaultEffort"], "high", "{stopped}");
    assert!(peer.efforts(Some(&b), changed).await.get("error").is_some());
    assert_eq!(
        peer.models(Some(&a)).await["models"][1]["defaultEffort"],
        "high"
    );
    let saved = peer.app.get(&modes).await.unwrap();
    assert_eq!(saved["defaultMode"], "approve", "{saved}");
    assert_eq!(saved["options"][1]["mode"], "auto");
    assert_eq!(saved["options"][3]["mode"], "smart_approve");
    let events = cold["events"].to_string();
    assert!(!events.contains("hidden context") && !events.contains("do not deliver"));
    assert_eq!(events.matches("fixture reply").count(), 2, "{events}");
    let restored = peer
        .prompt(&a, json!({"prompt":"loaded","model":changed}))
        .await;
    assert!(restored.get("turnId").is_some(), "{restored}");
    a.wait_for(TurnState::Idle, WAIT).await;
    let original = peer
        .prompt(
            &a,
            json!({"prompt":"back","model":r#"["chatgpt_codex","test"]"#}),
        )
        .await;
    assert!(original.get("turnId").is_some(), "{original}");
    a.wait_for(TurnState::Idle, WAIT).await;
    assert_eq!(
        peer.models(Some(&a)).await["models"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn goose_handoff_candidates_offer_their_own_models_and_permissions() {
    use std::os::unix::net::UnixListener;

    let peer = Peer::start(FAKE, "").await;
    let socket = peer
        .profile
        .path()
        .join("muse/session-server/session-server.sock");
    std::fs::create_dir_all(socket.parent().unwrap()).unwrap();
    let _listener = UnixListener::bind(socket).unwrap();
    let source = peer.create().await;
    let mut id = source.thread_id().to_owned();

    for (provider, model, mode) in [
        ("muse", "test", ":ask-me"),
        ("goose", r#"["chatgpt_codex","test"]"#, "smart_approve"),
    ] {
        for endpoint in ["models", "permissions"] {
            let url = format!("/api/agent/{endpoint}?provider={provider}");
            let ordinary = peer.app.get(&url).await.unwrap();
            let candidate = peer.app.get(&format!("{url}&taskId={id}")).await.unwrap();
            assert_eq!(candidate, ordinary, "{url}");
            if endpoint == "models" {
                assert_eq!(candidate["models"][0]["model"], model, "{candidate}");
            } else {
                assert_eq!(candidate["defaultMode"], mode, "{candidate}");
            }
        }

        let reply = peer
            .app
            .post(
                &format!("/api/tasks/{id}/handoff"),
                json!({"provider":provider,"model":model,"permissionMode":mode}),
            )
            .await
            .unwrap();
        let next = &reply["detail"];
        assert_eq!(next["provider"], provider, "{reply}");
        assert_ne!(next["taskId"], id);
        id = next["taskId"].as_str().unwrap().to_owned();
    }
}

#[tokio::test]
async fn goose_requires_a_valid_new_choice_to_resume_without_the_old_provider() {
    let peer = Peer::start(FAKE, "").await;
    let task = peer.create().await;
    let new = r#"["openrouter","org/test"]"#;
    peer.app
        .post("/api/goose/visibility", json!({"key":new, "visible":true}))
        .await
        .unwrap();
    peer.app
        .post("/api/goose/restart", json!({}))
        .await
        .unwrap();
    std::fs::write(peer.profile.path().join("remove-default"), "").unwrap();
    let refresh = peer
        .app
        .post("/api/goose/refresh?force=true", json!({}))
        .await
        .unwrap();
    assert_eq!(
        refresh["providers"].as_array().unwrap().len(),
        1,
        "{refresh}"
    );

    let previous = r#"["chatgpt_codex","test"]"#;
    assert_eq!(task.detail().await["model"], previous);
    let offered = peer.models(Some(&task)).await;
    let current = offered["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["model"] == previous)
        .unwrap();
    assert!(
        current["displayName"]
            .as_str()
            .unwrap()
            .contains("unavailable")
    );
    assert_eq!(current["effortStatus"], "deferred");
    assert!(
        peer.efforts(Some(&task), previous)
            .await
            .get("error")
            .is_some()
    );

    let refused = peer
        .prompt(&task, json!({"prompt":"unchanged","model":previous}))
        .await;
    assert!(refused.get("error").is_some(), "{refused}");
    let rejected = peer.prompt(&task, json!({"prompt":"no fallback"})).await;
    assert!(rejected.get("error").is_some(), "{rejected}");
    assert_eq!(task.detail().await["model"], previous);
    let accepted = peer
        .prompt(&task, json!({"prompt":"explicit","model":new}))
        .await;
    assert!(accepted.get("turnId").is_some(), "{accepted}");
    task.wait_for(TurnState::Idle, WAIT).await;
    let detail = task.detail().await;
    assert_eq!(detail["model"], new);
    assert!(!detail["events"].to_string().contains("no fallback"));
    assert_eq!(
        detail["events"]
            .to_string()
            .matches("fixture reply")
            .count(),
        1
    );
}

#[tokio::test]
async fn goose_resumes_the_same_writer_and_steers_only_its_running_turn() {
    let mut peer = Peer::start(FAKE, "").await;
    let a = peer.create().await;
    let waiting = peer.prompt(&a, json!({"prompt":"wait"})).await;
    assert!(waiting.get("turnId").is_some(), "{waiting}");
    a.wait_for(TurnState::Running, WAIT).await;
    peer.app.replace().await;
    a.wait_for(TurnState::Running, WAIT).await;
    let steer = peer.prompt(&a, json!({"prompt":"extra"})).await;
    assert_eq!(steer["steered"], true, "{steer}");
    peer.app
        .post(
            &format!("/api/tasks/{}/interrupt", a.thread_id()),
            json!({}),
        )
        .await
        .unwrap();
    a.wait_for(TurnState::Idle, WAIT).await;
    let detail = a.detail().await;
    assert_eq!(detail["task"]["latestTurnStatus"], "interrupted");
    let events = detail["events"].as_array().unwrap();
    assert_eq!(
        events
            .iter()
            .filter(|e| e["type"] == "user_message")
            .count(),
        2
    );
    assert_eq!(
        events
            .iter()
            .filter(|e| e["type"] == "turn_started")
            .count(),
        1
    );
}

#[tokio::test]
async fn goose_restores_one_question_and_answers_only_with_the_advertised_one_time_option() {
    let mut peer = Peer::start(FAKE, "").await;
    let task = peer.create().await;
    for action in ["allow", "deny"] {
        let response = peer
            .prompt(&task, json!({"prompt":"ask","permissionMode":"approve"}))
            .await;
        assert!(response.get("turnId").is_some(), "{response}");
        let question = task.wait_for_a_question(WAIT).await;
        if action == "allow" {
            peer.app.replace().await;
            assert_eq!(task.wait_for_a_question(WAIT).await, question);
        }
        task.answer(&question, action).await;
        task.wait_for(TurnState::Idle, WAIT).await;
        let late = peer
            .app
            .post(
                &format!("/api/tasks/{}/approvals/{question}", task.thread_id()),
                json!({"decision":"allow"}),
            )
            .await
            .unwrap();
        assert_eq!(late["error"]["code"], "approval_not_found");
    }
    assert_eq!(
        std::fs::read_to_string(peer.profile.path().join("decisions")).unwrap(),
        "yes-once\nno-once\n"
    );
}

#[tokio::test]
async fn goose_forks_an_idle_task_into_an_independent_session_and_restores_its_options() {
    let mut peer = Peer::start(FAKE, "").await;
    let source = peer.create().await;
    let model = r#"["openrouter","org/test"]"#;
    let started = peer
        .prompt(
            &source,
            json!({
                "prompt":"inherited", "model":model, "effort":"high","permissionMode":"approve"
            }),
        )
        .await;
    assert!(started.get("turnId").is_some(), "{started}");
    source.wait_for(TurnState::Idle, WAIT).await;

    let created = peer.fork(&source).await;
    let detail = &created["detail"];
    assert_eq!(detail["provider"], "goose", "{created}");
    assert_eq!(detail["task"]["cwdPath"], "copy");
    assert_eq!(detail["model"], model);
    assert_eq!(detail["reasoningEffort"], "high");
    assert_eq!(detail["permissionMode"], "approve");
    let history = detail["events"].to_string();
    assert!(history.contains("inherited") && history.contains("fixture reply"));
    assert!(!history.contains("hidden context"));
    let child = peer.app.task(detail["taskId"].as_str().unwrap());
    assert_ne!(child.thread_id(), source.thread_id());
    assert_eq!(peer.native_name(&source), "[REQ] Fixture");
    assert_eq!(peer.native_name(&child), "Fork of [REQ] Fixture");
    assert_eq!(child.detail().await["commands"][1]["name"], "copy");
    assert_eq!(source.detail().await["commands"][1]["name"], "notes");

    peer.app.replace().await;
    child.wait_for(TurnState::Idle, WAIT).await;
    assert_eq!(child.detail().await["model"], model);
    let reply = peer.prompt(&child, json!({"prompt":"child only"})).await;
    assert!(reply.get("turnId").is_some(), "{reply}");
    child.wait_for(TurnState::Idle, WAIT).await;
    let history = child.detail().await["events"].to_string();
    assert!(history.contains("child only") && history.contains("inherited"));
    assert!(
        !source.detail().await["events"]
            .to_string()
            .contains("child only")
    );

    let path = format!("/api/tasks/{}", child.thread_id());
    peer.app
        .post(&format!("{path}/archive"), json!({}))
        .await
        .unwrap();
    let db = peer.db();
    let tampered = db.execute(
        "UPDATE sessions SET extension_data='{}' WHERE id NOT IN (SELECT session_id FROM session_tags)",
        [],
    ).unwrap();
    assert_eq!(tampered, 1);
    let rejected = peer.app.delete(&path).await.unwrap();
    assert!(rejected.get("error").is_some(), "{rejected}");
    assert_eq!(
        db.query_row("SELECT count(*) FROM sessions", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
}

#[tokio::test]
async fn goose_previews_native_history_without_loading_it_and_respects_the_managed_writer() {
    let peer = Peer::start(FAKE, "").await;
    let source = peer.create().await;
    let db = peer.db();
    let native: String = db
        .query_row("SELECT id FROM sessions", [], |r| r.get(0))
        .unwrap();
    let preview = "/api/task-forks/preview";
    let managed = json!({"provider":"goose","sourceId":native});
    let invalid = peer
        .app
        .post(preview, json!({"provider":"goose","sourceId":"../other"}))
        .await
        .unwrap();
    assert_eq!(invalid["error"]["code"], "task_fork_source_id_invalid");
    let missing = peer
        .app
        .post(preview, json!({"provider":"goose","sourceId":"missing"}))
        .await
        .unwrap();
    assert_eq!(missing["error"]["code"], "task_fork_source_unresolved");

    // A closed, empty Task also has a native record, even though Goose omits
    // empty sessions from its list. Forking must not reopen the source.
    let restarted = peer
        .app
        .post("/api/goose/restart", json!({}))
        .await
        .unwrap();
    assert!(restarted.get("error").is_none(), "{restarted}");
    let anchor = peer.fork(&source).await;
    let section = &anchor["activeTopPlacement"]["section"]["id"];
    assert!(section.is_string(), "{anchor}");
    peer.prompt(&source, json!({"prompt":"wait"})).await;
    source.wait_for(TurnState::Running, WAIT).await;
    let active = peer.app.post(preview, managed).await.unwrap();
    assert_eq!(active["canFork"], false, "{active}");
    assert_eq!(
        peer.fork(&source).await["error"]["code"],
        "task_fork_source_not_idle"
    );

    db.execute(
        "INSERT INTO sessions (id, name, working_dir, provider_name, model_config_json, goose_mode)
        SELECT 'ses_external-1', 'External', '/external', provider_name, model_config_json, goose_mode
        FROM sessions WHERE id=?1",
        [&native],
    ).unwrap();
    db.execute(
        "INSERT INTO messages(session_id,role,created_timestamp,metadata_json,content_json)
        VALUES('ses_external-1','user',1,?1,?2)",
        [
            json!({"userVisible":true}).to_string(),
            json!([{"type":"text","text":"saved prompt"}]).to_string(),
        ],
    )
    .unwrap();
    let request = json!({"provider":"goose","sourceId":"ses_external-1","sectionId":section});
    let external = peer.app.post(preview, request.clone()).await.unwrap();
    assert_eq!(external["canFork"], true, "{external}");
    assert_eq!(external["status"]["type"], "notLoaded", "{external}");
    assert!(
        external["recentHistory"]
            .to_string()
            .contains("saved prompt")
    );
    let response = peer
        .app
        .post("/api/task-forks", request.clone())
        .await
        .unwrap();
    assert_eq!(
        response["activeTopPlacement"]["section"]["id"], *section,
        "{response}"
    );
    assert!(
        response["detail"]["events"]
            .to_string()
            .contains("saved prompt")
    );
    let unchanged: String = db
        .query_row(
            "SELECT extension_data FROM sessions WHERE id='ses_external-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(unchanged, "{}");

    db.execute(
        "UPDATE sessions SET provider_name='codex-acp' WHERE id='ses_external-1'",
        [],
    )
    .unwrap();
    let denied = peer.app.post("/api/task-forks", request).await.unwrap();
    assert!(denied.get("error").is_some(), "{denied}");
    assert_eq!(
        db.query_row("SELECT count(*) FROM sessions", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        4
    );
}

#[tokio::test]
async fn goose_fork_rejects_foreign_ids_and_cleans_up_only_verified_children() {
    let peer = Peer::start(FAKE, "").await;
    let source = peer.create().await;
    peer.prompt(&source, json!({"prompt":"original"})).await;
    source.wait_for(TurnState::Idle, WAIT).await;
    let db = peer.db();
    db.execute(
        "INSERT INTO sessions (id,working_dir) VALUES('foreign','/foreign')",
        [],
    )
    .unwrap();
    let expected: String = db
        .query_row(
            "SELECT group_concat(id) FROM (SELECT id FROM sessions ORDER BY id)",
            [],
            |r| r.get(0),
        )
        .unwrap();
    for fault in ["parent", "other", "cwd", "mcp", "changed"] {
        std::fs::write(peer.profile.path().join("fork-fault"), fault).unwrap();
        let rejected = peer.fork(&source).await;
        assert!(rejected.get("error").is_some(), "{fault}: {rejected}");
        if fault == "changed" {
            assert_eq!(
                rejected["error"]["code"], "task_fork_source_changed",
                "{rejected}"
            );
        }
        let remaining: String = db
            .query_row(
                "SELECT group_concat(id) FROM (SELECT id FROM sessions ORDER BY id)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(remaining, expected, "{fault}: {rejected}");
        assert_eq!(
            std::fs::read_dir(peer.app.data_dir().join("goose/bindings"))
                .unwrap()
                .count(),
            1
        );
    }
}

#[tokio::test]
async fn goose_refuses_a_reused_id_even_for_an_empty_archived_task() {
    let peer = Peer::start(FAKE, "").await;
    let task = peer.create().await;
    let path = format!("/api/tasks/{}", task.thread_id());
    peer.app
        .post(&format!("{path}/archive"), json!({}))
        .await
        .unwrap();
    let db = peer.db();
    assert_eq!(
        db.execute("UPDATE session_tags SET value='foreign'", [])
            .unwrap(),
        1
    );
    let result = peer.app.delete(&path).await.unwrap();
    assert!(result.get("error").is_some(), "{result}");
    assert_eq!(
        db.query_row("SELECT count(*) FROM sessions", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

async fn live_peer() -> (Peer, tokio::task::JoinHandle<()>) {
    use axum::{
        Json, Router,
        routing::{get, post},
    };
    let cli = std::env::var("CAFFOLD_TEST_GOOSE").expect("absolute Goose binary path");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = format!("http://{}", listener.local_addr().unwrap());
    let mock = Router::new()
        .route(
            "/api/tags",
            get(async || Json(json!({"models":[{"name":"local-test"},{"name":"test-claude"}]}))),
        )
        .route(
            "/api/show",
            post(async || Json(json!({"capabilities":["completion","tools"]}))),
        )
        .route("/v1/chat/completions", post(ollama));
    let server = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
    (Peer::start(&cli, &host).await, server)
}

#[tokio::test]
#[ignore = "set CAFFOLD_TEST_GOOSE to a Goose 1.64+ executable with isolated credentials"]
async fn goose_live_previews_another_models_efforts_outside_the_task_profile() {
    let (peer, server) = live_peer().await;
    let inventory = peer
        .app
        .post("/api/goose/refresh?force=true", json!({}))
        .await
        .unwrap();
    let selected = r#"["ollama","test-claude"]"#;
    let changed = peer
        .app
        .post(
            "/api/goose/visibility",
            json!({"key":selected,"visible":true}),
        )
        .await
        .unwrap();
    assert!(changed.get("error").is_none(), "{inventory} {changed}");
    let task = peer.create().await;
    let menu = peer.models(Some(&task)).await;
    let options = menu["models"].as_array().unwrap();
    let alternative = options.iter().find(|m| m["model"] == selected).unwrap();
    assert_eq!(alternative["effortStatus"], "deferred");
    let alternative = peer.efforts(Some(&task), selected).await;
    assert!(
        alternative["efforts"]
            .as_array()
            .unwrap()
            .contains(&json!("high")),
        "{menu}"
    );
    assert_eq!(
        peer.db()
            .query_row("SELECT count(*) FROM sessions", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    let started = peer
        .app
        .post(
            "/api/tasks",
            json!({
                "provider":"goose","cwd":"notes","model":selected,"effort":"high"
            }),
        )
        .await
        .unwrap();
    let id = started["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("{started}"));
    let live = peer.models(Some(&peer.app.task(id))).await;
    let current = live["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["model"] == selected)
        .unwrap();
    assert_eq!(current["efforts"], alternative["efforts"]);
    assert_eq!(current["defaultEffort"], "high");
    let selected_task = peer.app.task(id);
    peer.app
        .post("/api/goose/restart", json!({}))
        .await
        .unwrap();
    assert_eq!(selected_task.detail().await["reasoningEffort"], "high");
    let after = peer.models(Some(&selected_task)).await;
    let resumed = after["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["model"] == selected)
        .unwrap();
    assert_eq!(resumed["defaultEffort"], "high");
    let global = peer.models(None).await;
    let shared = global["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["model"] == selected)
        .unwrap();
    assert_eq!(shared["efforts"], alternative["efforts"]);
    assert_eq!(shared["defaultEffort"], alternative["defaultEffort"]);
    server.abort();
}

#[tokio::test]
#[ignore = "set CAFFOLD_TEST_GOOSE to a Goose 1.64+ executable with isolated credentials"]
async fn goose_live_http_mcp_approval_survives_server_replacement() {
    let (mut peer, server) = live_peer().await;
    let status = peer
        .app
        .post("/api/goose/refresh?force=true", json!({}))
        .await
        .unwrap();
    assert_eq!(status["installation"]["state"], "ready", "{status}");
    let url = "/api/agent/permissions?provider=goose&cwd=notes";
    let before = peer.app.get(url).await.unwrap();
    let task = peer.create().await;
    let live = peer
        .app
        .get(&format!("{url}&taskId={}", task.thread_id()))
        .await
        .unwrap();
    assert_eq!(before["options"], live["options"]);
    assert_eq!(live["defaultMode"], "approve");
    assert_eq!(peer.native_name(&task), "[REQ] Fixture");
    let menu = task.detail().await["commands"].clone();
    assert!(
        menu.as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["name"] == "status"),
        "{menu}"
    );
    let answer = peer
        .prompt(&task, json!({"prompt":"rename","permissionMode":"approve"}))
        .await;
    assert!(answer.get("turnId").is_some(), "{answer}");
    let approval = task.wait_for_a_question(WAIT).await;
    peer.app.replace().await;
    let same = task.wait_for_a_question(WAIT).await;
    assert_eq!(approval, same);
    task.answer(&same, "allow").await;
    task.wait_for(TurnState::Idle, WAIT).await;
    let detail = task.detail().await;
    assert_eq!(detail["task"]["title"], "Goose result", "{detail}");
    assert_eq!(peer.native_name(&task), "Goose result");
    assert_eq!(detail["commands"], menu);
    assert_eq!(
        detail["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["type"] == "tool_call")
            .count(),
        1
    );
    assert!(detail["events"].to_string().contains("finished"));
    server.abort();
}

#[tokio::test]
#[ignore = "set CAFFOLD_TEST_GOOSE to a Goose 1.64+ executable with isolated credentials"]
async fn goose_live_fork_reloads_its_own_history_and_uses_its_own_mcp_binding() {
    let (mut peer, server) = live_peer().await;
    let source = peer.create().await;
    let seed = peer.prompt(&source, json!({"prompt":"seed history"})).await;
    assert!(seed.get("turnId").is_some(), "{seed}");
    source.wait_for(TurnState::Idle, WAIT).await;
    let before = source.detail().await;
    let created = peer.fork(&source).await;
    let detail = &created["detail"];
    assert_eq!(detail["task"]["cwdPath"], "copy", "{created}");
    assert!(detail["events"].to_string().contains("seed history"));
    assert!(detail["events"].to_string().contains("finished"));
    let child = peer.app.task(detail["taskId"].as_str().unwrap());
    assert_ne!(child.thread_id(), source.thread_id());
    assert_eq!(peer.native_name(&child), "Fork of [REQ] Fixture");
    assert_eq!(child.detail().await["commands"], before["commands"]);
    let restarted = peer
        .app
        .post("/api/goose/restart", json!({}))
        .await
        .unwrap();
    assert!(restarted.get("error").is_none(), "{restarted}");
    peer.app.replace().await;
    child.wait_for(TurnState::Idle, WAIT).await;
    assert!(
        child.detail().await["events"]
            .to_string()
            .contains("seed history")
    );
    let next = peer
        .prompt(
            &child,
            json!({"prompt":"rename child", "permissionMode":"approve"}),
        )
        .await;
    assert!(next.get("turnId").is_some(), "{next}");
    let approval = child.wait_for_a_question(WAIT).await;
    child.answer(&approval, "allow").await;
    child.wait_for(TurnState::Idle, WAIT).await;
    let after = child.detail().await;
    assert_eq!(after["task"]["title"], "Goose result", "{after}");
    assert_eq!(peer.native_name(&child), "Goose result");
    assert_eq!(peer.native_name(&source), "[REQ] Fixture");
    assert_eq!(after["commands"], before["commands"]);
    assert!(after["events"].to_string().contains("seed history"));
    source.wait_for(TurnState::Idle, WAIT).await;
    let original = source.detail().await;
    assert_eq!(original["task"]["title"], before["task"]["title"]);
    assert!(!original["events"].to_string().contains("rename child"));
    server.abort();
}

async fn ollama(axum::Json(body): axum::Json<Value>) -> impl axum::response::IntoResponse {
    let messages = body["messages"].as_array().unwrap();
    let tool = messages
        .iter()
        .any(|m| m["role"] == "user" && m["content"].to_string().contains("rename"))
        && messages.iter().all(|m| m["role"] != "tool");
    let delta = if tool {
        json!({"tool_calls":[{
            "index":0, "id":"rename-one", "type":"function",
            "function": {
                "name":"caffold__rename_current_task",
                "arguments":json!({"name":"Goose result"}).to_string()
            }
        }]})
    } else {
        json!({"content":"finished"})
    };
    let mut data = String::new();
    for (chunk, reason) in [
        (json!({"role":"assistant","content":""}), Value::Null),
        (delta, Value::Null),
        (
            json!({}),
            if tool {
                json!("tool_calls")
            } else {
                json!("stop")
            },
        ),
    ] {
        let line = json!({
            "id":"goose-local", "object":"chat.completion.chunk", "created":1, "model":"local-test",
            "choices":[{"index":0,"delta":chunk,"finish_reason":reason}]
        });
        data.push_str(&format!("data: {line}\n\n"));
    }
    data.push_str("data: [DONE]\n\n");
    ([("content-type", "text/event-stream")], data)
}
