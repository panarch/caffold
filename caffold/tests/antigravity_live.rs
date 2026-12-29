//! Opt-in official ACP checks through the shipped backend and HTTP surface.
//! Uses the installed CLI and cached sign-in; never logs out or copies credentials.
//! App/workspace/native files are isolated. Authenticated launchers keep the
//! CLI's real HOME; the missing-auth case runs with an empty HOME.

mod support;

use caffold_runner::{
    client::Client,
    protocol::{ReplyBody, Request},
};
use serde_json::{Value, json};
use std::{
    fs,
    net::TcpListener,
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

struct Backend {
    root: PathBuf,
    port: u16,
    child: Option<Child>,
    http: reqwest::Client,
}

impl Backend {
    async fn start() -> Self {
        Self::isolated(true).await
    }

    async fn isolated(cached_auth: bool) -> Self {
        let root = tempfile::Builder::new()
            .prefix("ca-agy-")
            .tempdir_in("/tmp")
            .unwrap()
            .keep();
        let home = root.join("home");
        let bin = root.join("bin");
        fs::create_dir_all(home.join(".gemini")).unwrap();
        fs::create_dir(&bin).unwrap();

        let cli = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .map(|directory| directory.join("agy"))
            .chain(std::iter::once(
                PathBuf::from(std::env::var_os("HOME").unwrap()).join(".local/bin/agy"),
            ))
            .find(|path| path.is_file())
            .expect("install Antigravity CLI before running live tests");

        let quote = |path: &std::path::Path| {
            format!("'{}'", path.display().to_string().replace('\'', "'\"'\"'"))
        };
        let auth_home = if cached_auth {
            format!(
                "export HOME={}\n",
                quote(&PathBuf::from(std::env::var_os("HOME").unwrap()))
            )
        } else {
            String::new()
        };
        // Only the test launcher supplies a data root; production uses CLI defaults.
        let wrapper = format!(
            "#!/bin/sh\n{auth_home}if [ \"$1\" = acp ]; then\n  shift\n  exec {} acp --gemini-dir {} \"$@\"\nelse\n  exec {} \"$@\"\nfi\n",
            quote(&cli),
            quote(&home.join(".gemini")),
            quote(&cli)
        );
        fs::write(bin.join("agy"), wrapper).unwrap();
        fs::set_permissions(bin.join("agy"), fs::Permissions::from_mode(0o700)).unwrap();

        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let mut owner = Self {
            root,
            port,
            child: None,
            http: reqwest::Client::new(),
        };

        owner.launch();
        let headers = support::browser_headers(port, &owner.root.join("data")).await;
        owner.http = reqwest::Client::builder()
            .default_headers(headers)
            .timeout(Duration::from_secs(180))
            .build()
            .unwrap();

        owner.wait_for_tasks().await;
        owner
    }

    fn launch(&mut self) {
        let log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.root.join("backend.log"))
            .unwrap();
        let fake = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-codex");
        let mut command = Command::new(env!("CARGO_BIN_EXE_caffold"));
        let paths = std::iter::once(self.root.join("bin"))
            .chain(std::env::split_paths(
                &std::env::var_os("PATH").unwrap_or_default(),
            ))
            .collect::<Vec<_>>();
        command
            .env("HOME", self.root.join("home"))
            .env("PATH", std::env::join_paths(paths).unwrap());
        self.child = Some(
            command
                .args(["serve", "--host", "127.0.0.1", "--port"])
                .arg(self.port.to_string())
                .arg("--root")
                .arg(&self.root)
                .arg("--data-dir")
                .arg(self.root.join("data"))
                .arg("--worktree-root")
                .arg(self.root.join("worktrees"))
                .env("CAFFOLD_CODEX_BIN", fake)
                .env("CAFFOLD_LATEST_RELEASE_URL", "http://127.0.0.1:9/")
                .stdin(Stdio::null())
                .stdout(log.try_clone().unwrap())
                .stderr(log)
                .spawn()
                .unwrap(),
        );
    }

    async fn wait_for_tasks(&self) {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            if let Ok(response) = self
                .http
                .get(self.url("/api/task-store/status"))
                .send()
                .await
            {
                let status: Value = serde_json::from_str(&response.text().await.unwrap()).unwrap();
                if status["state"] == "ready" {
                    break;
                }
                assert_ne!(status["state"], "failed", "{status}");
            }
            assert!(
                Instant::now() < deadline,
                "backend did not start; {}",
                self.root.display()
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    async fn replace(&mut self) {
        let mut child = self.child.take().unwrap();
        child.kill().unwrap();
        child.wait().unwrap();
        self.launch();
        self.wait_for_tasks().await;
    }

    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    async fn request(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Value {
        let mut request = self.http.request(method, self.url(path));
        if let Some(body) = body {
            request = request
                .header("content-type", "application/json")
                .body(body.to_string());
        }
        let response = request.send().await.unwrap();
        let status = response.status();
        let text = response.text().await.unwrap();
        assert!(status.is_success(), "{path}: {status} {text}");
        serde_json::from_str(&text).unwrap()
    }

    async fn get(&self, path: &str) -> Value {
        self.request(reqwest::Method::GET, path, None).await
    }

    async fn post(&self, path: &str, body: Value) -> Value {
        self.request(reqwest::Method::POST, path, Some(body)).await
    }

    async fn check_cli(&self) {
        let status = self.get("/api/antigravity/status").await;
        assert_eq!(status["installation"]["ready"], true, "{status}");
        assert_eq!(status["installation"]["minimumVersion"], "1.5.23");
    }

    async fn create(&self) -> String {
        self.create_at(".").await
    }

    async fn create_at(&self, cwd: &str) -> String {
        let models = self.get("/api/agent/models?provider=antigravity").await;
        let model = models["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|model| {
                model["provider"] == "antigravity" && model["model"] == "gemini-4-hydrogen"
            })
            .unwrap();
        let created=self.post("/api/tasks",json!({"provider":"antigravity","cwd":cwd,"titleSource":"ACP live check","model":model["model"],"effort":"low","permissionMode":"default"})).await;
        assert!(created["detail"].get("inputOperation").is_none());
        assert!(created["detail"].get("supportsSteering").is_none());
        created["detail"]["taskId"].as_str().unwrap().into()
    }

    async fn erase(&self, task: &str) {
        self.post(&format!("/api/tasks/{task}/archive"), json!({}))
            .await;
        self.request(reqwest::Method::DELETE, &format!("/api/tasks/{task}"), None)
            .await;
    }

    async fn wait_detail(&self, task: &str, check: impl Fn(&Value) -> bool) -> Value {
        let deadline = Instant::now() + Duration::from_secs(90);
        loop {
            let detail = self.get(&format!("/api/tasks/{task}")).await;
            if check(&detail) {
                return detail;
            }
            assert!(
                Instant::now() < deadline,
                "native Task did not reach the expected state: {detail}"
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    async fn prompt(&self, task: &str, text: &str, mode: &str) -> Value {
        self.post(
            &format!("/api/tasks/{task}/prompts"),
            json!({
                "prompt":text, "model":"gemini-4-hydrogen", "effort":"low", "permissionMode":mode
            }),
        )
        .await
    }

    async fn allow_rename(&self, task: &str, name: &str) {
        let waiting = self
            .wait_detail(task, |detail| {
                detail["pendingApprovals"]
                    .as_array()
                    .is_some_and(|items| !items.is_empty())
            })
            .await;
        let approvals = waiting["pendingApprovals"].as_array().unwrap();
        assert_eq!(approvals.len(), 1, "{waiting}");
        let request = &approvals[0]["payload"];
        assert_eq!(request["title"], "Run mcp_caffold_rename_current_task");
        assert!(
            request["tool"]["arguments"]
                .as_array()
                .unwrap()
                .iter()
                .any(|argument| { argument["name"] == "name" && argument["value"] == name }),
            "{request}"
        );

        let approval = request["approvalId"].as_str().unwrap();
        self.post(
            &format!("/api/tasks/{task}/approvals/{approval}"),
            json!({"decision":"allow"}),
        )
        .await;
    }

    fn native_id(&self, task: &str) -> String {
        let binding: Value = serde_json::from_slice(
            &fs::read(
                self.root
                    .join("data/antigravity/bindings")
                    .join(format!("{task}.json")),
            )
            .unwrap(),
        )
        .unwrap();
        binding["nativeId"].as_str().unwrap().into()
    }

    fn runner(&self, args: &[&str]) {
        let binary = PathBuf::from(env!("CARGO_BIN_EXE_caffold")).with_file_name("caffold-runner");
        let _ = Command::new(binary)
            .args(args)
            .arg("--socket")
            .arg(self.root.join("data/antigravity/runner.sock"))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[tokio::test]
#[ignore = "installed Antigravity CLI and saved sign-in; two short prompts in isolated Tasks"]
async fn cli_managed_fork_keeps_history_and_gives_the_child_its_own_tools() {
    let mut backend = Backend::start().await;
    backend.check_cli().await;
    backend.post("/api/antigravity/refresh", json!({})).await;
    fs::create_dir(backend.root.join("fork-target")).unwrap();
    let parent = backend.create().await;
    let parent_native = backend.native_id(&parent);

    backend
        .prompt(
            &parent,
            "Use the Caffold rename_current_task tool to name this Task Fork source. Then reply exactly CAFFOLD_FORK_PARENT.",
            "default",
        )
        .await;
    backend.allow_rename(&parent, "Fork source").await;
    let before = backend
        .wait_detail(&parent, |detail| {
            detail["task"]["threadStatus"]["type"] == "idle"
                && detail["task"]["latestTurnStatus"] == "completed"
        })
        .await;
    let parent_name = before["task"]["title"].clone();
    assert_eq!(parent_name, "Fork source");

    let response = backend
        .post(
            &format!("/api/tasks/{parent}/fork"),
            json!({"cwd":"fork-target"}),
        )
        .await;
    let child = response["detail"]["taskId"].as_str().unwrap();
    assert_ne!(child, parent);
    let child_native = backend.native_id(child);
    assert_ne!(child_native, parent_native);
    assert_eq!(response["detail"]["provider"], "antigravity");
    assert_eq!(
        response["detail"]["task"]["cwd"],
        backend
            .root
            .join("fork-target")
            .canonicalize()
            .unwrap()
            .display()
            .to_string()
    );
    assert!(
        response["detail"]["events"]
            .to_string()
            .contains("CAFFOLD_FORK_PARENT"),
        "{response}"
    );

    backend
        .prompt(
            child,
            "Use the Caffold rename_current_task tool to name this Task Fork child live check. Then reply exactly CAFFOLD_FORK_CHILD.",
            "default",
        )
        .await;
    backend.allow_rename(child, "Fork child live check").await;
    backend
        .wait_detail(child, |detail| {
            detail["task"]["threadStatus"]["type"] == "idle"
                && detail["task"]["title"] == "Fork child live check"
                && detail["events"].to_string().contains("CAFFOLD_FORK_CHILD")
        })
        .await;

    backend.replace().await;
    let reopened = backend
        .wait_detail(child, |detail| {
            detail["task"]["threadStatus"]["type"] == "idle"
                && detail["events"].to_string().contains("CAFFOLD_FORK_PARENT")
                && detail["events"].to_string().contains("CAFFOLD_FORK_CHILD")
        })
        .await;
    assert_eq!(reopened["task"]["title"], "Fork child live check");
    assert_eq!(backend.native_id(child), child_native);

    backend.erase(child).await;
    let parent_detail = backend.get(&format!("/api/tasks/{parent}")).await;
    assert_eq!(parent_detail["task"]["title"], parent_name);
    assert_eq!(backend.native_id(&parent), parent_native);
    assert!(
        !parent_detail["events"]
            .to_string()
            .contains("CAFFOLD_FORK_CHILD")
    );
    backend.erase(&parent).await;
}

#[tokio::test]
#[ignore = "installed Antigravity CLI and saved sign-in; native-ID fork with zero model prompts"]
async fn cli_native_id_forks_into_the_selected_section_without_reopening_its_source() {
    let backend = Backend::start().await;
    backend.check_cli().await;
    backend.post("/api/antigravity/refresh", json!({})).await;
    fs::create_dir(backend.root.join("destination")).unwrap();
    let anchor = backend.create_at("destination").await;
    let parent = backend.create().await;
    let parent_native = backend.native_id(&parent);
    let tasks = backend.get("/api/tasks").await;
    let section = tasks["sections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|section| {
            section["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["taskId"] == anchor)
        })
        .unwrap()["id"]
        .as_str()
        .unwrap();

    backend
        .post(&format!("/api/tasks/{parent}/archive"), json!({}))
        .await;
    let before = backend.get("/api/antigravity/status").await["runtime"]["sessions"].clone();
    let preview = backend
        .post(
            "/api/task-forks/preview",
            json!({
                "provider":"antigravity", "sourceId":parent_native
            }),
        )
        .await;
    assert_eq!(preview["sourceId"], parent_native);
    assert_eq!(preview["status"]["type"], "idle");
    assert_eq!(
        backend.get("/api/antigravity/status").await["runtime"]["sessions"],
        before
    );

    let response = backend
        .post(
            "/api/task-forks",
            json!({
                "provider":"antigravity", "sourceId":parent_native, "sectionId":section
            }),
        )
        .await;
    let child = response["detail"]["taskId"].as_str().unwrap();
    assert_ne!(backend.native_id(child), parent_native);
    assert_eq!(response["activeTopPlacement"]["section"]["id"], section);
    assert_eq!(
        response["detail"]["task"]["cwd"],
        backend
            .root
            .join("destination")
            .canonicalize()
            .unwrap()
            .display()
            .to_string()
    );

    backend.erase(child).await;
    assert_eq!(backend.native_id(&parent), parent_native);
    backend
        .request(
            reqwest::Method::DELETE,
            &format!("/api/tasks/{parent}"),
            None,
        )
        .await;
    backend.erase(&anchor).await;
}

#[tokio::test]
#[ignore = "installed CLI and saved sign-in; isolated bot workspace move with zero model prompts"]
async fn bot_reopens_native_session_after_the_previous_workspace_was_deleted() {
    let mut backend = Backend::start().await;
    backend.check_cli().await;
    let settings = backend.post("/api/antigravity/refresh", json!({})).await;
    assert_eq!(
        settings["modelsAvailable"], true,
        "authenticated={}, modelsError={}",
        settings["auth"]["verified"]["authenticated"], settings["modelsError"]
    );

    let create = |name: &str| {
        backend.post(
            "/api/bots",
            json!({
                "workspaceName": name,
                "provider": "antigravity",
                "titleSource": "Workspace check",
                "model": "gemini-4-hydrogen",
                "effort": "low",
                "permissionMode": "default"
            }),
        )
    };

    let first = create("Source").await;
    let second = create("Destination").await;
    let task = first["detail"]["taskId"].as_str().unwrap();
    let bot = first["detail"]["task"]["botId"].as_str().unwrap();
    let native = backend.native_id(task);
    let old = PathBuf::from(first["detail"]["task"]["cwd"].as_str().unwrap());
    let destination = &second["detail"]["task"]["cwd"];
    assert!(old.is_dir());
    assert_ne!(first["detail"]["task"]["cwd"], *destination);

    let path = format!("/api/bots/{bot}/workspace");
    let preview = backend.get(&path).await;
    backend
        .post(
            &path,
            json!({"workspaceId":second["workspaceId"],"preview":preview}),
        )
        .await;

    backend
        .request(
            reqwest::Method::DELETE,
            &format!("/api/workspaces/{}", first["workspaceId"].as_str().unwrap()),
            None,
        )
        .await;
    assert!(!old.exists());

    backend.replace().await;
    let detail = backend
        .wait_detail(task, |detail| detail["syncState"] == "ready")
        .await;
    assert_eq!(detail["task"]["cwd"], *destination);
    assert_eq!(backend.native_id(task), native);

    // Reconnecting can publish an idle status without creating a conversation turn.
    let events = detail["events"].as_array().unwrap();
    assert!(
        events.len() <= 1
            && events.iter().all(|event| {
                event["type"] == "thread_status_changed"
                    && event["taskId"] == task
                    && event["payload"]["status"] == "idle"
            }),
        "{events:?}"
    );
    assert!(!old.exists());
}

#[tokio::test]
#[ignore = "installed CLI and saved sign-in; isolated folder move with zero model prompts"]
async fn cli_folder_reconnection_loads_the_same_native_conversation_at_its_new_cwd() {
    let backend = Backend::start().await;
    backend.check_cli().await;
    backend.post("/api/antigravity/refresh", json!({})).await;
    fs::create_dir(backend.root.join("source")).unwrap();
    let task = backend.create_at("source").await;
    let native = backend.native_id(&task);
    let tasks = backend.get("/api/tasks").await;
    let section = tasks["sections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|section| {
            section["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["taskId"] == task)
        })
        .expect("the Task has a Section")["id"]
        .as_str()
        .unwrap();

    fs::rename(backend.root.join("source"), backend.root.join("moved")).unwrap();
    let reconnected = backend
        .post(
            &format!("/api/tasks/sections/{section}/reconnect"),
            json!({"expectedPath":"source", "path":"moved"}),
        )
        .await;
    assert_eq!(reconnected["path"], "moved");
    let detail = backend
        .wait_detail(&task, |detail| detail["syncState"] == "ready")
        .await;
    assert_eq!(
        detail["task"]["cwd"],
        backend
            .root
            .join("moved")
            .canonicalize()
            .unwrap()
            .to_str()
            .unwrap()
    );
    assert_eq!(backend.native_id(&task), native);
    assert_eq!(detail["events"], json!([]));
    backend.erase(&task).await;
}

#[tokio::test]
#[ignore = "installed CLI and cached sign-in; short Flash prompts and isolated pwd/sleep commands"]
async fn cli_steering_permissions_cancel_and_recovery_keep_one_native_conversation() {
    let mut backend = Backend::start().await;
    backend.check_cli().await;
    let settings = backend.post("/api/antigravity/refresh", json!({})).await;
    assert_eq!(settings["modelsAvailable"], true, "{settings}");
    let task = backend.create().await;
    let native = backend.native_id(&task);

    let first = backend.prompt(&task,
        "Use rename_current_task once to name this Task CLI live check. Then run /bin/sleep 12 exactly once. After it finishes, reply BASE plus every extra word requested in follow-up messages. Do not run other commands or change files.",
        "bypassPermissions").await;
    assert_eq!(first["steered"], false);
    let working = backend
        .wait_detail(&task, |detail| {
            detail["events"].as_array().unwrap().iter().any(|event| {
                event["type"] == "command_execution"
                    && event["payload"]["command"]
                        .as_str()
                        .is_some_and(|command| command.contains("/bin/sleep 12"))
            })
        })
        .await;
    assert_eq!(working["pendingApprovals"], json!([]));
    assert_eq!(working["permissionMode"], "bypassPermissions");

    for word in ["STEER_ONE", "STEER_TWO"] {
        let receipt = backend
            .prompt(
                &task,
                &format!("Include {word} in your final answer. Do not start another command."),
                "bypassPermissions",
            )
            .await;
        assert_eq!(receipt["steered"], true, "{receipt}");
        assert_eq!(receipt["turnId"], first["turnId"]);
    }

    backend.replace().await;
    let done = backend
        .wait_detail(&task, |detail| {
            detail["task"]["threadStatus"]["type"] == "idle"
                && detail["task"]["latestTurnStatus"] == "completed"
        })
        .await;
    assert_eq!(done["pendingApprovals"], json!([]));
    assert_eq!(backend.native_id(&task), native);

    backend.post("/api/antigravity/restart", json!({})).await;
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let status = backend.get("/api/antigravity/status").await;
        if status["runtime"]["restarting"] == false {
            assert!(status["runtime"]["error"].is_null(), "{status}");
            break;
        }
        assert!(
            Instant::now() < deadline,
            "runtime restart did not finish: {status}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let recorded = backend
        .wait_detail(&task, |detail| detail["syncState"] == "ready")
        .await;
    let messages = recorded["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|event| event["type"] == "user_message")
        .collect::<Vec<_>>();
    assert_eq!(
        messages.len(),
        3,
        "each accepted input appears once: {recorded}"
    );
    for word in ["STEER_ONE", "STEER_TWO"] {
        assert!(
            recorded["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|event| event["type"] == "assistant_message"
                    && event["payload"]["text"]
                        .as_str()
                        .is_some_and(|text| text.contains(word))),
            "{recorded}"
        );
    }

    backend
        .prompt(
            &task,
            "Run pwd exactly once, then reply NORMAL_DONE. Do not run other commands.",
            "default",
        )
        .await;
    let waiting = backend
        .wait_detail(&task, |detail| {
            detail["pendingApprovals"]
                .as_array()
                .is_some_and(|values| !values.is_empty())
        })
        .await;
    assert_eq!(waiting["permissionMode"], "default");
    assert_eq!(
        backend.native_id(&task),
        native,
        "permission changes resume the same native ID"
    );

    let rejected = backend
        .http
        .post(backend.url(&format!("/api/tasks/{task}/prompts")))
        .header("content-type", "application/json")
        .body(json!({"prompt":"Do not queue this while waiting for permission."}).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(rejected.status(), reqwest::StatusCode::BAD_GATEWAY);
    let rejected: Value = serde_json::from_str(&rejected.text().await.unwrap()).unwrap();
    assert_eq!(rejected["error"]["code"], "agent_error");
    assert!(
        rejected["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Answer the pending permission")
    );

    let approval = waiting["pendingApprovals"][0]["payload"]["approvalId"]
        .as_str()
        .unwrap();
    backend
        .post(
            &format!("/api/tasks/{task}/approvals/{approval}"),
            json!({"decision":"allow"}),
        )
        .await;
    let resumed = backend
        .wait_detail(&task, |detail| {
            detail["task"]["threadStatus"]["type"] == "idle"
        })
        .await;
    assert!(
        !resumed["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| event["type"] == "user_message"
                && event["payload"]["text"] == "Do not queue this while waiting for permission.")
    );

    backend
        .prompt(
            &task,
            "Run /bin/sleep 12 exactly once, then say CANCEL_ME. Do nothing else.",
            "default",
        )
        .await;
    backend
        .wait_detail(&task, |detail| {
            detail["pendingApprovals"]
                .as_array()
                .is_some_and(|values| !values.is_empty())
        })
        .await;
    backend
        .post(&format!("/api/tasks/{task}/interrupt"), json!({}))
        .await;
    let stopped = backend
        .wait_detail(&task, |detail| {
            detail["task"]["threadStatus"]["type"] == "idle"
        })
        .await;
    assert_eq!(stopped["pendingApprovals"], json!([]));
    assert_eq!(stopped["task"]["latestTurnStatus"], "interrupted");

    backend
        .prompt(
            &task,
            "Reply exactly AFTER_CANCEL without tools.",
            "default",
        )
        .await;
    let next = backend
        .wait_detail(&task, |detail| {
            detail["task"]["threadStatus"]["type"] == "idle"
        })
        .await;
    assert_eq!(next["task"]["latestTurnStatus"], "completed");
    assert_eq!(backend.native_id(&task), native);

    backend.erase(&task).await;
    assert!(
        !backend
            .root
            .join("home/.gemini/antigravity-cli/conversations")
            .join(format!("{native}.db"))
            .exists()
    );
}

impl Drop for Backend {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.runner(&["daemon", "stop"]);
        eprintln!(
            "ACP live evidence and any retained bindings: {}",
            self.root.display()
        );
    }
}

#[tokio::test]
#[ignore = "installed Antigravity CLI 1.5.23+ and cached sign-in; zero model prompts"]
async fn cli_catalog_and_empty_task_lifecycle() {
    let mut backend = Backend::start().await;
    backend.check_cli().await;

    let http = backend.http.clone();
    let url = backend.url("/api/antigravity/refresh");
    let refresh = tokio::spawn(async move { http.post(url).send().await.unwrap() });
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if backend.get("/api/antigravity/status").await["refreshing"] == true {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "refresh was not observed running"
        );
        tokio::task::yield_now().await;
    }

    for path in ["/api/antigravity/refresh", "/api/antigravity/restart"] {
        let rejected = backend.http.post(backend.url(path)).send().await.unwrap();
        assert_eq!(rejected.status(), reqwest::StatusCode::CONFLICT);
    }

    let response = refresh.await.unwrap();
    assert!(response.status().is_success());
    let status: Value = serde_json::from_str(&response.text().await.unwrap()).unwrap();
    assert_eq!(
        status["auth"]["verified"]["authenticated"], true,
        "{status}"
    );
    assert_eq!(status["modelsAvailable"], true, "{status}");

    let usage = backend.get("/api/antigravity/status").await;
    assert!(
        usage["usage"]["error"].is_null(),
        "native quota read failed"
    );
    let windows = usage["usage"]["windows"].as_array().unwrap();
    assert!(!windows.is_empty());
    for window in windows {
        let percent = window["percent"].as_f64().unwrap();
        assert!((0.0..=100.0).contains(&percent));
        if !window["resetsAt"].is_null() {
            chrono::DateTime::parse_from_rfc3339(window["resetsAt"].as_str().unwrap()).unwrap();
        }
    }
    assert_eq!(usage["refreshing"], false);
    assert!(usage["auth"]["requestId"].is_null());
    assert!(usage["auth"]["authorizationUrl"].is_null());

    let bindings = backend.root.join("data/antigravity/bindings");
    assert_eq!(
        fs::read_dir(bindings).unwrap().count(),
        0,
        "probes leave no bindings"
    );
    let mut runner = Client::connect(&backend.root.join("data/antigravity/runner.sock"))
        .await
        .unwrap();
    let response = runner.request(Request::SessionList).await.unwrap();
    let ReplyBody::Sessions { sessions } = response else {
        panic!("runner did not report its children");
    };
    assert!(
        sessions.is_empty(),
        "refresh must close and remove its native child"
    );

    let task = backend.create().await;
    let empty = backend.get(&format!("/api/tasks/{task}")).await;
    assert_eq!(empty["events"], json!([]));
    assert_eq!(empty["task"]["threadStatus"]["type"], "idle");
    let binding_file = backend
        .root
        .join("data/antigravity/bindings")
        .join(format!("{task}.json"));
    let binding = fs::read(&binding_file).unwrap();

    let before = backend.get("/api/antigravity/status").await;
    assert_eq!(before["runtime"]["running"], true);
    assert_eq!(before["runtime"]["sessions"], 1);
    let other_socket = backend.root.join("other-runner.sock");
    let runner_binary =
        PathBuf::from(env!("CARGO_BIN_EXE_caffold")).with_file_name("caffold-runner");
    assert!(
        Command::new(&runner_binary)
            .args(["daemon", "start", "--socket"])
            .arg(&other_socket)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
    );
    let mut other = Client::connect(&other_socket).await.unwrap();
    let ReplyBody::Daemon(other_before) = other.request(Request::DaemonStatus).await.unwrap()
    else {
        panic!("other runner missing")
    };

    let restarted = backend.post("/api/antigravity/restart", json!({})).await;
    let ReplyBody::Daemon(other_after) = other.request(Request::DaemonStatus).await.unwrap() else {
        panic!("other runner was replaced")
    };
    assert_eq!(
        other_before.pid, other_after.pid,
        "only the AGY instance may restart"
    );
    other.request(Request::DaemonStop).await.unwrap();
    assert_eq!(restarted["runtime"]["running"], true);
    assert_eq!(restarted["runtime"]["restarting"], false);
    assert_ne!(restarted["runtime"]["pid"], before["runtime"]["pid"]);
    assert_eq!(restarted["runtime"]["sessions"], 0);
    assert_eq!(
        restarted["auth"], before["auth"],
        "restart must retain verified sign-in"
    );
    assert_eq!(restarted["usage"], before["usage"]);
    assert_eq!(fs::read(&binding_file).unwrap(), binding);

    let passive = backend.get("/api/antigravity/status").await;
    assert_eq!(
        passive["runtime"]["sessions"], 0,
        "passive reads must not reopen tasks"
    );

    let deadline = Instant::now() + Duration::from_secs(30);
    let reopened = loop {
        let detail = backend.get(&format!("/api/tasks/{task}")).await;
        if detail["task"]["threadStatus"]["type"] == "idle" {
            break detail;
        }
        assert!(
            Instant::now() < deadline,
            "the Task did not reopen: {detail}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    assert_eq!(reopened["taskId"], task);
    assert_eq!(reopened["events"], json!([]));
    assert_eq!(
        fs::read(&binding_file).unwrap(),
        binding,
        "same native conversation reopens"
    );
    assert_eq!(
        backend.get("/api/antigravity/status").await["runtime"]["sessions"],
        1
    );

    backend
        .post(&format!("/api/tasks/{task}/archive"), json!({}))
        .await;
    backend.replace().await;
    backend
        .post(&format!("/api/tasks/{task}/restore"), json!({}))
        .await;
    let reopened = backend.get(&format!("/api/tasks/{task}")).await;
    assert_eq!(reopened["taskId"], task);
    assert_eq!(reopened["events"], json!([]));

    backend.erase(&task).await;
    assert!(
        !backend
            .root
            .join("data/antigravity/bindings")
            .join(format!("{task}.json"))
            .exists()
    );
}

#[tokio::test]
#[ignore = "installed CLI with an empty HOME and native root; zero model prompts"]
async fn cli_sign_in_required_without_saved_home_credentials() {
    let backend = Backend::isolated(false).await;
    backend.check_cli().await;
    let status = backend.post("/api/antigravity/refresh", json!({})).await;
    assert!(status["auth"].get("phase").is_none());
    assert_eq!(
        status["auth"]["verified"]["authenticated"], false,
        "{status}"
    );
    assert!(status["auth"]["requestId"].is_null());
    assert!(status["auth"]["authorizationUrl"].is_null());
    assert_eq!(status["refreshing"], false);
    assert_eq!(status["modelsAvailable"], false);
    assert!(status["modelsError"].as_str().unwrap().contains("sign in"));
    assert!(
        status["usage"]["error"]
            .as_str()
            .unwrap()
            .contains("agy usage failed")
    );
    let bindings = backend.root.join("data/antigravity/bindings");
    assert!(!bindings.exists() || fs::read_dir(&bindings).unwrap().count() == 0);
}

#[tokio::test]
#[ignore = "official ACP and cached Google sign-in; one short model prompt"]
async fn cli_prompt_permission_survives_display_reconstruction() {
    let mut backend = Backend::start().await;
    backend.check_cli().await;
    let status = backend.post("/api/antigravity/refresh", json!({})).await;
    assert_eq!(
        status["auth"]["verified"]["authenticated"], true,
        "{status}"
    );
    assert_eq!(status["modelsAvailable"], true, "{status}");
    let task = backend.create().await;

    let receipt=backend.post(&format!("/api/tasks/{task}/prompts"),json!({"prompt":"Use the Caffold rename_current_task tool to name this Task ACP live check. Then run pwd once and finish in one brief sentence. Do not edit files or browse the web.","effort":"low","permissionMode":"default"})).await;
    let display_turn = receipt["turnId"].as_str().unwrap();
    assert!(display_turn.starts_with("acp:"));
    assert_eq!(receipt["userMessageId"], format!("{display_turn}:prompt"));
    assert!(receipt.get("receipt").is_none());

    let deadline = Instant::now() + Duration::from_secs(90);
    let (approval, initial_context) = loop {
        let detail = backend.get(&format!("/api/tasks/{task}")).await;
        if let Some(approval) = detail["pendingApprovals"]
            .as_array()
            .and_then(|values| values.first())
        {
            break (approval.clone(), detail["context"].clone());
        }
        assert!(
            Instant::now() < deadline,
            "native permission did not arrive: {detail}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert_eq!(approval["payload"]["turnId"], display_turn);
    assert!(
        approval["payload"]["itemId"]
            .as_str()
            .unwrap()
            .starts_with(display_turn)
    );
    let id = approval["payload"]["approvalId"].as_str().unwrap();

    backend.replace().await;
    let deadline = Instant::now() + Duration::from_secs(30);
    let recovered = loop {
        let detail = backend.get(&format!("/api/tasks/{task}")).await;
        if detail["pendingApprovals"].as_array().is_some_and(|values| {
            values
                .iter()
                .any(|approval| approval["payload"]["approvalId"] == id)
        }) {
            break detail;
        }
        assert!(
            Instant::now() < deadline,
            "active context did not recover: {detail}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert!(
        recovered["events"]
            .as_array()
            .unwrap()
            .iter()
            .all(|event| event["payload"]["turnId"] != display_turn)
    );
    let account = backend.get("/api/antigravity/status").await;
    assert_eq!(account["auth"]["verified"]["authenticated"], true);

    let waiting = recovered["pendingApprovals"]
        .as_array()
        .unwrap()
        .iter()
        .find(|value| value["payload"]["approvalId"] == id)
        .expect("the waiting permission survives the replacement");
    let continued = waiting["payload"]["turnId"].as_str().unwrap().to_string();
    assert!(
        continued.starts_with("acp:") && continued != display_turn,
        "the running prompt continues in a new display turn: {waiting}"
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let detail = backend.get(&format!("/api/tasks/{task}")).await;
        if detail["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| event["type"] == "turn_started" && event["payload"]["turnId"] == continued)
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "the continued turn did not appear: {detail}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    backend
        .post(
            &format!("/api/tasks/{task}/approvals/{id}"),
            json!({"decision":"allow"}),
        )
        .await;
    let deadline = Instant::now() + Duration::from_secs(90);
    let final_detail = loop {
        let detail = backend.get(&format!("/api/tasks/{task}")).await;
        for approval in detail["pendingApprovals"].as_array().unwrap() {
            let id = approval["payload"]["approvalId"].as_str().unwrap();
            backend
                .post(
                    &format!("/api/tasks/{task}/approvals/{id}"),
                    json!({"decision":"allow"}),
                )
                .await;
        }
        if detail["task"]["threadStatus"]["type"] == "idle"
            && detail["task"]["latestTurnStatus"] == "completed"
        {
            break detail;
        }
        assert!(
            Instant::now() < deadline,
            "native prompt did not finish: {detail}"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    };

    let final_events = final_detail["events"].as_array().unwrap();
    let frozen = final_events
        .iter()
        .find(|event| {
            event["type"] == "user_message"
                && event["payload"]["itemId"]
                    .as_str()
                    .is_some_and(|id| id.contains(':'))
        })
        .expect("the prompt stays in its native turn")["payload"]["turnId"]
        .clone();
    for turn in [json!(continued), frozen] {
        assert!(
            final_events.iter().any(
                |event| event["type"] == "turn_completed" && event["payload"]["turnId"] == turn
            ),
            "turn {turn} ends: {final_detail}"
        );
    }

    let completed_context = final_detail["context"].clone();
    if !initial_context.is_null() {
        assert_eq!(
            completed_context["windowTokens"],
            initial_context["windowTokens"]
        );
    }
    backend.replace().await;
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let detail = backend.get(&format!("/api/tasks/{task}")).await;
        if detail["context"] == completed_context {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "idle context did not recover: {detail}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    eprintln!(
        "context before active restart: {initial_context}; after recovered completion and idle restart: {completed_context}"
    );
    backend.erase(&task).await;
}
