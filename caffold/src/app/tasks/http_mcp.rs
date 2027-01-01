//! Authenticated HTTP MCP endpoints for the Caffold Task tools.
//!
//! Each address can answer discovery requests before the Task runtime is
//! attached. Tool calls require the runtime.

use crate::agent::role::{ConversationRole, bot_instructions, bot_tools};
use std::sync::{Arc, Mutex as StdMutex};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, HeaderValue, StatusCode, header::HeaderName},
    response::{IntoResponse, Response},
    routing::post,
};
use serde_json::{Value, json};

use super::TaskRuntime;
use crate::{
    agent::{
        antigravity, claude,
        codex::CodexMcpBindings,
        http_mcp::{
            CAFFOLD_MCP_BINDING_HEADER, MCP_SESSION_ID_HEADER, McpBindings, McpRequest,
            McpSessionAuthorization, McpSessionSigner, TaskMcpBindings, caffold_mcp_tools,
            decode_mcp_request, mcp_error, mcp_initialize_result, mcp_method_not_found, mcp_result,
            mcp_tool_result,
        },
    },
    task_store::TaskProvider,
};

const MAX_MCP_REQUEST_BYTES: usize = 256 * 1024;
const CODEX_MCP_PATH: &str = "/api/codex/mcp";
const GROK_MCP_PATH: &str = "/api/grok/mcp";

/// The routers are served while the Task store is opening. Their clones
/// share bindings and pick up the runtime once the store is ready.
#[derive(Clone)]
pub(in crate::app) struct HttpMcpHosts {
    pub(super) codex: HttpMcpHost<CodexMcpBindings>,
    pub(super) claude: HttpMcpHost,
    pub(super) grok: HttpMcpHost,
    pub(super) antigravity: HttpMcpHost,
    pub(super) goose: HttpMcpHost,
    pub(super) copilot: HttpMcpHost,
    pub(super) muse: HttpMcpHost,
}

impl HttpMcpHosts {
    pub(in crate::app) fn router(&self) -> Router {
        self.codex
            .router()
            .merge(self.claude.router())
            .merge(self.grok.router())
            .merge(self.antigravity.router())
            .merge(self.goose.router())
            .merge(self.copilot.router())
            .merge(self.muse.router())
    }

    pub(in crate::app) fn new(origin: &str, signer: McpSessionSigner) -> Self {
        Self {
            codex: HttpMcpHost::codex(origin, signer.clone()),
            claude: HttpMcpHost::claude(origin, signer.clone()),
            grok: HttpMcpHost::grok(origin, signer.clone()),
            antigravity: HttpMcpHost::antigravity(origin, signer.clone()),
            goose: HttpMcpHost::goose(origin, signer.clone()),
            copilot: HttpMcpHost::copilot(origin, signer.clone()),
            muse: HttpMcpHost::muse(origin, signer),
        }
    }
}

type DiscoveryProbe<Bindings> = fn(&Bindings, &str, &str) -> bool;

#[derive(Clone)]
pub(in crate::app) struct HttpMcpHost<Bindings = TaskMcpBindings> {
    path: &'static str,
    endpoint: String,
    bindings: Bindings,
    required_provider: Option<TaskProvider>,
    discovery_probe: Option<DiscoveryProbe<Bindings>>,
    runtime: Arc<StdMutex<Option<TaskRuntime>>>,
    tools: Arc<Vec<Value>>,
}

impl<Bindings: McpBindings> HttpMcpHost<Bindings> {
    pub(in crate::app) fn router(&self) -> Router {
        Router::new()
            .route(
                self.path,
                post(serve_mcp::<Bindings>).layer(DefaultBodyLimit::max(MAX_MCP_REQUEST_BYTES)),
            )
            .with_state(self.clone())
    }

    fn new(
        path: &'static str,
        endpoint: String,
        bindings: Bindings,
        required_provider: Option<TaskProvider>,
        tools: Vec<Value>,
    ) -> Self {
        Self {
            path,
            endpoint,
            bindings,
            required_provider,
            discovery_probe: None,
            runtime: Arc::new(StdMutex::new(None)),
            tools: Arc::new(tools),
        }
    }

    pub(super) fn bindings(&self) -> Bindings {
        self.bindings.clone()
    }

    pub(super) fn tools(&self) -> &[Value] {
        &self.tools
    }

    pub(super) fn attach_runtime(&self, runtime: TaskRuntime) {
        *self
            .runtime
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(runtime);
    }

    fn runtime(&self) -> Option<TaskRuntime> {
        self.runtime
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

impl HttpMcpHost<CodexMcpBindings> {
    pub(in crate::app) fn codex(origin: &str, signer: McpSessionSigner) -> Self {
        Self::codex_with_tools(origin, signer, caffold_mcp_tools())
    }

    fn codex_with_tools(origin: &str, signer: McpSessionSigner, tools: Vec<Value>) -> Self {
        let endpoint = format!("{origin}{CODEX_MCP_PATH}");
        let bindings = CodexMcpBindings::new(endpoint.clone(), signer, &tools);
        Self::new(CODEX_MCP_PATH, endpoint, bindings, None, tools)
    }
}

impl HttpMcpHost<TaskMcpBindings> {
    fn claude(origin: &str, signer: McpSessionSigner) -> Self {
        let mut host = Self::task(origin, "/api/claude/mcp", signer, TaskProvider::Claude);
        host.discovery_probe = Some(TaskMcpBindings::accepts_discovery);
        claude::configure_mcp_tools(Arc::make_mut(&mut host.tools).as_mut_slice());
        host
    }

    pub(in crate::app) fn grok(origin: &str, signer: McpSessionSigner) -> Self {
        Self::task(origin, GROK_MCP_PATH, signer, TaskProvider::Grok)
    }

    pub(in crate::app) fn antigravity(origin: &str, signer: McpSessionSigner) -> Self {
        let mut host = Self::task(
            origin,
            "/api/antigravity/mcp",
            signer,
            TaskProvider::Antigravity,
        );
        let tools = Arc::make_mut(&mut host.tools);
        antigravity::configure_mcp_tool_loading(tools);
        host
    }

    pub(in crate::app) fn muse(origin: &str, signer: McpSessionSigner) -> Self {
        Self::task(origin, "/api/muse/mcp", signer, TaskProvider::Muse)
    }

    pub(in crate::app) fn copilot(origin: &str, signer: McpSessionSigner) -> Self {
        Self {
            discovery_probe: Some(TaskMcpBindings::accepts_discovery),
            ..Self::task(origin, "/api/copilot/mcp", signer, TaskProvider::Copilot)
        }
    }

    pub(in crate::app) fn goose(origin: &str, signer: McpSessionSigner) -> Self {
        Self {
            discovery_probe: Some(TaskMcpBindings::accepts_discovery),
            ..Self::task(origin, "/api/goose/mcp", signer, TaskProvider::Goose)
        }
    }

    fn task(
        origin: &str,
        path: &'static str,
        signer: McpSessionSigner,
        provider: TaskProvider,
    ) -> Self {
        Self::new(
            path,
            format!("{origin}{path}"),
            TaskMcpBindings::new(signer),
            Some(provider),
            caffold_mcp_tools(),
        )
    }

    pub(super) fn endpoint(&self) -> String {
        self.endpoint.clone()
    }
}

async fn serve_mcp<Bindings: McpBindings>(
    State(host): State<HttpMcpHost<Bindings>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let Some(binding) = headers
        .get(CAFFOLD_MCP_BINDING_HEADER)
        .and_then(|value| value.to_str().ok())
    else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let request = match decode_mcp_request(&body) {
        Ok(request) => request,
        Err(error) => return Json(error).into_response(),
    };
    if let McpRequest::Initialize {
        id,
        protocol_version,
    } = request
    {
        return host.initialize(binding, id, &protocol_version).await;
    }

    let Some(session) = headers.get(MCP_SESSION_ID_HEADER) else {
        if let McpRequest::Unsupported { id, method } = request
            && host
                .discovery_probe
                .is_some_and(|accepts| accepts(&host.bindings, binding, &method))
        {
            return Json(mcp_method_not_found(id, &method)).into_response();
        }
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Ok(session) = session.to_str() else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let task = match host.bindings.authorize_session(binding, session).await {
        McpSessionAuthorization::Unauthorized => return StatusCode::UNAUTHORIZED.into_response(),
        McpSessionAuthorization::Expired => return StatusCode::NOT_FOUND.into_response(),
        McpSessionAuthorization::DiscoveryOnly(reason) => Err(reason),
        McpSessionAuthorization::Task(task) => Ok(task),
    };

    let response = match request {
        McpRequest::Notification => return StatusCode::ACCEPTED.into_response(),
        McpRequest::Initialize { .. } => unreachable!("initialize returned above"),
        McpRequest::Ping { id } => mcp_result(id, json!({})),
        McpRequest::ListTools { id } => {
            // A signed session can survive the server. Wait for the Bot
            // registry to be restored before describing its tools.
            if host.required_provider == Some(TaskProvider::Claude) && host.runtime().is_none() {
                return Json(mcp_error(
                    id,
                    -32000,
                    "Caffold's Task runtime is not ready yet.",
                ))
                .into_response();
            }
            let role = host
                .bindings
                .conversation_role(binding, task.as_deref().ok());
            let tools = match role {
                ConversationRole::Task => json!(*host.tools),
                ConversationRole::Bot => {
                    json!(bot_tools(&host.tools))
                }
            };
            mcp_result(id, json!({"tools":tools}))
        }
        McpRequest::ListResources { id } if Bindings::RESOURCES.is_empty() => {
            mcp_method_not_found(id, "resources/list")
        }
        McpRequest::ListResources { id } => {
            mcp_result(id, json!({ "resources": Bindings::RESOURCES }))
        }
        McpRequest::ReadResource { id, .. } if Bindings::RESOURCES.is_empty() => {
            mcp_method_not_found(id, "resources/read")
        }
        McpRequest::ReadResource { id, uri } => {
            match Bindings::RESOURCES
                .iter()
                .find(|resource| resource.uri == uri)
            {
                Some(resource) => mcp_result(
                    id,
                    host.bindings
                        .read_resource(binding, task.as_deref().ok(), resource),
                ),
                None => mcp_error(id, -32602, "Caffold does not serve that MCP resource."),
            }
        }
        McpRequest::CallTool {
            id,
            tool,
            arguments,
        } => {
            let outcome = host.call_tool(task, &tool, arguments).await;
            mcp_result(id, mcp_tool_result(outcome))
        }
        McpRequest::Unsupported { id, method } => mcp_method_not_found(id, &method),
    };
    Json(response).into_response()
}

impl<Bindings: McpBindings> HttpMcpHost<Bindings> {
    async fn initialize(&self, binding: &str, id: Value, protocol_version: &str) -> Response {
        let Some(session) = self.bindings.initialize_session(binding).await else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        let mut result = mcp_initialize_result(protocol_version, Bindings::RESOURCES);
        if self.required_provider == Some(TaskProvider::Claude) {
            // Claude receives the session and role instructions in its hello.
            result
                .as_object_mut()
                .expect("initialize result")
                .remove("instructions");
        } else if self.bindings.conversation_role(binding, None) == ConversationRole::Bot {
            result["instructions"] = json!(bot_instructions(false));
        }
        let mut response = Json(mcp_result(id, result)).into_response();
        response.headers_mut().insert(
            HeaderName::from_static(MCP_SESSION_ID_HEADER),
            HeaderValue::from_str(&session)
                .expect("Caffold MCP session values contain only HTTP header characters"),
        );
        response
    }

    async fn call_tool(
        &self,
        task: Result<String, &str>,
        tool: &str,
        arguments: Value,
    ) -> Result<String, String> {
        let task = task?;
        let runtime = self
            .runtime()
            .ok_or_else(|| "Caffold's Task runtime is not ready yet.".to_string())?;
        runtime
            .execute_http_mcp_tool(self.required_provider, &task, tool, arguments)
            .await
    }
}

#[cfg(test)]
mod tests {
    use crate::app::tasks::board;
    use std::{
        fs,
        net::SocketAddr,
        path::{Path, PathBuf},
        process::Command,
        time::Duration,
    };

    use anyhow::Context;
    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use tokio::{
        sync::broadcast,
        time::{sleep, timeout},
    };
    use tower::ServiceExt;

    use super::*;
    use crate::{
        agent::{
            antigravity::AntigravityClient,
            browser_tools,
            claude::ClaudeClient,
            codex::{
                CodexNotification, CodexRuntimeEvent, CodexThreadClient, CodexTurnOptions,
                MockCodexResponse, NORMAL_SERVICE_TIER_ID, SocketAppServer,
                inspect_codex_installation,
            },
            grok::{GrokClient, MockLeader},
        },
        app::tasks::{
            TaskState,
            events::TaskEvents,
            push::PushService,
            routes::router,
            sessions::TaskSessions,
            test_support::{
                manage_test_thread, subscribed_installation, task_state_with_codex_client,
                task_state_with_grok, task_thread_list,
            },
        },
        fs::RootedFs,
        task_store::{ManagedTask, RunBy, TaskStore},
    };

    async fn send(
        router: Router,
        path: &str,
        binding: Option<&str>,
        session: Option<&str>,
        body: Value,
    ) -> Response {
        let mut builder = Request::builder()
            .method("POST")
            .uri(path)
            .header("content-type", "application/json");
        if let Some(binding) = binding {
            builder = builder.header(CAFFOLD_MCP_BINDING_HEADER, binding);
        }
        if let Some(session) = session {
            builder = builder.header(MCP_SESSION_ID_HEADER, session);
        }
        router
            .oneshot(builder.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap()
    }

    async fn request<Bindings: McpBindings>(
        host: &HttpMcpHost<Bindings>,
        binding: Option<&str>,
        session: Option<&str>,
        body: Value,
    ) -> Response {
        send(host.router(), host.path, binding, session, body).await
    }

    async fn response_json(response: Response) -> Value {
        serde_json::from_slice(
            &to_bytes(response.into_body(), MAX_MCP_REQUEST_BYTES)
                .await
                .unwrap(),
        )
        .unwrap()
    }

    fn session_header(response: &Response) -> String {
        response
            .headers()
            .get(MCP_SESSION_ID_HEADER)
            .and_then(|value| value.to_str().ok())
            .expect("initialize response carries an MCP session")
            .to_string()
    }

    fn initialize(protocol_version: &str) -> Value {
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": protocol_version },
        })
    }

    fn forged_thread_session() -> String {
        format!("s1.{}.{}.{}", "dGhyZWFkXzE", "B".repeat(43), "C".repeat(43))
    }

    fn rename_call(name: &str) -> Value {
        json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": { "name": "rename_current_task", "arguments": { "name": name } },
        })
    }

    struct TestSession {
        binding: String,
        session: String,
    }

    fn memory_host(origin: String) -> HttpMcpHost<CodexMcpBindings> {
        HttpMcpHost::codex(&origin, McpSessionSigner::memory())
    }

    fn persistent_host(origin: String, state_dir: PathBuf) -> HttpMcpHost<CodexMcpBindings> {
        HttpMcpHost::codex(&origin, McpSessionSigner::persistent(state_dir))
    }

    async fn initialize_codex(host: &HttpMcpHost<CodexMcpBindings>, binding: &str) -> Response {
        request(host, Some(binding), None, initialize("2025-06-18")).await
    }

    async fn bind_thread(host: &HttpMcpHost<CodexMcpBindings>, thread_id: &str) -> TestSession {
        let binding = host.bindings.begin_reattach(thread_id).await.unwrap();
        let provisional = session_header(&initialize_codex(host, &binding).await);
        host.bindings
            .commit_reattach(&binding, thread_id)
            .await
            .unwrap();

        let expired = request(
            host,
            Some(&binding),
            Some(&provisional),
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "resources/read",
                "params": { "uri": "caffold://session/ready" },
            }),
        )
        .await;
        assert_eq!(expired.status(), StatusCode::NOT_FOUND);

        let session = session_header(&initialize_codex(host, &binding).await);
        let ready = request(
            host,
            Some(&binding),
            Some(&session),
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "resources/read",
                "params": { "uri": "caffold://session/ready" },
            }),
        )
        .await;
        assert_eq!(ready.status(), StatusCode::OK);
        host.bindings
            .complete_bootstrap(&binding, thread_id)
            .await
            .unwrap();
        TestSession { binding, session }
    }

    async fn bound_request(
        host: &HttpMcpHost<CodexMcpBindings>,
        auth: &TestSession,
        body: Value,
    ) -> Response {
        request(host, Some(&auth.binding), Some(&auth.session), body).await
    }

    #[test]
    fn the_codex_address_is_named_from_the_server_origin() {
        let host = memory_host("http://127.0.0.1:5178".to_string());
        let config = host.bindings.thread_config("token");
        assert_eq!(
            config["mcp_servers.caffold"]["url"],
            "http://127.0.0.1:5178/api/codex/mcp"
        );
    }

    #[test]
    fn the_grok_address_is_named_from_the_server_origin() {
        let host = HttpMcpHost::grok("http://127.0.0.1:5178", McpSessionSigner::memory());
        assert_eq!(host.endpoint(), "http://127.0.0.1:5178/api/grok/mcp");
    }

    #[tokio::test]
    async fn routing_a_claude_task_opens_the_key_only_on_authenticated_initialization() {
        let root = tempfile::tempdir().unwrap();
        let state_dir = root.path().join("codex-mcp");
        let hosts = HttpMcpHosts::new(
            "http://127.0.0.1:5177",
            McpSessionSigner::persistent(state_dir.clone()),
        );
        let store = TaskStore::memory().unwrap();
        let thread_id = "claude-only-thread";
        store
            .claim(
                ManagedTask {
                    run_by: RunBy::Claude {
                        cwd: root.path().display().to_string(),
                        config_dir: None,
                    },
                    ..ManagedTask::new(thread_id, RunBy::Codex, None, None, None)
                },
                1,
            )
            .unwrap();
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store,
            shutdown,
        )
        .with_codex_mcp(hosts.codex.bindings());

        runtime
            .task_agent(thread_id)
            .await
            .expect("a Claude Task resolves without Codex readiness or MCP state");

        let host = hosts.claude;
        let binding = host.bindings.bind(thread_id);
        let discover = json!({"jsonrpc":"2.0","id":1,"method":"server/discover"});
        assert_eq!(
            request(&host, Some("unknown"), None, discover.clone())
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
        let answer = response_json(request(&host, Some(&binding), None, discover).await).await;
        assert_eq!(answer["error"]["code"], -32601);
        assert!(!state_dir.exists());
        let response = request(&host, Some(&binding), None, initialize("2025-06-18")).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert!(state_dir.join("signing.key").exists());
    }

    #[test]
    fn claude_adapts_only_the_two_top_level_notes_choices_for_older_clients() {
        let hosts = HttpMcpHosts::new("http://localhost", McpSessionSigner::memory());
        for name in ["create_note", "update_note_content"] {
            let claude = hosts
                .claude
                .tools()
                .iter()
                .find(|t| t["name"] == name)
                .unwrap();
            let other = hosts
                .grok
                .tools()
                .iter()
                .find(|t| t["name"] == name)
                .unwrap();
            assert!(other["inputSchema"]["oneOf"].is_array());
            assert!(claude["inputSchema"].get("oneOf").is_none());
            assert_eq!(
                claude["inputSchema"]["properties"],
                other["inputSchema"]["properties"]
            );
            assert!(
                claude["description"]
                    .as_str()
                    .unwrap()
                    .contains("exactly one")
            );
        }
    }

    #[tokio::test]
    async fn claude_pins_only_first_turn_tools_and_delivers_role_instructions_in_the_hello() {
        let hosts = HttpMcpHosts::new("http://127.0.0.1:5177", McpSessionSigner::memory());
        let host = hosts.claude;
        assert_eq!(host.endpoint(), "http://127.0.0.1:5177/api/claude/mcp");
        assert!(
            hosts
                .grok
                .tools()
                .iter()
                .all(|tool| tool["_meta"]["anthropic/alwaysLoad"].is_null())
        );
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        host.bindings.bots.register("bot");
        host.attach_runtime(state.task_runtime);
        for (id, expected) in [
            ("task", vec!["rename_current_task", "isolate_current_task"]),
            ("bot", vec!["rename_current_bot"]),
        ] {
            let binding = host.bindings.bind(id);
            let init = request(&host, Some(&binding), None, initialize("2025-06-18")).await;
            let session = session_header(&init);
            assert!(
                response_json(init).await["result"]
                    .get("instructions")
                    .is_none()
            );
            let list = json!({"jsonrpc":"2.0","id":2,"method":"tools/list"});
            let reply =
                response_json(request(&host, Some(&binding), Some(&session), list).await).await;
            let tools = reply["result"]["tools"].as_array().unwrap();
            let pinned: Vec<_> = tools
                .iter()
                .filter(|t| t["_meta"]["anthropic/alwaysLoad"] == true)
                .map(|t| t["name"].as_str().unwrap())
                .collect();
            assert_eq!(pinned, expected);
            for name in [
                "create_preview",
                "list_previews",
                "update_preview",
                "delete_preview",
            ] {
                assert_eq!(tools.iter().filter(|tool| tool["name"] == name).count(), 1);
            }
            assert_eq!(
                tools.iter().any(|t| t["name"] == "archive_task"),
                id == "bot"
            );
            assert_eq!(
                tools.iter().any(|t| t["name"] == "isolate_current_task"),
                id == "task"
            );
        }
    }

    #[tokio::test]
    async fn claude_calls_check_the_active_owner_even_for_a_signed_pair_from_a_previous_backend() {
        let root = tempfile::tempdir().unwrap();
        let signer = McpSessionSigner::memory();
        let old = HttpMcpHost::claude("http://localhost", signer.clone());
        let hosts = HttpMcpHosts::new("http://localhost", signer);
        let host = hosts.claude;
        let store = TaskStore::memory().unwrap();
        let id = "claude-task";
        let mut row = ManagedTask::new(
            id,
            RunBy::Claude {
                cwd: root.path().display().to_string(),
                config_dir: None,
            },
            None,
            None,
            None,
        );
        row.display_name = "Bound Claude".into();
        store.claim(row, 1).unwrap();
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            shutdown,
        );
        let binding = old.bindings.bind(id);
        let session =
            session_header(&request(&old, Some(&binding), None, initialize("2025-06-18")).await);
        let read = json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read_current_task_name","arguments":{}}});
        let call = |body| request(&host, Some(&binding), Some(&session), body);
        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        assert_eq!(
            response_json(call(list).await).await["error"]["code"],
            -32000
        );
        assert_eq!(
            response_json(call(read.clone()).await).await["result"]["isError"],
            true
        );
        host.attach_runtime(runtime.clone());
        hosts.codex.attach_runtime(runtime);
        let answer = response_json(call(read.clone()).await).await;
        assert_eq!(answer["result"]["content"][0]["text"], "Bound Claude");
        let cross = request(&hosts.codex, Some(&binding), Some(&session), read.clone()).await;
        assert_eq!(response_json(cross).await["result"]["isError"], true);
        let other = host.bindings.bind("other");
        assert_eq!(
            request(&host, Some(&other), Some(&session), read.clone())
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
        for name in ["read_bot_history", "archive_task", "rename_current_bot"] {
            let mut forbidden = read.clone();
            forbidden["params"]["name"] = json!(name);
            assert_eq!(
                response_json(call(forbidden).await).await["result"]["isError"],
                true
            );
        }
        store.archive(id, 2).unwrap().unwrap();
        let denied = call(read).await;
        // Claude can replay a tools/call on 404. Return a terminal MCP error.
        assert_eq!(denied.status(), StatusCode::OK);
        assert_eq!(response_json(denied).await["result"]["isError"], true);
    }

    #[tokio::test]
    async fn a_malformed_external_header_does_not_open_the_signing_key() {
        let root = tempfile::tempdir().unwrap();
        let state_dir = root.path().join("codex-mcp");
        let host = persistent_host("http://127.0.0.1:5177".to_string(), state_dir.clone());

        assert_eq!(
            request(
                &host,
                Some("not-a-caffold-capability"),
                None,
                json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );
        assert!(
            !state_dir.exists(),
            "an obviously invalid external request must not open the installation signing key"
        );
    }

    #[tokio::test]
    async fn an_unavailable_signing_key_does_not_prevent_host_startup_and_fails_closed() {
        let root = tempfile::tempdir().unwrap();
        let obstacle = root.path().join("not-a-directory");
        std::fs::write(&obstacle, b"occupied").unwrap();
        let host = persistent_host(
            "http://127.0.0.1:5177".to_string(),
            obstacle.join("codex-mcp"),
        );
        let list_tools = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" });

        assert_eq!(
            request(&host, None, None, list_tools.clone())
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            request(
                &host,
                Some(&format!("p1.{}", "a".repeat(64))),
                Some(&forged_thread_session()),
                list_tools,
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn the_grok_address_takes_only_a_bound_binding_and_refuses_forgeries() {
        let host = HttpMcpHost::grok("http://127.0.0.1:5177", McpSessionSigner::memory());
        // Grok proposes a protocol version this server does not speak. The
        // answer names one it does, and Grok follows it.
        assert_eq!(
            request(&host, None, None, initialize("2025-11-25"))
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            request(
                &host,
                Some("not-a-caffold-capability"),
                None,
                initialize("2025-11-25")
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );

        let binding = host.bindings.bind("thread_1");
        let initialized = request(&host, Some(&binding), None, initialize("2025-11-25")).await;
        assert_eq!(initialized.status(), StatusCode::OK);
        let session = session_header(&initialized);
        let response = response_json(initialized).await;
        assert_eq!(response["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(response["result"]["serverInfo"]["name"], "caffold");
        let instructions = response["result"]["instructions"]
            .as_str()
            .expect("every Grok MCP attachment carries the session instructions");
        assert!(instructions.contains(".caffold/plans/current/PLAN.md"));
        assert!(instructions.contains("/notes/<noteId>?beside=<otherNoteId>"));

        let without_session = request(
            &host,
            Some(&binding),
            None,
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
        )
        .await;
        assert_eq!(without_session.status(), StatusCode::UNAUTHORIZED);
        let forged = request(
            &host,
            Some(&binding),
            Some(&forged_thread_session()),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
        )
        .await;
        assert_eq!(forged.status(), StatusCode::UNAUTHORIZED);

        let tools = response_json(
            request(
                &host,
                Some(&binding),
                Some(&session),
                json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }),
            )
            .await,
        )
        .await;
        assert_eq!(tools["result"]["tools"], json!(caffold_mcp_tools()));
    }

    #[tokio::test]
    async fn muse_requires_its_own_task_binding_and_matching_signed_session() {
        let signer = McpSessionSigner::memory();
        let other = HttpMcpHost::copilot("http://localhost", signer.clone());
        let host = HttpMcpHost::muse("http://localhost", signer);
        let foreign = other.bindings.bind("other");
        let response = request(&host, Some(&foreign), None, initialize("2025-06-18")).await;

        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

        let first = host.bindings.bind("first");
        let initialized = request(&host, Some(&first), None, initialize("2025-06-18")).await;
        assert_eq!(initialized.status(), StatusCode::OK);
        let session = session_header(&initialized);
        let list = json!({"jsonrpc":"2.0","id":2,"method":"tools/list"});

        let invalid = request(
            &host,
            Some(&first),
            Some(&forged_thread_session()),
            list.clone(),
        )
        .await;

        assert_eq!(invalid.status(), StatusCode::UNAUTHORIZED);

        let second = host.bindings.bind("second");
        let mismatched = request(&host, Some(&second), Some(&session), list.clone()).await;
        assert_eq!(mismatched.status(), StatusCode::UNAUTHORIZED);

        let accepted = request(&host, Some(&first), Some(&session), list).await;
        assert_eq!(accepted.status(), StatusCode::OK);
        assert_eq!(
            response_json(accepted).await["result"]["tools"],
            json!(caffold_mcp_tools())
        );
    }

    #[tokio::test]
    async fn antigravity_lists_only_rename_and_isolate_for_eager_loading() {
        let host = HttpMcpHost::antigravity("http://localhost", McpSessionSigner::memory());
        let binding = host.bindings.bind("antigravity-task");
        let initialized = request(&host, Some(&binding), None, initialize("2025-06-18")).await;
        let session = session_header(&initialized);
        let listed = request(
            &host,
            Some(&binding),
            Some(&session),
            json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
        )
        .await;
        let response = response_json(listed).await;
        let tools = response["result"]["tools"].as_array().unwrap();
        let mut eager = Vec::new();
        for tool in tools {
            if let Some(flag) = tool["_meta"].get("antigravity/alwaysLoad") {
                assert_eq!(flag, true);
                eager.push(tool["name"].as_str().unwrap());
            }
        }
        eager.sort_unstable();
        assert_eq!(eager, ["isolate_current_task", "rename_current_task"]);
    }

    #[test]
    fn each_http_provider_advertises_the_same_browser_contract() {
        let origin = "http://localhost";
        let signer = McpSessionSigner::memory();
        let codex = HttpMcpHost::codex(origin, signer.clone());
        let grok = HttpMcpHost::grok(origin, signer.clone());
        let antigravity = HttpMcpHost::antigravity(origin, signer.clone());
        let copilot = HttpMcpHost::copilot(origin, signer.clone());

        let muse = HttpMcpHost::muse(origin, signer);

        for catalog in [
            codex.tools,
            grok.tools,
            antigravity.tools,
            copilot.tools,
            muse.tools,
        ] {
            for expected in browser_tools::definitions() {
                let definition = catalog
                    .iter()
                    .find(|tool| tool["name"] == expected["name"])
                    .unwrap();
                assert_eq!(definition["inputSchema"], expected["inputSchema"]);
                assert_eq!(definition["description"], expected["description"]);
            }
        }
    }

    #[tokio::test]
    async fn a_bound_browser_call_creates_only_a_host_managed_profile() {
        use crate::app::browser_use::BrowserUse;

        let data = tempfile::tempdir().unwrap();
        let host = memory_host("http://localhost".into());
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("browser-caller", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();

        let (shutdown, _) = broadcast::channel(1);
        host.attach_runtime(
            TaskRuntime::for_tests(
                ClaudeClient::mock().0,
                GrokClient::unreachable(),
                AntigravityClient::uninstalled(),
                TaskSessions::default(),
                TaskEvents::default(),
                store,
                shutdown,
            )
            .with_browser(Some(BrowserUse::new(data.path()).unwrap())),
        );
        let session = bind_thread(&host, "browser-caller").await;

        let request = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "save_browser_profile",
                "arguments": { "name": "Work", "purpose": "Ordering" }
            }
        });
        let save = response_json(bound_request(&host, &session, request).await).await;
        assert_eq!(save["result"]["isError"], false, "{save}");

        let profile: Value =
            serde_json::from_str(save["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(profile["name"], "Work");
        let directory = Path::new(profile["directory"].as_str().unwrap());
        assert!(directory.starts_with(data.path().join("browser-use/profiles")));

        let request = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "request_browser_secret",
                "arguments": { "taskId": "another-task" }
            }
        });
        let rejected = response_json(bound_request(&host, &session, request).await).await;
        assert_eq!(rejected["result"]["isError"], true);
    }

    #[test]
    fn other_http_catalogs_omit_antigravity_loading_hints() {
        let origin = "http://localhost";
        let signer = McpSessionSigner::memory();
        let codex = HttpMcpHost::codex(origin, signer.clone());
        let grok = HttpMcpHost::grok(origin, signer.clone());
        let copilot = HttpMcpHost::copilot(origin, signer.clone());
        let muse = HttpMcpHost::muse(origin, signer);

        for (path, tools) in [
            (codex.path, codex.tools),
            (grok.path, grok.tools),
            (copilot.path, copilot.tools),
            (muse.path, muse.tools),
        ] {
            for tool in tools.iter() {
                assert!(
                    tool["_meta"].get("antigravity/alwaysLoad").is_none(),
                    "{path}: {}",
                    tool["name"]
                );
            }
        }
    }

    #[tokio::test]
    async fn discovery_accepts_only_a_caffold_issued_binding() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let token = host.bindings.begin_pending().await.unwrap();
        let initialize = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-06-18" },
        });

        assert_eq!(
            request(&host, None, None, initialize.clone())
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            request(
                &host,
                Some("not-a-caffold-capability"),
                None,
                initialize.clone()
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );

        let initialized = request(&host, Some(&token), None, initialize).await;
        let session = session_header(&initialized);
        let response = response_json(initialized).await;
        assert_eq!(response["result"]["serverInfo"]["name"], "caffold");
        assert_eq!(
            response["result"]["capabilities"],
            json!({ "tools": {}, "resources": {} })
        );
        let instructions = response["result"]["instructions"]
            .as_str()
            .expect("every Codex MCP attachment carries the session instructions");
        assert!(instructions.contains(".caffold/plans/current/PLAN.md"));
        assert!(instructions.contains(".caffold/plans/current/CHECKLIST.md"));
        assert!(instructions.contains("Do not create these files merely"));
        assert!(instructions.contains("Checked items do not by themselves resolve"));
        assert!(instructions.contains("/notes/<noteId>?beside=<otherNoteId>"));
        assert!(!instructions.contains("collaborationMode"));

        let response = response_json(
            request(
                &host,
                Some(&token),
                Some(&session),
                json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            )
            .await,
        )
        .await;
        assert_eq!(response["result"]["tools"], json!(caffold_mcp_tools()));
        assert_eq!(
            response["result"]["tools"][0]["name"],
            "rename_current_task"
        );
    }

    #[tokio::test]
    async fn only_bot_mcp_initialization_carries_files_guidance() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        host.bindings.bots.register("bot");
        let binding = host.bindings.begin_reattach("bot").await.unwrap();
        let init = response_json(initialize_codex(&host, &binding).await).await;
        assert_eq!(init["result"]["instructions"], bot_instructions(false));

        host.bindings
            .commit_reattach(&binding, "bot")
            .await
            .unwrap();
        let renewed = response_json(initialize_codex(&host, &binding).await).await;
        assert_eq!(renewed["result"]["instructions"], bot_instructions(false));

        let task = host.bindings.begin_pending().await.unwrap();
        let init = response_json(initialize_codex(&host, &task).await).await;
        assert!(
            !init["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("`files/`")
        );
    }

    /// Each address issues sessions only for the bindings its own agent was
    /// given. A signed session is checked with the one installation key
    /// wherever it arrives, so the two addresses are names, not an isolation
    /// boundary.
    #[tokio::test]
    async fn a_binding_initializes_only_at_its_own_agents_address() {
        let signer = McpSessionSigner::memory();
        let grok = HttpMcpHost::grok("http://127.0.0.1:5177", signer.clone());
        let codex = HttpMcpHost::codex("http://127.0.0.1:5177", signer);
        let grok_binding = grok.bindings.bind("thread_grok");
        let codex_binding = codex.bindings().begin_pending().await.unwrap();

        assert_eq!(
            send(
                codex.router(),
                "/api/codex/mcp",
                Some(&grok_binding),
                None,
                initialize("2025-06-18"),
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            request(&grok, Some(&codex_binding), None, initialize("2025-06-18"))
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );

        let session = session_header(
            &request(&grok, Some(&grok_binding), None, initialize("2025-06-18")).await,
        );
        assert_eq!(
            send(
                codex.router(),
                "/api/codex/mcp",
                Some(&grok_binding),
                Some(&session),
                json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            )
            .await
            .status(),
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn copilot_discovery_precedes_initialize_only_for_its_own_registered_binding() {
        check_discovery(HttpMcpHost::copilot(
            "http://localhost",
            McpSessionSigner::memory(),
        ))
        .await;
    }

    #[tokio::test]
    async fn goose_discovery_precedes_initialize_only_for_its_own_registered_binding() {
        check_discovery(HttpMcpHost::goose(
            "http://localhost",
            McpSessionSigner::memory(),
        ))
        .await;
    }

    async fn check_discovery(host: HttpMcpHost) {
        let binding = host.bindings.bind("registered-task");
        let discover = json!({"jsonrpc":"2.0","id":9,"method":"server/discover"});
        let send_discovery = |key: String, session: Option<String>| {
            let host = host.clone();
            let discover = discover.clone();
            async move {
                send(
                    host.router(),
                    host.path,
                    Some(&key),
                    session.as_deref(),
                    discover,
                )
                .await
            }
        };

        let response = send_discovery(binding.clone(), None).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert!(!response.headers().contains_key(MCP_SESSION_ID_HEADER));
        assert_eq!(response_json(response).await["error"]["code"], -32601);

        for (key, session) in [
            (binding.clone(), Some("unsigned".into())),
            ("unknown".into(), None),
        ] {
            assert_eq!(
                send_discovery(key, session).await.status(),
                StatusCode::UNAUTHORIZED
            );
        }

        let other = HttpMcpHost::antigravity("http://localhost", McpSessionSigner::memory());
        let other_binding = other.bindings.bind("antigravity-task");
        assert_eq!(
            send_discovery(other_binding.clone(), None).await.status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            send(
                other.router(),
                other.path,
                Some(&other_binding),
                None,
                discover.clone()
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );

        host.bindings.release(&binding);
        assert_eq!(
            send_discovery(binding, None).await.status(),
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn copilot_requires_a_session_for_other_unknown_methods() {
        let host = HttpMcpHost::copilot("http://localhost", McpSessionSigner::memory());
        let binding = host.bindings.bind("copilot-task");
        let probe = json!({ "jsonrpc": "2.0", "id": 9, "method": "prompts/list" });

        let response = request(&host, Some(&binding), None, probe).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn copilot_discovery_rejects_a_present_non_text_session_header() {
        let host = HttpMcpHost::copilot("http://localhost", McpSessionSigner::memory());
        let binding = host.bindings.bind("copilot-task");
        let probe = Request::post("/api/copilot/mcp")
            .header(CAFFOLD_MCP_BINDING_HEADER, binding)
            .header(
                MCP_SESSION_ID_HEADER,
                HeaderValue::from_bytes(&[0x80]).unwrap(),
            )
            .body(Body::from(
                r#"{"jsonrpc":"2.0","id":9,"method":"server/discover"}"#,
            ))
            .unwrap();

        let response = host.router().oneshot(probe).await.unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn another_installations_capability_is_rejected() {
        let endpoint = "http://127.0.0.1:5177";
        let first_state = tempfile::tempdir().unwrap();
        let other_state = tempfile::tempdir().unwrap();
        let first = persistent_host(endpoint.to_string(), first_state.path().to_path_buf());
        let other = persistent_host(endpoint.to_string(), other_state.path().to_path_buf());
        let auth = bind_thread(&first, "thread_1").await;

        assert_eq!(
            request(
                &other,
                Some(&auth.binding),
                Some(&auth.session),
                json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn binding_and_session_headers_are_not_independently_authorizing() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let first = bind_thread(&host, "thread_1").await;
        let second = bind_thread(&host, "thread_2").await;
        let list_tools = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" });

        assert_eq!(
            request(&host, Some(&first.binding), None, list_tools.clone())
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            request(&host, None, Some(&first.session), list_tools.clone())
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            request(
                &host,
                Some(&first.binding),
                Some(&second.session),
                list_tools.clone(),
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            request(
                &host,
                Some(&first.binding),
                Some(&forged_thread_session()),
                list_tools,
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn every_task_scoped_tool_uses_the_same_transport_authentication() {
        let host = memory_host("http://127.0.0.1:5177".to_string());

        for tool in caffold_mcp_tools() {
            let call = json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": tool["name"],
                    "arguments": {},
                },
            });
            assert_eq!(
                request(&host, None, None, call.clone()).await.status(),
                StatusCode::UNAUTHORIZED
            );
            assert_eq!(
                request(&host, Some("not-a-caffold-capability"), None, call)
                    .await
                    .status(),
                StatusCode::UNAUTHORIZED
            );
        }
    }

    #[tokio::test]
    async fn a_new_thread_promotes_its_bootstrap_session_before_task_tools_are_authorized() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let binding = host.bindings.begin_pending().await.unwrap();
        let initialize = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-06-18" },
        });

        let provisional = request(&host, Some(&binding), None, initialize.clone()).await;
        assert_eq!(provisional.status(), StatusCode::OK);
        let provisional_session = provisional
            .headers()
            .get("mcp-session-id")
            .and_then(|value| value.to_str().ok())
            .expect("initialize issues a provisional MCP session")
            .to_string();

        host.bindings
            .bind_pending(&binding, "thread_1")
            .await
            .unwrap();
        let expired = request(
            &host,
            Some(&binding),
            Some(&provisional_session),
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "resources/read",
                "params": { "uri": "caffold://session/ready" },
            }),
        )
        .await;
        assert_eq!(expired.status(), StatusCode::NOT_FOUND);

        let promoted = request(&host, Some(&binding), None, initialize).await;
        assert_eq!(promoted.status(), StatusCode::OK);
        let thread_session = session_header(&promoted);
        assert_ne!(thread_session, provisional_session);

        let ready = request(
            &host,
            Some(&binding),
            Some(&thread_session),
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "resources/read",
                "params": { "uri": "caffold://session/ready" },
            }),
        )
        .await;
        assert_eq!(ready.status(), StatusCode::OK);
        assert_eq!(
            response_json(ready).await["result"]["contents"][0]["text"],
            "ready"
        );
        host.bindings
            .complete_bootstrap(&binding, "thread_1")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn an_existing_binding_survives_a_backend_generation_replacement() {
        let endpoint = "http://127.0.0.1:5177";
        let state = tempfile::tempdir().unwrap();
        let first_host = persistent_host(endpoint.to_string(), state.path().to_path_buf());
        let auth = bind_thread(&first_host, "thread_1").await;
        let list_tools = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" });

        assert_eq!(
            bound_request(&first_host, &auth, list_tools.clone())
                .await
                .status(),
            StatusCode::OK
        );

        let replacement_host = persistent_host(endpoint.to_string(), state.path().to_path_buf());
        assert_eq!(
            bound_request(&replacement_host, &auth, list_tools)
                .await
                .status(),
            StatusCode::OK,
            "a backend replacement must retain the exact Task capability used by the live MCP client"
        );
    }

    #[tokio::test]
    async fn reattachment_keeps_old_connections_alive_until_task_deletion() {
        let endpoint = "http://127.0.0.1:5177";
        let state = tempfile::tempdir().unwrap();
        let first = persistent_host(endpoint.to_string(), state.path().to_path_buf());
        let old = bind_thread(&first, "thread_1").await;
        let replacement = persistent_host(endpoint.to_string(), state.path().to_path_buf());
        let current = bind_thread(&replacement, "thread_1").await;
        let list_tools = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" });

        for auth in [&old, &current] {
            assert_eq!(
                bound_request(&replacement, auth, list_tools.clone())
                    .await
                    .status(),
                StatusCode::OK
            );
        }

        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            shutdown,
        );
        runtime.install_test_client(1, client.clone()).await;
        replacement.attach_runtime(runtime);
        assert!(store.delete("thread_1").unwrap());

        for auth in [&old, &current] {
            let response = response_json(
                bound_request(
                    &replacement,
                    auth,
                    json!({
                        "jsonrpc": "2.0",
                        "id": 3,
                        "method": "tools/call",
                        "params": {
                            "name": "rename_current_task",
                            "arguments": { "name": "Must not be applied" },
                        },
                    }),
                )
                .await,
            )
            .await;
            assert_eq!(response["result"]["isError"], true);
            assert!(
                response["result"]["content"][0]["text"]
                    .as_str()
                    .unwrap()
                    .contains("only rename tasks that it manages")
            );
        }
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn authenticated_transport_handles_non_tool_mcp_frames() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let token = host.bindings.begin_pending().await.unwrap();
        let session = session_header(&initialize_codex(&host, &token).await);

        let malformed =
            response_json(request(&host, Some(&token), Some(&session), json!([])).await).await;
        assert_eq!(malformed["error"]["code"], -32600);

        let notification = request(
            &host,
            Some(&token),
            Some(&session),
            json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        )
        .await;
        assert_eq!(notification.status(), StatusCode::ACCEPTED);

        let ping = response_json(
            request(
                &host,
                Some(&token),
                Some(&session),
                json!({ "jsonrpc": "2.0", "id": 7, "method": "ping" }),
            )
            .await,
        )
        .await;
        assert_eq!(ping["result"], json!({}));

        let resources = response_json(
            request(
                &host,
                Some(&token),
                Some(&session),
                json!({ "jsonrpc": "2.0", "id": 8, "method": "resources/list" }),
            )
            .await,
        )
        .await;
        assert_eq!(
            resources["result"]["resources"],
            json!([{
                "uri": "caffold://session/ready",
                "name": "Caffold MCP session readiness",
                "description": "Internal readiness probe for a Caffold-owned MCP transport session.",
                "mimeType": "text/plain"
            }])
        );

        let unknown_resource = response_json(
            request(
                &host,
                Some(&token),
                Some(&session),
                json!({
                    "jsonrpc": "2.0",
                    "id": 9,
                    "method": "resources/read",
                    "params": { "uri": "caffold://unknown" },
                }),
            )
            .await,
        )
        .await;
        assert_eq!(unknown_resource["error"]["code"], -32602);

        let unsupported = response_json(
            request(
                &host,
                Some(&token),
                Some(&session),
                json!({ "jsonrpc": "2.0", "id": 10, "method": "prompts/list" }),
            )
            .await,
        )
        .await;
        assert_eq!(unsupported["error"]["code"], -32601);
    }

    #[tokio::test]
    async fn the_grok_address_handles_non_tool_mcp_frames() {
        let host = HttpMcpHost::grok("http://127.0.0.1:5177", McpSessionSigner::memory());
        let binding = host.bindings.bind("thread_1");
        let session =
            session_header(&request(&host, Some(&binding), None, initialize("2025-06-18")).await);

        let malformed =
            response_json(request(&host, Some(&binding), Some(&session), json!([])).await).await;
        assert_eq!(malformed["error"]["code"], -32600);

        let notification = request(
            &host,
            Some(&binding),
            Some(&session),
            json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        )
        .await;
        assert_eq!(notification.status(), StatusCode::ACCEPTED);

        let ping = response_json(
            request(
                &host,
                Some(&binding),
                Some(&session),
                json!({ "jsonrpc": "2.0", "id": 7, "method": "ping" }),
            )
            .await,
        )
        .await;
        assert_eq!(ping["result"], json!({}));

        let unsupported = response_json(
            request(
                &host,
                Some(&binding),
                Some(&session),
                json!({ "jsonrpc": "2.0", "id": 8, "method": "prompts/list" }),
            )
            .await,
        )
        .await;
        assert_eq!(unsupported["error"]["code"], -32601);
    }

    #[tokio::test]
    async fn the_grok_address_serves_no_resources() {
        let host = HttpMcpHost::grok("http://127.0.0.1:5177", McpSessionSigner::memory());
        let binding = host.bindings.bind("thread_1");
        let initialized = request(&host, Some(&binding), None, initialize("2025-06-18")).await;
        let session = session_header(&initialized);
        assert_eq!(
            response_json(initialized).await["result"]["capabilities"],
            json!({ "tools": {} })
        );

        for body in [
            json!({ "jsonrpc": "2.0", "id": 4, "method": "resources/list" }),
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "resources/read",
                "params": { "uri": "caffold://session/ready" },
            }),
        ] {
            let id = body["id"].clone();
            let answer =
                response_json(request(&host, Some(&binding), Some(&session), body).await).await;
            assert_eq!(answer["id"], id);
            assert_eq!(answer["error"]["code"], -32601, "{answer}");
        }
    }

    #[tokio::test]
    async fn a_pending_connection_cannot_execute_a_task_tool() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let token = host.bindings.begin_pending().await.unwrap();
        let session = session_header(&initialize_codex(&host, &token).await);
        let response = response_json(
            request(
                &host,
                Some(&token),
                Some(&session),
                json!({
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "tools/call",
                    "params": {
                        "name": "rename_current_task",
                        "arguments": { "name": "Too soon" },
                    },
                }),
            )
            .await,
        )
        .await;
        assert_eq!(response["result"]["isError"], true);
        assert!(
            response["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("not bound")
        );
    }

    #[tokio::test]
    async fn a_bound_connection_waits_for_the_task_runtime() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let auth = bind_thread(&host, "thread_1").await;
        let response = response_json(
            bound_request(
                &host,
                &auth,
                json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {
                        "name": "rename_current_task",
                        "arguments": { "name": "Too early" },
                    },
                }),
            )
            .await,
        )
        .await;

        assert_eq!(response["result"]["isError"], true);
        assert!(
            response["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("runtime is not ready")
        );
    }

    #[tokio::test]
    async fn a_tool_call_at_the_grok_address_waits_for_the_task_runtime() {
        let host = HttpMcpHost::grok("http://127.0.0.1:5177", McpSessionSigner::memory());
        let binding = host.bindings.bind("thread_1");
        let session =
            session_header(&request(&host, Some(&binding), None, initialize("2025-06-18")).await);

        let response = response_json(
            request(
                &host,
                Some(&binding),
                Some(&session),
                rename_call("Too early"),
            )
            .await,
        )
        .await;

        assert_eq!(response["result"]["isError"], true);
        assert!(
            response["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("runtime is not ready")
        );
    }

    #[tokio::test]
    async fn a_signed_grok_session_cannot_run_tools_after_its_task_is_deleted() {
        let host = HttpMcpHost::grok("http://localhost", McpSessionSigner::memory());
        let store = TaskStore::memory().unwrap();
        let task = "grok-task";
        store
            .claim(
                ManagedTask::new(
                    task,
                    RunBy::Grok {
                        cwd: "/project".into(),
                    },
                    None,
                    None,
                    None,
                ),
                1,
            )
            .unwrap();
        let (shutdown, _) = broadcast::channel(1);
        host.attach_runtime(TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            shutdown,
        ));
        let binding = host.bindings.bind(task);
        let initialized = request(&host, Some(&binding), None, initialize("2025-06-18")).await;
        let session = session_header(&initialized);
        host.bindings.release(&binding);
        assert!(store.delete(task).unwrap());

        let response = request(
            &host,
            Some(&binding),
            Some(&session),
            rename_call("Deleted"),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response_json(response).await,
            json!({
                "jsonrpc": "2.0", "id": 4,
                "result": {
                    "isError": true,
                    "content": [{ "type": "text", "text": "Caffold does not manage this Task" }]
                }
            })
        );
        assert!(store.get(task).unwrap().is_none());
    }

    #[tokio::test]
    async fn a_claude_task_cannot_use_the_grok_address() {
        let root = tempfile::tempdir().unwrap();
        let host = HttpMcpHost::grok("http://127.0.0.1:5177", McpSessionSigner::memory());
        let store = TaskStore::memory().unwrap();
        let thread_id = "claude-thread";
        store
            .claim(
                ManagedTask {
                    run_by: RunBy::Claude {
                        cwd: root.path().display().to_string(),
                        config_dir: None,
                    },
                    ..ManagedTask::new(thread_id, RunBy::Codex, None, None, None)
                },
                1,
            )
            .unwrap();
        let (shutdown, _) = broadcast::channel(1);
        host.attach_runtime(TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            shutdown,
        ));
        let binding = host.bindings.bind(thread_id);
        let session =
            session_header(&request(&host, Some(&binding), None, initialize("2025-06-18")).await);

        let response = response_json(
            request(
                &host,
                Some(&binding),
                Some(&session),
                rename_call("Must not be applied"),
            )
            .await,
        )
        .await;

        assert_eq!(response["result"]["isError"], true);
        assert!(
            response["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("This MCP endpoint belongs to another agent")
        );
        assert_ne!(
            store.get(thread_id).unwrap().unwrap().display_name,
            "Must not be applied"
        );
    }

    #[tokio::test]
    async fn a_binding_cannot_be_redirected_by_model_supplied_task_identity() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let store = TaskStore::memory().unwrap();
        for thread_id in ["thread_1", "thread_2"] {
            store
                .claim(
                    ManagedTask::new(thread_id, RunBy::Codex, None, None, None),
                    1,
                )
                .unwrap();
        }
        let client = CodexThreadClient::mock(Vec::new());
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            shutdown,
        );
        runtime.install_test_client(1, client.clone()).await;
        host.attach_runtime(runtime);
        let auth = bind_thread(&host, "thread_1").await;

        let response = response_json(
            bound_request(
                &host,
                &auth,
                json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {
                        "name": "rename_current_task",
                        "arguments": {
                            "name": "Redirected",
                            "threadId": "thread_2",
                        },
                    },
                }),
            )
            .await,
        )
        .await;

        assert_eq!(response["result"]["isError"], true);
        assert!(client.mock_requests().await.is_empty());
        assert_ne!(
            store.get("thread_1").unwrap().unwrap().display_name,
            "Redirected"
        );
        assert_ne!(
            store.get("thread_2").unwrap().unwrap().display_name,
            "Redirected"
        );
    }

    #[tokio::test]
    async fn a_deleted_task_cannot_be_mutated_through_an_older_session() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            shutdown,
        );
        runtime.install_test_client(1, client.clone()).await;
        host.attach_runtime(runtime);
        let auth = bind_thread(&host, "thread_1").await;
        assert!(store.delete("thread_1").unwrap());

        let response = response_json(
            bound_request(
                &host,
                &auth,
                json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {
                        "name": "rename_current_task",
                        "arguments": { "name": "Must not be applied" },
                    },
                }),
            )
            .await,
        )
        .await;

        assert_eq!(response["result"]["isError"], true);
        assert!(
            response["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("only rename tasks that it manages")
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn an_archived_task_cannot_be_mutated_through_an_older_session() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            shutdown,
        );
        runtime.install_test_client(1, client.clone()).await;
        host.attach_runtime(runtime);
        let auth = bind_thread(&host, "thread_1").await;
        store.archive("thread_1", 2).unwrap().unwrap();

        let response = response_json(
            bound_request(
                &host,
                &auth,
                json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {
                        "name": "isolate_current_task",
                        "arguments": {
                            "taskName": "Must not be applied",
                            "branchName": "must-not-be-applied",
                        },
                    },
                }),
            )
            .await,
        )
        .await;

        assert_eq!(response["result"]["isError"], true);
        assert!(
            response["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("only isolate a task that it manages")
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn a_bound_connection_runs_the_same_managed_task_tool_logic() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let client =
            CodexThreadClient::mock(vec![MockCodexResponse::ok("thread/name/set", json!({}))]);
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            shutdown,
        );
        runtime.install_test_client(1, client.clone()).await;
        host.attach_runtime(runtime);
        let auth = bind_thread(&host, "thread_1").await;

        let response = response_json(
            bound_request(
                &host,
                &auth,
                json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {
                        "name": "rename_current_task",
                        "arguments": { "name": "Codex MCP task" },
                    },
                }),
            )
            .await,
        )
        .await;

        assert_eq!(response["result"]["isError"], false);
        assert_eq!(
            response["result"]["content"][0]["text"],
            "Renamed the current Caffold task to `Codex MCP task`."
        );
        assert_eq!(
            store.get("thread_1").unwrap().unwrap().display_name,
            "Codex MCP task"
        );
        assert_eq!(
            client.mock_requests().await,
            [(
                "thread/name/set".to_string(),
                json!({ "threadId": "thread_1", "name": "Codex MCP task" }),
            )]
        );

        let legacy_response = response_json(
            bound_request(
                &host,
                &auth,
                json!({
                    "jsonrpc": "2.0",
                    "id": 5,
                    "method": "tools/call",
                    "params": {
                        "name": "rename_current_thread",
                        "arguments": { "name": "Legacy alias must stay dynamic" },
                    },
                }),
            )
            .await,
        )
        .await;
        assert_eq!(legacy_response["result"]["isError"], true);
        assert_eq!(
            legacy_response["result"]["content"][0]["text"],
            "Caffold does not serve the tool `rename_current_thread`."
        );
        assert_eq!(client.mock_requests().await.len(), 1);
    }

    #[tokio::test]
    async fn a_bound_connection_keeps_notes_for_its_task_without_asking_codex() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("findings.md");
        fs::write(&file, "# Findings from file\n").unwrap();
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("thread_1", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            shutdown,
        )
        .with_filesystem(Arc::new(RootedFs::new(root.path()).unwrap()));
        runtime.install_test_client(1, client.clone()).await;
        host.attach_runtime(runtime);
        let managed = bind_thread(&host, "thread_1").await;
        let unmanaged = bind_thread(&host, "thread_2").await;
        let create_note = json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "create_note",
                "arguments": { "name": "Codex findings", "content": "# Findings\n" },
            },
        });

        let created =
            response_json(bound_request(&host, &managed, create_note.clone()).await).await;
        assert_eq!(created["result"]["isError"], false, "{created}");
        let answer: Value =
            serde_json::from_str(created["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        let note = store
            .read(|tables| tables.note(answer["noteId"].as_str().unwrap()))
            .unwrap()
            .expect("the Note is stored");
        assert_eq!(note.created_by_task_id, "thread_1");

        let from_file = json!({
            "jsonrpc": "2.0", "id": 7, "method": "tools/call",
            "params": {"name": "create_note", "arguments": {"name": "File", "contentPath": file}},
        });
        let created = response_json(bound_request(&host, &managed, from_file.clone()).await).await;
        assert_eq!(created["result"]["isError"], false, "{created}");
        let answer: Value =
            serde_json::from_str(created["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        let note = store
            .read(|tables| tables.note(answer["noteId"].as_str().unwrap()))
            .unwrap()
            .unwrap();
        assert_eq!(note.content, "# Findings from file\n");
        assert_eq!(note.created_by_task_id, "thread_1");

        let refused = response_json(bound_request(&host, &unmanaged, from_file).await).await;
        assert_eq!(refused["result"]["isError"], true);
        assert_eq!(
            refused["result"]["content"][0]["text"],
            "Caffold only serves Notes to a task that it manages."
        );
        assert_eq!(
            store.read(|tables| tables.note_summaries()).unwrap().len(),
            2
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn a_managed_task_reads_and_restores_note_versions_over_mcp() {
        let host = memory_host("http://127.0.0.1:5177".into());
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("writer", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let (shutdown, _) = broadcast::channel(1);
        host.attach_runtime(TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store,
            shutdown,
        ));
        let session = bind_thread(&host, "writer").await;
        let catalog = response_json(
            bound_request(
                &host,
                &session,
                json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
            )
            .await,
        )
        .await;
        let tools = catalog["result"]["tools"].as_array().unwrap();
        assert!(tools.iter().any(|t| t["name"] == "list_note_versions"));
        assert!(tools.iter().any(|t| t["name"] == "read_note_version"));

        let call = async |name: &str, arguments: Value| -> Value {
            let response = response_json(bound_request(&host, &session,
                json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":name,"arguments":arguments}})).await).await;
            assert_eq!(response["result"]["isError"], false, "{response}");
            serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap()
        };

        let created = call("create_note", json!({"name":"History","content":"first"})).await;
        let id = &created["noteId"];
        let updated = call(
            "update_note_content",
            json!({"noteId":id,"expectedContentVersion":1,"content":"second"}),
        )
        .await;
        assert_eq!(updated["contentVersion"], 2);

        let listed = call("list_note_versions", json!({"noteId":id})).await;
        assert_eq!(listed["versions"][0]["contentVersion"], 2);
        assert_eq!(listed["versions"][1]["changedByTaskId"], "writer");
        let past = call("read_note_version", json!({"noteId":id,"contentVersion":1})).await;
        assert_eq!(past["content"], "first");

        let current = call("read_note", json!({"noteId":id})).await;
        let restored = call("update_note_content",json!({"noteId":id, "expectedContentVersion":current["contentVersion"],"content":past["content"]})).await;
        assert_eq!(restored["contentVersion"], 3);
        let latest = call("read_note", json!({"noteId":id})).await;
        assert_eq!(latest["content"], "first");
        let previous = call("read_note_version", json!({"noteId":id,"contentVersion":2})).await;
        assert_eq!(previous["content"], "second");
        let oldest = call("read_note_version", json!({"noteId":id,"contentVersion":1})).await;
        assert_eq!(oldest["content"], "first");
    }

    #[tokio::test]
    async fn task_management_uses_the_bound_caller_and_returns_structured_errors() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        state
            .task_store
            .claim(
                ManagedTask::new("caller", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let host = memory_host("http://127.0.0.1:5177".into());
        host.attach_runtime(state.task_runtime);
        let session = bind_thread(&host, "caller").await;

        let listing = response_json(
            bound_request(
                &host,
                &session,
                json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
            )
            .await,
        )
        .await;
        let tools = listing["result"]["tools"].as_array().unwrap();
        let send = tools
            .iter()
            .find(|t| t["name"] == "send_task_prompt")
            .unwrap();
        let schema = &send["inputSchema"];
        assert_eq!(schema["required"], json!(["taskId", "prompt"]));
        assert!(schema["properties"].get("expectedTurnId").is_none());
        assert_eq!(schema["additionalProperties"], false);
        assert_eq!(schema["properties"]["model"]["type"], "string");
        assert_eq!(schema["properties"]["permissionMode"]["type"], "string");
        assert_eq!(
            schema["properties"]["muteCompletionPush"]["type"],
            "boolean"
        );
        let send_bot = tools
            .iter()
            .find(|t| t["name"] == "send_bot_prompt")
            .unwrap();
        assert_eq!(
            send_bot["inputSchema"]["properties"]["muteCompletionPush"]["type"],
            "boolean"
        );
        for (name, key) in [
            ("update_task_agent_settings", "taskId"),
            ("update_bot_agent_settings", "botId"),
        ] {
            let tool = tools.iter().find(|tool| tool["name"] == name).unwrap();
            let schema = &tool["inputSchema"];
            assert_eq!(schema["required"], json!([key]));
            assert_eq!(schema["additionalProperties"], false);
            assert_eq!(schema["minProperties"], 2);
            assert_eq!(schema["maxProperties"], 2);
            assert_eq!(schema["properties"].as_object().unwrap().len(), 5);
            for property in [key, "model", "effort", "speed", "permissionMode"] {
                assert_eq!(schema["properties"][property]["type"], "string");
            }
        }
        let create = tools
            .iter()
            .find(|tool| tool["name"] == "create_task")
            .unwrap();
        assert_eq!(create["inputSchema"]["required"], json!([]));
        assert_eq!(create["inputSchema"]["properties"]["cwd"]["type"], "string");
        assert_eq!(
            create["inputSchema"]["properties"]["permissionMode"]["type"],
            "string"
        );
        assert!(schema.get("oneOf").is_none());

        let call = json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_sections","arguments":{}}});
        let result = response_json(bound_request(&host, &session, call).await).await;
        assert_eq!(result["result"]["isError"], false);
        let body: Value =
            serde_json::from_str(result["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body, json!({"sections":[]}));

        state.task_store.archive("caller", 2).unwrap();
        let call = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_tasks","arguments":{}}});
        let result = response_json(bound_request(&host, &session, call).await).await;
        assert_eq!(result["result"]["isError"], true);
    }

    #[tokio::test]
    async fn a_bot_updates_only_task_speed_and_publishes_the_confirmed_revision() {
        use crate::app::tasks::{
            detail::{DetailLiveEvent, TaskDetailPublication},
            test_support::{resumed_task, wait_for_mock_method},
        };
        use std::collections::BTreeMap;

        let root = tempfile::tempdir().unwrap();
        let mut resumed = resumed_task("worker", root.path());
        resumed["model"] = json!("m");
        resumed["reasoningEffort"] = json!("high");
        let models = json!({"data":[{
            "id":"m","model":"m","displayName":"M","description":"Test","hidden":false,
            "defaultReasoningEffort":"low","supportsPersonality":false,"isDefault":true,
            "serviceTiers":[{"id":"priority","name":"Fast","description":"Fast"}]
        }]});
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed),
            MockCodexResponse::ok("model/list", models),
            MockCodexResponse::ok("thread/settings/update", json!({})),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_task(&ManagedTask::new(
                    "caller",
                    RunBy::Codex,
                    None,
                    None,
                    None,
                ))?;
                tables.insert_bot("pm", "caller")
            })
            .unwrap();
        manage_test_thread(&state, "worker", root.path()).await;
        let _viewer = state
            .task_sessions
            .acquire_viewer(&client.driver(), 1, "worker")
            .await
            .unwrap();
        let before = state.task_sessions.snapshot("worker").await.unwrap();
        let mut changes = state.task_sync.subscribe_updates();
        let host = memory_host("http://127.0.0.1:5177".into());
        host.bindings.bots.register("caller");
        host.attach_runtime(state.task_runtime);
        let session = bind_thread(&host, "caller").await;

        let call = call_bound_tool(
            &host,
            &session,
            1,
            "update_task_agent_settings",
            json!({"taskId":"worker","speed":"priority"}),
        );
        let confirm = async {
            wait_for_mock_method(&client, "thread/settings/update").await;
            assert_eq!(
                state.task_store.get("worker").unwrap().unwrap().speed,
                "default"
            );
            client.mock_publish_event(CodexRuntimeEvent::Notification(
                CodexNotification::ThreadSettingsUpdated {
                    thread_id: "worker".into(),
                    thread_settings: BTreeMap::from([("serviceTier".into(), json!("priority"))]),
                },
            ));
        };
        let (reply, ()) = timeout(Duration::from_secs(5), async {
            tokio::join!(call, confirm)
        })
        .await
        .unwrap();
        let reply = reply.unwrap();
        let publication = timeout(Duration::from_secs(2), changes.recv())
            .await
            .unwrap()
            .unwrap();
        let TaskDetailPublication::State(updated) = publication else {
            panic!("expected only a Task state update");
        };
        assert_eq!(updated.task_id, "worker");
        assert!(updated.revision > before.revision);
        assert_eq!(reply["revision"], updated.revision);
        assert_eq!(reply["taskId"], "worker");
        assert_eq!(reply["taskPath"], "/tasks/worker");
        assert_eq!(reply["appliedSettings"]["model"], "m");
        assert_eq!(reply["appliedSettings"]["effort"], "high");
        assert_eq!(reply["appliedSettings"]["speed"], "priority");
        let wire = json!(DetailLiveEvent::State(updated));
        assert_eq!(wire["type"], "task-state");
        assert_eq!(wire["payload"]["speed"], "priority");
        assert!(wire["payload"].get("events").is_none());
        assert!(wire["payload"]["task"]["activeTurn"].is_null());
        assert_eq!(
            state.task_store.get("worker").unwrap().unwrap().speed,
            "priority"
        );
        assert!(
            state
                .task_store
                .recent_prompts("worker")
                .unwrap()
                .is_empty()
        );
        let requests = client.mock_requests().await;
        assert_eq!(requests.len(), 3);
        assert_eq!(
            requests[2],
            (
                "thread/settings/update".into(),
                json!({"threadId":"worker","serviceTier":"priority"})
            )
        );
    }

    #[tokio::test]
    async fn bot_settings_reject_wrong_targets_and_unavailable_choices() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, host, session, created) = open_bot_for_settings(root.path()).await;
        let task = created["detail"]["taskId"].as_str().unwrap();
        let bot = &created["detail"]["task"]["botId"];
        let update = "update_bot_agent_settings";
        let call = |id, name, args| call_bound_tool(&host, &session, id, name, args);
        let initial = leader.requests("session/set_config_option");
        for (id, name, args, error) in [
            (
                1,
                "update_task_agent_settings",
                json!({"taskId":task,"effort":"high"}),
                "not_regular_task",
            ),
            (
                2,
                update,
                json!({"botId":task,"effort":"high"}),
                "bot_not_found",
            ),
            (
                3,
                update,
                json!({"botId":bot,"speed":"priority"}),
                "unavailable for the model",
            ),
            (
                4,
                update,
                json!({"botId":bot,"permissionMode":"caffold:decides"}),
                "reviewer_unavailable",
            ),
            (
                5,
                update,
                json!({"botId":bot,"permissionMode":"ask"}),
                "permission mode is unavailable",
            ),
        ] {
            let result = call(id, name, args).await.unwrap_err();
            assert!(result.contains(error), "{result}");
        }
        assert_eq!(leader.requests("session/set_config_option"), initial);

        state.task_sessions.forget_thread(task).await;
        let error = call(6, update, json!({"botId":bot,"effort":"high"}))
            .await
            .unwrap_err();
        assert!(error.contains("task_not_idle"), "{error}");
        assert_eq!(leader.requests("session/set_config_option"), initial);
        assert!(leader.requests("session/prompt").is_empty());
    }

    #[tokio::test]
    async fn bot_settings_cannot_be_changed_by_an_archived_caller() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, host, session, created) = open_bot_for_settings(root.path()).await;
        let bot = &created["detail"]["task"]["botId"];
        let initial = leader.requests("session/set_config_option");
        state.task_store.archive("caller", 2).unwrap().unwrap();

        let error = call_bound_tool(
            &host,
            &session,
            1,
            "update_bot_agent_settings",
            json!({"botId":bot,"model":"grok-4.6"}),
        )
        .await
        .unwrap_err();
        assert!(error.contains("task_archived"), "{error}");
        assert_eq!(leader.requests("session/set_config_option"), initial);
    }

    #[tokio::test]
    async fn bot_settings_use_the_public_id_and_keep_the_confirmed_model_without_prompting() {
        let root = tempfile::tempdir().unwrap();
        let (state, leader, host, session, created) = open_bot_for_settings(root.path()).await;
        let task = created["detail"]["taskId"].as_str().unwrap();
        let bot = &created["detail"]["task"]["botId"];
        let update = "update_bot_agent_settings";
        let call = |id, name, args| call_bound_tool(&host, &session, id, name, args);

        let reply = call(1, update, json!({"botId":bot,"model":"grok-4.6"}))
            .await
            .unwrap();
        assert_eq!(&reply["botId"], bot);
        assert!(reply.get("taskId").is_none());
        assert_eq!(
            reply["appliedSettings"],
            json!({
                "model":"grok-4.6","effort":"xhigh","speed":"default","permissionMode":"ask"
            })
        );
        let next = call(2, update, json!({"botId":bot,"effort":"low"}))
            .await
            .unwrap();
        assert_eq!(next["appliedSettings"]["model"], "grok-4.6");
        assert_eq!(next["appliedSettings"]["effort"], "low");
        let saved = state.task_store.get(task).unwrap().unwrap();
        assert_eq!(saved.model.as_deref(), Some("grok-4.6"));
        assert_eq!(saved.reasoning_effort.as_deref(), Some("low"));
        assert!(leader.requests("session/prompt").is_empty());
        assert!(state.task_store.recent_prompts(task).unwrap().is_empty());
    }

    #[tokio::test]
    async fn bot_settings_cannot_change_during_a_turn() {
        let root = tempfile::tempdir().unwrap();
        let (_state, leader, host, session, created) = open_bot_for_settings(root.path()).await;
        let bot = &created["detail"]["task"]["botId"];
        let update = "update_bot_agent_settings";
        let call = |id, name, args| call_bound_tool(&host, &session, id, name, args);

        call(1, "send_bot_prompt", json!({"botId":bot,"prompt":"Review"}))
            .await
            .unwrap();
        leader.wait_for("session/prompt").await;
        let applied = leader.requests("session/set_config_option");
        let error = call(2, update, json!({"botId":bot,"effort":"xhigh"}))
            .await
            .unwrap_err();
        assert!(error.contains("task_not_idle"), "{error}");
        assert_eq!(leader.requests("session/set_config_option"), applied);
        assert_eq!(leader.requests("session/prompt").len(), 1);
    }

    async fn open_bot_for_settings(
        root: &Path,
    ) -> (
        TaskState,
        MockLeader,
        HttpMcpHost<CodexMcpBindings>,
        TestSession,
        Value,
    ) {
        let (state, leader, _memory, _host) = task_state_with_grok(
            RootedFs::new(root).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        manage_test_thread(&state, "caller", root).await;
        let host = memory_host("http://127.0.0.1:5177".into());
        host.attach_runtime(state.task_runtime.clone());
        let session = bind_thread(&host, "caller").await;
        let app = router(state.clone());
        let (status, created) = task_call(
            &app,
            Request::post("/api/bots")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "titleSource":"Review","workspaceName":"Team","provider":"grok",
                        "model":"grok-4.5","effort":"low","permissionMode":"ask"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{created}");
        (state, leader, host, session, created)
    }

    #[tokio::test]
    async fn list_bots_finds_every_match_for_an_unlinked_task_or_bot_without_delivery() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let store = state.task_store;
        store
            .transaction(|tables| {
                let worker = ManagedTask::new("worker", RunBy::Codex, None, None, None);
                tables.insert_managed_task(&worker)?;
                for (id, session, name) in [
                    ("a", "first", "📌 개발 PM"),
                    ("b", "second", "📌 개발 PM"),
                    ("c", "third", "검토 PM"),
                ] {
                    let mut bot = ManagedTask::new(session, RunBy::Codex, None, None, None);
                    bot.display_name = name.into();
                    bot.codex_cwd = Some(format!("/private/{session}"));
                    tables.insert_managed_task(&bot)?;
                    tables.insert_bot(id, session)?;
                }
                Ok(())
            })
            .unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store);
        let host = memory_host("http://127.0.0.1:5177".into());
        host.bindings.bots.register("third");
        host.attach_runtime(state.task_runtime.with_push_service(push));

        let first = json!({
            "name": "📌 개발 PM",
            "botId": "a",
            "botPath": "/bots/a",
            "workspaceId": "a",
            "workspaceName": "a"
        });
        let second = json!({
            "name": "📌 개발 PM",
            "botId": "b",
            "botPath": "/bots/b",
            "workspaceId": "b",
            "workspaceName": "b"
        });
        let third = json!({
            "name": "검토 PM",
            "botId": "c",
            "botPath": "/bots/c",
            "workspaceId": "c",
            "workspaceName": "c"
        });

        for caller in ["worker", "third"] {
            let session = bind_thread(&host, caller).await;
            let list = async |query: Option<&str>| {
                let mut params = json!({"name":"list_bots"});
                if let Some(query) = query {
                    params["arguments"] = json!({"query":query});
                }
                let request = json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":params});
                let response = response_json(bound_request(&host, &session, request).await).await;
                assert_eq!(response["result"]["isError"], false, "{response}");
                let text = response["result"]["content"][0]["text"].as_str().unwrap();
                serde_json::from_str::<Value>(text).unwrap()
            };

            assert_eq!(list(None).await, json!({"bots":[third, second, first]}));
            assert_eq!(
                list(Some("pM")).await,
                json!({"bots":[third, second, first]})
            );
            for query in ["  개발 pM ", "개발", "📌"] {
                assert_eq!(list(Some(query)).await, json!({"bots":[second, first]}));
            }
            assert_eq!(list(Some("검")).await, json!({"bots":[third]}));
            assert_eq!(list(Some("first")).await, json!({"bots":[]}));
            assert_eq!(list(Some("a")).await, json!({"bots":[]}));

            let invalid = json!({"jsonrpc":"2.0","id":5,"method":"tools/call",
                "params":{"name":"list_bots","arguments":{"subscribedOnly":true}}});
            let response = response_json(bound_request(&host, &session, invalid).await).await;
            assert_eq!(response["result"]["isError"], true);
            assert_eq!(
                response["result"]["content"][0]["text"],
                "list_bots does not accept subscribedOnly."
            );
        }

        assert!(client.mock_requests().await.is_empty());
        assert!(deliveries.try_recv().is_err());
        for id in ["worker", "first", "second", "third"] {
            assert!(state.task_sessions.snapshot(id).await.is_none());
        }
    }

    #[tokio::test]
    async fn notify_user_addresses_only_the_bound_task_or_bot() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let store = state.task_store;
        store
            .transaction(|tables| {
                for task in ["worker", "bot-session"] {
                    tables.insert_managed_task(&ManagedTask::new(
                        task,
                        RunBy::Codex,
                        None,
                        None,
                        None,
                    ))?;
                }
                tables.insert_bot("pm", "bot-session")
            })
            .unwrap();
        store
            .upsert_push_installation(subscribed_installation(), 1)
            .unwrap();
        let (push, mut deliveries) = PushService::test_channel(store);
        let host = memory_host("http://127.0.0.1:5177".into());
        host.bindings.bots.register("bot-session");
        host.attach_runtime(state.task_runtime.with_push_service(push));

        for (task, field, destination, other) in [
            ("worker", "taskId", "worker", "botId"),
            ("bot-session", "botId", "pm", "taskId"),
        ] {
            let session = bind_thread(&host, task).await;
            let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
            let listing = response_json(bound_request(&host, &session, list).await).await;
            let tool = listing["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .find(|tool| tool["name"] == "notify_user")
                .unwrap();
            assert_eq!(tool["inputSchema"]["required"], json!(["message"]));

            let call = |args: Value| {
                json!({"jsonrpc":"2.0","id":2,"method":"tools/call",
                "params":{"name":"notify_user","arguments":args}})
            };
            let request = call(json!({"message":"Build *ready*"}));
            let result = response_json(bound_request(&host, &session, request).await).await;
            assert_eq!(result["result"]["isError"], false, "{result}");
            assert_eq!(result["result"]["content"][0]["text"], r#"{"queued":1}"#);
            let job = deliveries.try_recv().unwrap();
            let payload: Value = serde_json::from_slice(&job.payload).unwrap();
            assert_eq!(payload["kind"], "agentMessage");
            assert_eq!(payload["message"], "Build *ready*");
            assert_eq!(payload[field], destination);
            assert!(payload.get(other).is_none());
            assert!(payload.get("turnId").is_none());
            assert!(payload.get("status").is_none());

            let spoofed = call(json!({"message":"Ready", (other):"other"}));
            let refused = response_json(bound_request(&host, &session, spoofed).await).await;
            assert_eq!(refused["result"]["isError"], true);
            assert!(deliveries.try_recv().is_err());
        }
    }

    #[tokio::test]
    async fn a_regular_session_cannot_discover_or_call_bot_only_tools() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, "caller", root.path()).await;
        let host = memory_host("http://127.0.0.1:5177".into());
        host.attach_runtime(state.task_runtime);
        let session = bind_thread(&host, "caller").await;

        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        let result = response_json(bound_request(&host, &session, list).await).await;
        let tools = result["result"]["tools"].as_array().unwrap();
        assert!(tools.iter().any(|tool| tool["name"] == "create_task"));
        assert!(!tools.iter().any(|tool| tool["name"] == "create_bot"));
        let denied = call_bound_tool(&host, &session, 6, "create_bot", json!({})).await;
        assert_eq!(denied.unwrap_err(), "Only bots can call create_bot.");
        assert!(!tools.iter().any(|tool| tool["name"] == "archive_task"));
        assert!(!tools.iter().any(|tool| tool["name"] == "restore_task"));
        let tasks = tools
            .iter()
            .find(|tool| tool["name"] == "list_tasks")
            .unwrap();
        assert!(
            tasks["inputSchema"]["properties"]
                .get("subscribedOnly")
                .is_none()
        );

        for tool in [
            "list_closed_issues",
            "create_lists",
            "delete_lists",
            "update_board",
            "create_issues",
            "create_label_sections",
            "delete_label_sections",
            "set_schedule_issue_links",
            "subscribe_task",
            "unsubscribe_task",
            "create_schedule",
            "replace_schedule",
            "cancel_schedule",
            "list_schedules",
            "read_schedule",
            "list_schedule_runs",
        ] {
            assert!(!tools.iter().any(|entry| entry["name"] == tool));
            let request = json!({"jsonrpc":"2.0","id":4,"method":"tools/call",
                "params":{"name":tool,"arguments":{"taskId":"caller"}}});
            let response = response_json(bound_request(&host, &session, request).await).await;
            assert_eq!(response["result"]["isError"], true);
        }
        for flag in [true, false] {
            let request = json!({"jsonrpc":"2.0","id":5,"method":"tools/call",
                "params":{"name":"list_tasks","arguments":{"subscribedOnly":flag}}});
            let response = response_json(bound_request(&host, &session, request).await).await;
            assert_eq!(response["result"]["isError"], true);
        }

        let archive = json!({"jsonrpc":"2.0","id":2,"method":"tools/call",
            "params":{"name":"archive_task","arguments":{"taskId":"caller"}}});
        let result = response_json(bound_request(&host, &session, archive).await).await;
        assert_eq!(result["result"]["isError"], true);
        assert_eq!(
            result["result"]["content"][0]["text"],
            "Only bots can call archive_task."
        );

        let restore = json!({"jsonrpc":"2.0","id":3,"method":"tools/call",
            "params":{"name":"restore_task","arguments":{"taskId":"caller"}}});
        let result = response_json(bound_request(&host, &session, restore).await).await;
        assert_eq!(result["result"]["isError"], true);
        assert_eq!(
            result["result"]["content"][0]["text"],
            "Only bots can call restore_task."
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn both_tasks_and_bots_can_create_empty_tasks_in_a_section() {
        use crate::app::tasks::test_support::task_state_with_agents;

        let root = tempfile::tempdir().unwrap();
        let (state, runner) = task_state_with_agents(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_section_at_top("project", "")?;
                for id in ["task", "coordinator"] {
                    tables.insert_managed_task(&ManagedTask::new(
                        id,
                        RunBy::Codex,
                        None,
                        None,
                        None,
                    ))?;
                }
                tables.insert_bot("pm", "coordinator")
            })
            .unwrap();
        let host = memory_host("http://127.0.0.1:5177".into());
        host.bindings.bots.register("coordinator");
        host.attach_runtime(state.task_runtime);

        for caller in ["task", "coordinator"] {
            let session = bind_thread(&host, caller).await;
            let created = call_bound_tool(
                &host,
                &session,
                1,
                "create_task",
                json!({"sectionId":"project","provider":"claude","title":"Review CLI"}),
            )
            .await
            .unwrap();
            let id = created["taskId"].as_str().unwrap();
            assert_eq!(created["sectionId"], "project");
            assert_eq!(created["taskPath"], format!("/tasks/{id}"));
            assert!(runner.prompts(id).await.is_empty());
        }
    }

    #[tokio::test]
    async fn a_bot_creates_an_empty_bot_then_sends_its_first_request_by_bot_id() {
        use crate::agent::driver::{
            ModelOption, ModelReasoning, REVIEWED_PERMISSION_MODE, SpeedOption,
        };
        use crate::app::decision_model::test_reviewer;
        use crate::app::tasks::{bots, test_support::task_state_with_reviewer};
        use uuid::Uuid;

        let root = tempfile::tempdir().unwrap();
        let reviewer = test_reviewer(root.path(), "http://127.0.0.1:1".into(), "test-key", "");
        let (state, runner) = task_state_with_reviewer(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
            Some(reviewer),
        )
        .await;
        let store = &state.task_store;

        let workspace = Uuid::now_v7().to_string();
        let directory = state.lifecycle.new_workspace_directory(&workspace).unwrap();
        store
            .transaction(|tables| {
                let mut caller = ManagedTask::new("caller", RunBy::Codex, None, None, None);
                caller.codex_cwd = Some(directory.display().to_string());
                tables.insert_managed_task(&caller)?;
                tables.insert_workspace(&workspace, "Office")?;
                tables.register_bot("pm", "caller", &workspace)
            })
            .unwrap();

        state
            .task_runtime
            .claude()
            .offer_models(vec![ModelOption {
                model: "opus".into(),
                display_name: "Opus".into(),
                description: None,
                is_default: true,
                reasoning: ModelReasoning::known(
                    vec!["high".into(), "xhigh".into()],
                    Some("high".into()),
                ),
                speeds: vec![SpeedOption {
                    id: "fast".into(),
                    name: "Fast".into(),
                    description: None,
                }],
                supports_auto_mode: true,
            }])
            .await;
        let host = memory_host("http://127.0.0.1:5177".into());
        host.bindings.bots.register("caller");
        host.attach_runtime(state.task_runtime);
        let session = bind_thread(&host, "caller").await;

        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        let result = response_json(bound_request(&host, &session, list).await).await;
        let tools = result["result"]["tools"].as_array().unwrap();
        assert!(tools.iter().any(|tool| tool["name"] == "create_task"));
        let create = tools
            .iter()
            .find(|tool| tool["name"] == "create_bot")
            .unwrap();
        let schema = &create["inputSchema"];
        assert_eq!(schema["required"], json!([]));
        assert_eq!(schema["additionalProperties"], false);
        assert!(schema["properties"].get("prompt").is_none());
        let settings = json!({
            "provider": "claude", "model": "opus", "effort": "xhigh",
            "speed": "fast", "permissionMode": REVIEWED_PERMISSION_MODE,
        });
        let mut arguments = settings.clone();
        arguments["titleSource"] = json!("Review\n  releases");
        for key in arguments.as_object().unwrap().keys() {
            assert_eq!(schema["properties"][key]["type"], "string");
        }

        let call = |id, name, args| call_bound_tool(&host, &session, id, name, args);
        let created = call(2, "create_bot", arguments).await.unwrap();
        let id = created["botId"].as_str().unwrap();
        let task_id = bots::task_id(store, id).await.unwrap();
        assert_ne!(id, task_id);
        assert_eq!(created["workspaceId"], workspace);
        assert!(
            state
                .lifecycle
                .workspace_directory(created["workspaceId"].as_str().unwrap())
                .unwrap()
                .is_dir()
        );
        assert!(runner.prompts(&task_id).await.is_empty());
        assert_eq!(
            created,
            json!({
                "workspaceId": workspace,
                "botId": id,
                "botPath": format!("/bots/{id}"),
                "name": "[REQ] Review releases",
                "agentSettings": settings,
            })
        );

        let listed = call(3, "list_bots", json!({"query":"releases"}))
            .await
            .unwrap();
        assert_eq!(
            listed["bots"],
            json!([{
                "workspaceName": "Office",
                "workspaceId": workspace,
                "botId": id,
                "botPath": created["botPath"],
                "name": created["name"]
            }])
        );

        let sent = call(
            4,
            "send_bot_prompt",
            json!({"botId":id,"prompt":"Check the release."}),
        )
        .await
        .unwrap();
        assert_eq!(sent["fromBotId"], "pm");
        assert_eq!(sent["botId"], id);
        assert_eq!(sent["steered"], false);
        assert_eq!(
            sent["appliedSettings"]["permissionMode"],
            REVIEWED_PERMISSION_MODE
        );
        let prompts = runner.prompts(&task_id).await;
        assert_eq!(prompts.len(), 1);
        assert!(
            prompts[0]["message"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .ends_with("Check the release.")
        );
    }

    #[tokio::test]
    async fn a_regular_session_reads_a_named_board_but_cannot_change_it() {
        use crate::task_store::{BoardIssue, IssuePlacement};

        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        manage_test_thread(&state, "caller", root.path()).await;
        let issue = BoardIssue {
            issue_id: "spec".into(),
            workspace_id: "bot".into(),
            title: "Spec".into(),
            description: "Read me".into(),
            task_id: Some("caller".into()),
            bot_id: None,
            placement: IssuePlacement::Card {
                row: 0,
                column: 0,
                box_id: None,
            },
        };
        state
            .task_store
            .transaction(|tables| {
                let bot = ManagedTask::new("bot-session", RunBy::Codex, None, None, None);
                tables.insert_managed_task(&bot)?;
                tables.insert_bot("bot", "bot-session")?;
                board::insert_issues(tables, &[issue])
            })
            .unwrap();
        let host = memory_host("http://127.0.0.1:5177".into());
        host.attach_runtime(state.task_runtime);
        let session = bind_thread(&host, "caller").await;
        let call = |id, name, args| call_bound_tool(&host, &session, id, name, args);

        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        let result = response_json(bound_request(&host, &session, list).await).await;
        let tools = result["result"]["tools"].as_array().unwrap();
        for (name, required) in [
            ("get_board", json!(["workspaceId"])),
            ("get_issues", json!(["workspaceId", "issueIds"])),
        ] {
            let tool = tools.iter().find(|tool| tool["name"] == name).unwrap();
            assert_eq!(tool["inputSchema"]["required"], required);
        }

        let linked = call(2, "get_task", json!({})).await.unwrap()["linkedIssues"].clone();
        assert_eq!(linked[0]["workspaceId"], "bot");
        let detail =
            json!({"workspaceId":linked[0]["workspaceId"],"issueIds":[linked[0]["issueId"]]});
        let read = call(3, "get_issues", detail).await.unwrap();
        assert_eq!(read["issues"][0]["description"], "Read me");
        let board = call(4, "get_board", json!({"workspaceId":"bot"}))
            .await
            .unwrap();
        assert_eq!(board["issues"][0]["title"], "Spec");

        assert_eq!(
            call(5, "get_board", json!({})).await.unwrap_err(),
            "Supply workspaceId to read a workspace's board."
        );
        for (name, arguments) in [
            ("list_closed_issues", json!({})),
            ("close_issues", json!({"issueIds":["spec"]})),
            (
                "create_label_sections",
                json!({"labelSections":[{"name":"Scope"}]}),
            ),
            (
                "update_board",
                json!({"labelSections":[{"sectionId":"scope","name":"Review"}]}),
            ),
            ("delete_label_sections", json!({"sectionIds":["scope"]})),
        ] {
            assert_eq!(
                call(6, name, arguments).await.unwrap_err(),
                format!("Only bots can call {name}.")
            );
        }

        // get_task reads the caller's thread. Each board read lists threads to
        // describe the linked Task. Nothing starts a turn.
        let requests = client.mock_requests().await;
        let methods = requests.iter().map(|(method, _)| method.as_str());
        assert_eq!(
            methods.collect::<Vec<_>>(),
            ["thread/read", "thread/list", "thread/list"]
        );
    }

    #[tokio::test]
    async fn a_bot_assigns_labels_and_edits_sections_in_one_board_update() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        state
            .task_store
            .transaction(|tables| {
                let bot = ManagedTask::new("pm", RunBy::Codex, None, None, None);
                tables.insert_managed_task(&bot)?;
                tables.insert_bot("bot", "pm")
            })
            .unwrap();

        let host = memory_host("http://127.0.0.1:5177".into());
        host.bindings.bots.register("pm");
        host.attach_runtime(state.task_runtime);
        let session = bind_thread(&host, "pm").await;
        let call = |id, name, args| call_bound_tool(&host, &session, id, name, args);

        let labels = call(
            1,
            "create_labels",
            json!({"labels":[{"name":"Merge","color":"blue"}]}),
        )
        .await
        .unwrap();
        let label = &labels["labels"][0]["labelId"];

        let sections = call(
            2,
            "create_label_sections",
            json!({"labelSections":[
                {"name":"Scope"}, {"name":"Status"}
            ]}),
        )
        .await
        .unwrap();
        let scope = &sections["labelSections"][0]["sectionId"];
        let before = call(3, "get_board", json!({})).await.unwrap();
        assert_eq!(before["labelSections"], sections["labelSections"]);
        assert_eq!(before["labels"], labels["labels"]);

        let edit = |name: &str| {
            json!({
                "labels": [{"labelId": label, "sectionId": scope}],
                "labelSections": [{"sectionId": scope, "name": name}]
            })
        };
        let error = call(4, "update_board", edit("Status")).await.unwrap_err();
        assert_eq!(
            error,
            "labelSections Item 1: Another label section already has this name."
        );
        assert_eq!(call(5, "get_board", json!({})).await.unwrap(), before);

        let updated = call(6, "update_board", edit("Review")).await.unwrap();
        assert_eq!(updated["labels"][0]["sectionId"], *scope);
        assert_eq!(updated["labelSections"][0]["name"], "Review");

        let after = call(7, "get_board", json!({})).await.unwrap();
        assert_eq!(after["labels"], updated["labels"]);
        assert_eq!(after["labelSections"][0], updated["labelSections"][0]);
    }

    async fn call_bound_tool(
        host: &HttpMcpHost<CodexMcpBindings>,
        session: &TestSession,
        id: u64,
        name: &str,
        arguments: Value,
    ) -> Result<Value, String> {
        let request = json!({
            "jsonrpc": "2.0", "id": id, "method": "tools/call",
            "params": {"name": name, "arguments": arguments}
        });
        let response = response_json(bound_request(host, session, request).await).await;
        let result = &response["result"];
        let text = result["content"][0]["text"].as_str().unwrap();

        if result["isError"].as_bool().unwrap() {
            Err(text.to_owned())
        } else {
            Ok(serde_json::from_str(text).unwrap())
        }
    }

    #[tokio::test]
    async fn a_bound_bot_builds_a_board_and_links_a_schedule_without_a_browser() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let bot = ManagedTask::new("bot-session", RunBy::Codex, None, None, None);
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_task(&bot)?;
                tables.insert_bot("bot", "bot-session")
            })
            .unwrap();
        let host = memory_host("http://127.0.0.1:5177".into());
        host.bindings.bots.register("bot-session");
        host.attach_runtime(state.task_runtime);
        let session = bind_thread(&host, "bot-session").await;

        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        let result = response_json(bound_request(&host, &session, list).await).await;
        let tools = result["result"]["tools"].as_array().unwrap();
        let call = async |id, name: &str, args| {
            call_bound_tool(&host, &session, id, name, args)
                .await
                .unwrap()
        };

        for name in [
            "get_board",
            "get_issues",
            "list_closed_issues",
            "create_lists",
            "delete_lists",
            "update_board",
            "set_schedule_issue_links",
        ] {
            assert!(tools.iter().any(|row| row["name"] == name));
        }

        let labels = call(
            2,
            "create_labels",
            json!({
                "labels":(0..6).map(|i| json!({
                    "name":format!("Label {i}"), "color":"blue"
                })).collect::<Vec<_>>()
            }),
        )
        .await;
        let label = &labels["labels"][2]["labelId"];
        let created = call(3, "create_issues", json!({
            "issues":(0..15).map(|i| json!({
                "title":format!("Card {i}"), "description":"Private body", "labelIds":[label], "row":i/5, "column":i%5
            })).collect::<Vec<_>>()
        })).await;
        let id = |i: usize| created["issues"][i]["issueId"].clone();
        let edges = (0..20)
            .map(|i| json!({"sourceNodeId":id(i%15),"targetNodeId":id((i+1+i/15)%15)}))
            .collect::<Vec<_>>();
        call(4, "update_board", json!({"setEdges":edges})).await;
        let board = call(5, "get_board", json!({})).await;
        assert_eq!(board["issues"].as_array().unwrap().len(), 15);
        assert_eq!(board["labels"].as_array().unwrap().len(), 6);
        assert_eq!(board["edges"].as_array().unwrap().len(), 20);
        assert!(!board.to_string().contains("Private body"));

        let schedule = call(
            6,
            "create_schedule",
            json!({
                "issueId":id(0), "name":"A", "prompt":"schedule body", "dtstart":"20990101T000000Z"
            }),
        )
        .await;
        let replacement = call(7, "replace_schedule", json!({
            "scheduleId":schedule["scheduleId"], "name":"B", "prompt":"next", "dtstart":"20990201T000000Z"
        })).await;
        assert_eq!(replacement["issueId"], id(0));
        let current = &replacement["scheduleId"];
        call(
            8,
            "set_schedule_issue_links",
            json!({"links":[{"scheduleId":current,"issueId":id(1)}]}),
        )
        .await;

        call(9, "close_issues", json!({"issueIds":[id(1)]})).await;
        let detail = call(10, "get_issues", json!({"issueIds":[id(1),id(0)]})).await;
        assert_eq!(detail["issues"][0]["description"], "Private body");
        assert_eq!(detail["schedules"][0]["issueId"], id(1));
        assert!(detail["schedules"][0].get("prompt").is_none());
        let snapshot = call(11, "get_board", json!({})).await;
        assert_eq!(snapshot["schedules"], json!([]));
        assert_eq!(snapshot["issues"].as_array().unwrap().len(), 14);

        let cleared = call(
            12,
            "replace_schedule",
            json!({"scheduleId":current,"issueId":null,"name":"C","prompt":"same"}),
        )
        .await;
        assert_eq!(cleared["issueId"], Value::Null);
        assert_eq!(cleared["nextRunAt"], replacement["nextRunAt"]);

        let lists = call(
            13,
            "create_lists",
            json!({"lists":[
                {"name":"Inbox","row":-2,"column":0,"rowSpan":2,"color":"gray"},
                {"name":"Review","row":-2,"column":1,"rowSpan":2,"color":"blue","joinLeft":true},
                {"name":"Ready","row":-2,"column":2,"rowSpan":2,"color":"green","joinLeft":true},
                {"name":"Build","row":-2,"column":3,"rowSpan":2,"color":"blue","joinLeft":false},
                {"name":"Check","row":-2,"column":4,"rowSpan":2,"color":"green","joinLeft":true},
                {"name":"PR","row":-2,"column":5,"rowSpan":2,"color":"gray","joinLeft":false},
                {"name":"CI","row":-2,"column":6,"rowSpan":2,"color":"blue","joinLeft":true},
                {"name":"Merge","row":-2,"column":7,"rowSpan":2,"color":"green","joinLeft":true}
            ]}),
        )
        .await;
        let rows = lists["lists"].as_array().unwrap();
        let joins: Vec<_> = rows
            .iter()
            .map(|l| l["joinLeft"].as_bool().unwrap())
            .collect();
        assert_eq!(joins, [false, true, true, false, true, false, true, true]);
        let list = &rows[1]["listId"];
        assert_eq!(
            rows[1]["path"],
            format!("/workspaces/bot/board?list={}", list.as_str().unwrap())
        );

        call(
            14,
            "update_board",
            json!({
                "issues": [{"issueId": id(0), "listId": list}],
                "lists": [{"listId": list, "name": "Testing"}]
            }),
        )
        .await;

        let detail = call(15, "get_issues", json!({"issueIds":[id(0),id(1)]})).await;
        assert_eq!(detail["lists"][1]["name"], "Testing");
        assert_eq!(detail["lists"][1]["joinLeft"], true);
        assert_eq!(detail["issues"][0]["listId"], *list);
        assert_eq!(detail["issues"][0]["listPosition"], 0);
        assert!(detail["issues"][1]["listId"].is_null());
        assert!(detail["issues"][1]["row"].is_null());

        call(
            16,
            "update_board",
            json!({"issues":[{"issueId":id(0),"row":0,"column":0}]}),
        )
        .await;
        let ids: Vec<_> = rows.iter().map(|l| &l["listId"]).collect();
        call(17, "delete_lists", json!({"listIds":ids})).await;
        assert_eq!(call(18, "get_board", json!({})).await["lists"], json!([]));
    }

    #[tokio::test]
    async fn reopened_list_slots_agree_over_mcp_web_and_live_snapshots() {
        use crate::{
            app::tasks::{TaskState, live::TaskLiveSource},
            task_store::{BoardIssue, BoardList, BoardNodeEdge, IssuePlacement, ListBounds},
        };
        use futures_util::StreamExt;

        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("board.redb");
        let store = TaskStore::redb(&path).unwrap();
        store
            .transaction(|t| {
                t.insert_managed_task(&ManagedTask::new("pm", RunBy::Codex, None, None, None))?;
                t.insert_bot("bot", "pm")?;
                let lists = [("queue", 0, 7, false), ("later", 1, 8, true)].map(
                    |(id, column, position, join_left)| BoardList {
                        parent_box_id: None,
                        list_id: id.into(),
                        workspace_id: "bot".into(),
                        name: id.into(),
                        color: "blue".into(),
                        bounds: ListBounds::new(0, column, 2).unwrap(),
                        position,
                        join_left,
                    },
                );
                board::insert_lists(t, &lists)?;

                // Joined lists may reuse the same stored position independently.
                let rows = [
                    ("a", "queue", 9),
                    ("b", "queue", -3),
                    ("c", "queue", 0),
                    ("d", "later", 9),
                ]
                .map(|(id, list, position)| BoardIssue {
                    issue_id: id.into(),
                    workspace_id: "bot".into(),
                    title: id.into(),
                    description: String::new(),
                    task_id: None,
                    bot_id: None,
                    placement: IssuePlacement::List {
                        list_id: list.into(),
                        position,
                    },
                });
                board::insert_issues(t, &rows)?;
                t.insert_node_edges(&[BoardNodeEdge {
                    source_node_id: "a".into(),
                    target_node_id: "b".into(),
                }])
            })
            .unwrap();
        drop(store);

        let state = TaskState::new(
            Arc::new(RootedFs::new(root.path()).unwrap()),
            String::new(),
            broadcast::channel(16).0,
            TaskStore::redb(&path).unwrap(),
            root.path().join("worktrees"),
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
        )
        .unwrap();
        state
            .task_runtime
            .install_test_client(1, CodexThreadClient::mock(vec![]))
            .await;

        let host = memory_host("http://127.0.0.1:5177".into());
        host.bindings.bots.register("pm");
        host.attach_runtime(state.task_runtime.clone());
        let session = bind_thread(&host, "pm").await;

        let call = async |id: u64, name: &str, arguments: Value| -> Value {
            let request = json!({
                "jsonrpc":"2.0", "id":id, "method":"tools/call",
                "params":{"name":name,"arguments":arguments}
            });

            let response = response_json(bound_request(&host, &session, request).await).await;
            assert_eq!(response["result"]["isError"], false, "{response}");
            serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap()
        };

        let board = call(1, "get_board", json!({})).await;
        assert_eq!(board["lists"][0]["position"], 7);
        assert_eq!(board["lists"][1]["position"], 8);
        assert_eq!(board["lists"][1]["joinLeft"], true);

        let issues = &board["issues"];
        assert_eq!(issues[0]["issueId"], "b");
        assert_eq!(issues[0]["listPosition"], 0);
        assert_eq!(issues[1]["issueId"], "c");
        assert_eq!(issues[1]["listPosition"], 1);
        assert_eq!(issues[2]["issueId"], "a");
        assert_eq!(issues[2]["listPosition"], 2);
        assert_eq!(issues[3]["issueId"], "d");
        assert_eq!(issues[3]["listPosition"], 0);

        let detail = call(2, "get_issues", json!({"issueIds":["a","c","d"]})).await;
        assert_eq!(detail["issues"][0]["listPosition"], 2);
        assert_eq!(detail["issues"][1]["listPosition"], 1);
        assert_eq!(detail["issues"][2]["listPosition"], 0);
        assert_eq!(detail["neighbors"][0]["issueId"], "b");
        assert_eq!(detail["neighbors"][0]["listPosition"], 0);

        let source = TaskLiveSource::new(&state);
        let mut live = Box::pin(source.workspace_board("bot".into()));
        let snapshot = live.next().await.unwrap();

        assert_eq!(snapshot["payload"]["lists"], board["lists"]);
        assert_eq!(snapshot["payload"]["issues"], *issues);

        let mut other = Box::pin(source.workspace_board("bot".into()));
        assert_eq!(other.next().await.unwrap(), snapshot);

        let pair = json!({"sourceNodeId":"queue","targetNodeId":"d"});
        let joined = json!({"sourceNodeId":"queue","targetNodeId":"later"});
        call(3, "update_board", json!({"setEdges":[pair,joined]})).await;
        let graph = call(4, "get_board", json!({})).await;
        assert_eq!(graph["edges"].as_array().unwrap().len(), 3);
        for stream in [&mut live, &mut other] {
            let update = stream.next().await.unwrap();
            assert_eq!(update["payload"]["edges"], graph["edges"]);
        }

        let selected = call(5, "get_issues", json!({"issueIds":["d"]})).await;
        assert_eq!(selected["edges"], json!([pair]));
        assert_eq!(selected["neighbors"], json!([]));

        let groups = call(
            6,
            "create_boxes",
            json!({"boxes":[
                {"name":"Release","color":"blue"},{"name":"QA","color":"red"}
            ]}),
        )
        .await;
        let outer = &groups["boxes"][0]["boxId"];
        let inner = &groups["boxes"][1]["boxId"];
        for stream in [&mut live, &mut other] {
            assert_eq!(
                stream.next().await.unwrap()["payload"]["boxes"],
                groups["boxes"]
            );
        }

        let edits = json!({
            "boxes":[{"boxId":inner,"parentBoxId":outer}],
            "lists":[{"listId":"queue","parentBoxId":inner},{"listId":"later","parentBoxId":inner}]
        });
        let updated = call(7, "update_board", edits).await;
        assert_eq!(&updated["lists"][0]["parentBoxId"], inner);
        assert_eq!(&updated["boxes"][0]["parentBoxId"], outer);

        let nested = call(8, "get_issues", json!({"issueIds":["a"]})).await;
        for stream in [&mut live, &mut other] {
            let update = stream.next().await.unwrap();
            assert_eq!(update["type"], "workspace-board-snapshot");
            assert_eq!(update["payload"]["lists"], updated["lists"]);
            assert_eq!(update["payload"]["boxes"], nested["boxes"]);
            assert_eq!(update["payload"]["issues"], *issues);
        }

        let web = router(state);
        for issue in issues.as_array().unwrap() {
            let id = issue["issueId"].as_str().unwrap();
            let request = Request::get(format!("/api/workspaces/bot/issues/{id}"))
                .body(Body::empty())
                .unwrap();
            let response = web.clone().oneshot(request).await.unwrap();
            let body = response_json(response).await;

            assert_eq!(body["issues"][0]["issueId"], id);
            assert_eq!(body["issues"][0]["listPosition"], issue["listPosition"]);
            assert_eq!(body["lists"], nested["lists"]);
            assert_eq!(body["boxes"], nested["boxes"]);
            if id == "d" {
                assert_eq!(body["edges"], selected["edges"]);
            }
        }

        call(9, "close_issues", json!({"issueIds":["d"]})).await;
        let closed = live.next().await.unwrap();
        assert!(
            !closed["payload"]["edges"]
                .as_array()
                .unwrap()
                .contains(&pair)
        );

        call(10, "update_board", json!({"removeEdges":[pair]})).await;
        assert_eq!(
            live.next().await.unwrap()["type"],
            "workspace-board-invalidated"
        );
        let mut again = Box::pin(source.workspace_board("bot".into()));
        assert_eq!(again.next().await.unwrap()["payload"], closed["payload"]);
        assert_eq!(
            call(11, "get_issues", json!({"issueIds":["d"]})).await["edges"],
            json!([])
        );
    }

    #[tokio::test]
    async fn a_bound_bot_lists_and_manages_its_schedules_over_mcp() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let bot = ManagedTask::new("bot-session", RunBy::Codex, None, None, None);
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_task(&bot)?;
                tables.insert_bot("bot", "bot-session")
            })
            .unwrap();
        let host = memory_host("http://127.0.0.1:5177".into());
        host.bindings.bots.register("bot-session");
        host.attach_runtime(state.task_runtime.clone());
        let session = bind_thread(&host, "bot-session").await;

        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        let result = response_json(bound_request(&host, &session, list).await).await;
        let tools = result["result"]["tools"].as_array().unwrap();
        let call = async |id: u64, name: &str, arguments: Value| -> Value {
            let request = json!({"jsonrpc":"2.0","id":id,"method":"tools/call",
                "params":{"name":name,"arguments":arguments}});
            let response = response_json(bound_request(&host, &session, request).await).await;
            assert_eq!(response["result"]["isError"], false, "{response}");
            serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap()
        };

        for (name, required) in [
            ("create_schedule", json!(["name", "prompt", "dtstart"])),
            ("replace_schedule", json!(["scheduleId", "name", "prompt"])),
            ("list_schedules", json!([])),
            ("read_schedule", json!(["scheduleId"])),
            ("cancel_schedule", json!(["scheduleId"])),
            ("list_schedule_runs", json!([])),
        ] {
            let tool = tools.iter().find(|tool| tool["name"] == name).unwrap();
            assert_eq!(tool["inputSchema"]["required"], required);
            assert_eq!(tool["inputSchema"]["additionalProperties"], false);
        }

        let created = call(
            10,
            "create_schedule",
            json!({"dtstart":"20991216T000000Z","name":"News","prompt":"  report  "}),
        )
        .await;
        assert_eq!(created["prompt"], "  report  ");

        let mut expected = created.clone();
        expected.as_object_mut().unwrap().remove("prompt");

        let list = call(11, "list_schedules", json!({})).await;
        assert_eq!(list["schedules"], json!([expected]));

        let changed = call(
            12,
            "replace_schedule",
            json!({
                "scheduleId": created["scheduleId"],
                "name": "Briefing",
                "prompt": "brief",
            }),
        )
        .await;
        assert_ne!(changed["scheduleId"], created["scheduleId"]);
        assert_eq!(changed["dtstart"], created["dtstart"]);

        let first = call(
            13,
            "read_schedule",
            json!({"scheduleId": created["scheduleId"]}),
        )
        .await;
        assert_eq!(first["prompt"], "  report  ");
        assert_eq!(first["active"], false);
        assert_eq!(first["nextScheduleId"], changed["scheduleId"]);
        assert_eq!(first.get("previousScheduleId"), Some(&Value::Null));

        let second = call(
            14,
            "read_schedule",
            json!({"scheduleId": changed["scheduleId"]}),
        )
        .await;
        assert_eq!(second["previousScheduleId"], created["scheduleId"]);
        assert_eq!(second["prompt"], "brief");
        assert_eq!(second["active"], true);

        let cancelled = call(
            15,
            "cancel_schedule",
            json!({"scheduleId": changed["scheduleId"]}),
        )
        .await;
        assert_eq!(cancelled["cancelled"], true);

        let empty = call(16, "list_schedule_runs", json!({})).await;
        assert_eq!(empty, json!({"runs": [], "nextCursor": null}));

        let original = created["scheduleId"].as_str().unwrap();
        insert_schedule_runs(&state.task_store, original, 21);

        let web = router(state);
        let get = async |path: &str| {
            let request = Request::get(format!("/api/bots/bot/{path}"))
                .body(Body::empty())
                .unwrap();
            response_json(web.clone().oneshot(request).await.unwrap()).await
        };

        let page = call(17, "list_schedule_runs", json!({})).await;
        assert_eq!(page["runs"].as_array().unwrap().len(), 20);

        let cursor = page["nextCursor"].as_str().unwrap();
        let last = call(18, "list_schedule_runs", json!({"cursor": cursor})).await;
        assert_eq!(last["runs"].as_array().unwrap().len(), 1);
        assert_eq!(last["nextCursor"], Value::Null);

        let summary = &last["runs"][0]["schedule"];
        assert!(summary.get("prompt").is_none());
        assert_eq!(summary["scheduleId"], original);

        let from_history = call(
            19,
            "read_schedule",
            json!({"scheduleId": summary["scheduleId"]}),
        )
        .await;

        assert_eq!(first, get(&format!("schedules/{original}")).await);
        assert_eq!(first, from_history);
    }

    fn insert_schedule_runs(store: &TaskStore, schedule_id: &str, count: u128) {
        use crate::task_store::BotScheduleRun;
        use uuid::Uuid;

        store
            .transaction(|t| {
                for i in 1..=count {
                    t.insert_schedule_run(&BotScheduleRun {
                        run_id: Uuid::from_u128(i).to_string(),
                        schedule_id: schedule_id.into(),
                        scheduled_at: 1,
                        attempted_at: 2,
                        result: "accepted".into(),
                        reason: None,
                    })?;
                }

                Ok(())
            })
            .unwrap();
    }

    #[tokio::test]
    async fn a_bot_archives_and_restores_the_same_task_by_id_over_mcp() {
        let root = tempfile::tempdir().unwrap();
        let list = task_thread_list("worker", root.path());
        let thread = &list["data"][0];
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/read", json!({"thread":thread})),
            MockCodexResponse::ok("thread/archive", json!({})),
            MockCodexResponse::ok("thread/unarchive", json!({"thread":thread})),
            MockCodexResponse::ok("thread/list", list),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        manage_test_thread(&state, "worker", root.path()).await;
        let bot = ManagedTask::new("bot-session", RunBy::Codex, None, None, None);
        state
            .task_store
            .transaction(|tables| {
                tables.insert_managed_task(&bot)?;
                tables.insert_bot("bot", "bot-session")
            })
            .unwrap();
        let host = memory_host("http://127.0.0.1:5177".into());
        host.bindings.bots.register("bot-session");
        host.attach_runtime(state.task_runtime);
        let session = bind_thread(&host, "bot-session").await;

        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        let result = response_json(bound_request(&host, &session, list).await).await;
        let tools = result["result"]["tools"].as_array().unwrap();
        let archive = tools.iter().find(|t| t["name"] == "archive_task").unwrap();
        assert_eq!(
            archive["inputSchema"],
            json!({
                "type":"object","required":["taskId"],"additionalProperties":false,
                "properties":{"taskId":{"type":"string","minLength":1}}
            })
        );
        let restore = tools.iter().find(|t| t["name"] == "restore_task").unwrap();
        assert_eq!(restore["inputSchema"], archive["inputSchema"]);

        let call = async |id: u64, name: &str, arguments: Value| -> Value {
            let request = json!({"jsonrpc":"2.0","id":id,"method":"tools/call",
                "params":{"name":name,"arguments":arguments}});
            let response = response_json(bound_request(&host, &session, request).await).await;
            assert_eq!(response["result"]["isError"], false, "{response}");
            serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap()
        };

        let tasks = tools
            .iter()
            .find(|tool| tool["name"] == "list_tasks")
            .unwrap();
        assert_eq!(
            tasks["inputSchema"]["properties"]["subscribedOnly"]["type"],
            "boolean"
        );
        for name in ["subscribe_task", "unsubscribe_task"] {
            let tool = tools.iter().find(|tool| tool["name"] == name).unwrap();
            assert_eq!(tool["inputSchema"], archive["inputSchema"]);
        }

        let subscribed = call(6, "subscribe_task", json!({"taskId":"worker"})).await;
        assert_eq!(subscribed, json!({"taskId":"worker","subscribed":true}));

        let archived = call(2, "archive_task", json!({"taskId":"worker"})).await;
        assert_eq!(archived, json!({"taskId":"worker","archived":true}));
        assert!(state.task_store.get_archived("worker").unwrap().is_some());

        let active = call(3, "list_tasks", json!({})).await;
        assert_eq!(active["tasks"], json!([]));

        let restored = call(4, "restore_task", json!({"taskId":"worker"})).await;
        assert_eq!(restored, json!({"taskId":"worker","archived":false}));
        assert!(state.task_store.get_archived("worker").unwrap().is_none());

        let following = call(7, "list_tasks", json!({"subscribedOnly":true})).await;
        assert_eq!(following["tasks"], json!([]));
        let active = call(5, "list_tasks", json!({})).await;
        assert_eq!(active["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(active["tasks"][0]["taskId"], "worker");
    }

    #[tokio::test]
    async fn task_management_permission_options_query_the_destination_section_profiles() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("destination")).unwrap();
        let fs = RootedFs::new(root.path()).unwrap();
        let cwd = fs.absolute_directory_path("destination").unwrap();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("model/list", json!({"data":[], "nextCursor":null})),
            MockCodexResponse::ok(
                "permissionProfile/list",
                json!({
                    "data":[{"id":":workspace", "description":"Workspace", "allowed":true},
                    {"id":":danger-full-access", "description":"Full access", "allowed":false}],
                    "nextCursor":null
                }),
            ),
            MockCodexResponse::ok(
                "config/read",
                json!({
                    "config":{"approval_policy":"on-request","approvals_reviewer":"user","sandbox_mode":"workspace-write"},
                    "origins":{}, "layers":null
                }),
            ),
        ]);
        let state = task_state_with_codex_client(fs, client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new("caller", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        state
            .task_store
            .transaction(|tables| tables.insert_managed_section_at_top("project", "destination"))
            .unwrap();
        let host = memory_host("http://127.0.0.1:5177".into());
        host.attach_runtime(state.task_runtime);
        let session = bind_thread(&host, "caller").await;

        let call = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
            "name":"list_agent_options","arguments":{"sectionId":"project","provider":"codex","model":"sol"}
        }});
        let response = response_json(bound_request(&host, &session, call).await).await;
        assert_eq!(response["result"]["isError"], false);
        let answer: Value =
            serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(answer["permissionModel"], "sol");
        let modes = &answer["permissionModes"];
        assert_eq!(modes["defaultMode"], "askForApproval");
        let full = modes["options"]
            .as_array()
            .unwrap()
            .iter()
            .find(|option| option["mode"] == "fullAccess")
            .unwrap();
        assert_eq!(full["allowed"], false);
        assert!(full["unavailableReason"].is_string());

        let calls = client.mock_requests().await;
        let profiles = calls
            .iter()
            .find(|(method, _)| method == "permissionProfile/list")
            .unwrap();
        assert_eq!(profiles.1["cwd"], json!(cwd));
        let config = calls
            .iter()
            .find(|(method, _)| method == "config/read")
            .unwrap();
        assert_eq!(config.1["cwd"], json!(cwd));
    }

    #[tokio::test]
    async fn a_bound_codex_task_reads_archived_claude_items_through_mcp_without_starting_either_model()
     {
        let host = memory_host("http://127.0.0.1:5177".into());
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask::new("receiver", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let source = "bc2500b7-3062-488f-b46c-f3719136d742";
        store
            .claim(
                ManagedTask::new(
                    source,
                    RunBy::Claude {
                        cwd: "/history-project".into(),
                        config_dir: None,
                    },
                    None,
                    None,
                    None,
                ),
                1,
            )
            .unwrap();
        store.archive(source, 2).unwrap();

        let projects = tempfile::tempdir().unwrap();
        let (claude, runner) = ClaudeClient::mock_writing_to(projects.path().to_path_buf());
        claude.write_test_transcript("/history-project", source, &format!("{}\n{}\n",
            json!({"type":"user","uuid":"question","promptSource":"sdk","message":{"role":"user","content":"Original goal"}}),
            json!({"type":"assistant","uuid":"answer","parentUuid":"question","message":{"role":"assistant","content":[{"type":"text","text":"Original decision"}]}})));
        let codex = CodexThreadClient::mock(Vec::new());
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            claude,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store,
            shutdown,
        );
        runtime.install_test_client(1, codex.clone()).await;
        host.attach_runtime(runtime);
        let caller = bind_thread(&host, "receiver").await;

        let call = |arguments| json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"read_task_history","arguments":arguments}});
        let first = response_json(
            bound_request(&host, &caller, call(json!({"taskId":source,"limit":1}))).await,
        )
        .await;
        assert_eq!(first["result"]["isError"], false, "{first}");
        let first: Value =
            serde_json::from_str(first["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(first["source"]["provider"], "claude");
        assert_eq!(first["turns"][0]["items"][0]["text"], "Original decision");
        assert_eq!(first["turns"][0]["partial"], true);

        let older = response_json(
            bound_request(
                &host,
                &caller,
                call(json!({"taskId":source,"cursor":first["nextCursor"],"limit":1})),
            )
            .await,
        )
        .await;
        assert_eq!(older["result"]["isError"], false, "{older}");
        let older: Value =
            serde_json::from_str(older["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(older["turns"][0]["items"][0]["text"], "Original goal");
        assert!(older["nextCursor"].is_null());

        for bad in [
            json!({"taskId":"unmanaged"}),
            json!({"taskId":source,"limit":0}),
            json!({"taskId":source,"cursor":"stale"}),
        ] {
            let error = response_json(bound_request(&host, &caller, call(bad)).await).await;
            assert_eq!(error["result"]["isError"], true, "{error}");
        }
        assert!(runner.spawned(source).await.is_none());
        assert!(codex.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn a_bound_connection_reads_its_tasks_name_without_asking_codex() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask {
                    display_name: "Codex MCP task".to_string(),
                    ..ManagedTask::new("thread_1", RunBy::Codex, None, None, None)
                },
                1,
            )
            .unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            shutdown,
        );
        runtime.install_test_client(1, client.clone()).await;
        host.attach_runtime(runtime);
        let managed = bind_thread(&host, "thread_1").await;
        let unmanaged = bind_thread(&host, "thread_2").await;
        let read_name = |arguments: Value| {
            json!({
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": { "name": "read_current_task_name", "arguments": arguments },
            })
        };

        for nothing in [json!({}), Value::Null] {
            let named =
                response_json(bound_request(&host, &managed, read_name(nothing)).await).await;
            assert_eq!(named["result"]["isError"], false, "{named}");
            assert_eq!(named["result"]["content"][0]["text"], "Codex MCP task");
        }

        let with_arguments = response_json(
            bound_request(
                &host,
                &managed,
                read_name(json!({ "threadId": "thread_2" })),
            )
            .await,
        )
        .await;
        assert_eq!(with_arguments["result"]["isError"], true);
        assert_eq!(
            with_arguments["result"]["content"][0]["text"],
            "`read_current_task_name` takes no arguments."
        );

        let refused =
            response_json(bound_request(&host, &unmanaged, read_name(json!({}))).await).await;
        assert_eq!(refused["result"]["isError"], true);
        assert_eq!(
            refused["result"]["content"][0]["text"],
            "Caffold can only read the name of a task that it manages."
        );
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn copilot_reads_its_task_name_through_its_http_address() {
        let host = HttpMcpHost::copilot("http://localhost", McpSessionSigner::memory());
        let store = TaskStore::memory().unwrap();
        let mut task = ManagedTask::new(
            "cp-task",
            RunBy::Copilot {
                cwd: "/project".into(),
            },
            None,
            None,
            None,
        );
        task.display_name = "Copilot review".into();
        store.claim(task, 1).unwrap();
        let (shutdown, _) = broadcast::channel(1);
        host.attach_runtime(TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store,
            shutdown,
        ));
        let binding = host.bindings.bind("cp-task");
        let initialized = send(
            host.router(),
            "/api/copilot/mcp",
            Some(&binding),
            None,
            initialize("2025-06-18"),
        )
        .await;
        let session = session_header(&initialized);

        let call = json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": "read_current_task_name", "arguments": {} } });
        let reply = send(
            host.router(),
            "/api/copilot/mcp",
            Some(&binding),
            Some(&session),
            call,
        )
        .await;
        assert_eq!(reply.status(), StatusCode::OK);
        assert_eq!(
            response_json(reply).await,
            json!({ "jsonrpc": "2.0", "id": 7, "result": { "content": [{ "type": "text", "text": "Copilot review" }], "isError": false } })
        );
    }

    #[tokio::test]
    async fn a_bound_connection_reads_its_tasks_agent_settings_without_asking_codex() {
        let host = memory_host("http://127.0.0.1:5177".to_string());
        let store = TaskStore::memory().unwrap();
        store
            .claim(
                ManagedTask {
                    speed: "ultrafast".to_string(),
                    permission_mode: Some("caffold:decides".to_string()),
                    ..ManagedTask::new(
                        "thread_1",
                        RunBy::Codex,
                        None,
                        Some("gpt-6-astra".to_string()),
                        Some("max".to_string()),
                    )
                },
                1,
            )
            .unwrap();
        store
            .claim(
                ManagedTask::new("thread_2", RunBy::Codex, None, None, None),
                1,
            )
            .unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let (shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            shutdown,
        );
        runtime.install_test_client(1, client.clone()).await;
        host.attach_runtime(runtime);
        let recorded = bind_thread(&host, "thread_1").await;
        let unrecorded = bind_thread(&host, "thread_2").await;
        let unmanaged = bind_thread(&host, "thread_3").await;
        let read_settings = |arguments: Value| {
            json!({
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": { "name": "read_current_task_agent_settings", "arguments": arguments },
            })
        };

        for nothing in [json!({}), Value::Null] {
            let read =
                response_json(bound_request(&host, &recorded, read_settings(nothing)).await).await;
            assert_eq!(read["result"]["isError"], false, "{read}");
            assert_eq!(
                read["result"]["content"][0]["text"],
                r#"{"agent":"codex","model":"gpt-6-astra","reasoningEffort":"max","speed":"ultrafast","permissionMode":"caffold:decides"}"#
            );
        }

        let read =
            response_json(bound_request(&host, &unrecorded, read_settings(json!({}))).await).await;
        assert_eq!(
            read["result"]["content"][0]["text"],
            r#"{"agent":"codex","model":null,"reasoningEffort":null,"speed":"default","permissionMode":null}"#
        );

        let with_arguments = response_json(
            bound_request(
                &host,
                &recorded,
                read_settings(json!({ "threadId": "thread_2" })),
            )
            .await,
        )
        .await;
        assert_eq!(with_arguments["result"]["isError"], true);
        assert_eq!(
            with_arguments["result"]["content"][0]["text"],
            "`read_current_task_agent_settings` takes no arguments."
        );

        let refused =
            response_json(bound_request(&host, &unmanaged, read_settings(json!({}))).await).await;
        assert_eq!(refused["result"]["isError"], true);
        assert_eq!(
            refused["result"]["content"][0]["text"],
            "Caffold can only read the agent settings of a task that it manages."
        );
        assert!(client.mock_requests().await.is_empty());
    }

    /// The answer is Caffold's record, so an agent that cannot be reached
    /// answers the same as one that can.
    #[tokio::test]
    async fn grok_and_antigravity_tasks_read_their_agent_settings_while_unreachable() {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().display().to_string();
        let cases = [
            (
                HttpMcpHost::grok("http://127.0.0.1:5177", McpSessionSigner::memory()),
                "/api/grok/mcp",
                RunBy::Grok { cwd: cwd.clone() },
                ("grok-4.6", "xhigh", "autoMode"),
                r#"{"agent":"grok","model":"grok-4.6","reasoningEffort":"xhigh","speed":"default","permissionMode":"autoMode"}"#,
            ),
            (
                HttpMcpHost::antigravity("http://127.0.0.1:5177", McpSessionSigner::memory()),
                "/api/antigravity/mcp",
                RunBy::Antigravity { cwd },
                ("gemini-3.8-flash", "high", "default"),
                r#"{"agent":"antigravity","model":"gemini-3.8-flash","reasoningEffort":"high","speed":"default","permissionMode":"default"}"#,
            ),
        ];
        for (host, path, run_by, (model, effort, mode), expected) in cases {
            let store = TaskStore::memory().unwrap();
            store
                .claim(
                    ManagedTask {
                        run_by,
                        permission_mode: Some(mode.to_string()),
                        ..ManagedTask::new(
                            "thread_1",
                            RunBy::Codex,
                            None,
                            Some(model.to_string()),
                            Some(effort.to_string()),
                        )
                    },
                    1,
                )
                .unwrap();
            let (shutdown, _) = broadcast::channel(1);
            host.attach_runtime(TaskRuntime::for_tests(
                ClaudeClient::mock().0,
                GrokClient::unreachable(),
                AntigravityClient::uninstalled(),
                TaskSessions::default(),
                TaskEvents::default(),
                store,
                shutdown,
            ));
            let binding = host.bindings.bind("thread_1");
            let session = session_header(
                &send(
                    host.router(),
                    path,
                    Some(&binding),
                    None,
                    initialize("2025-06-18"),
                )
                .await,
            );

            let read = response_json(
                send(
                    host.router(),
                    path,
                    Some(&binding),
                    Some(&session),
                    json!({
                        "jsonrpc": "2.0",
                        "id": 5,
                        "method": "tools/call",
                        "params": { "name": "read_current_task_agent_settings", "arguments": {} },
                    }),
                )
                .await,
            )
            .await;

            assert_eq!(read["result"]["isError"], false, "{read}");
            assert_eq!(read["result"]["content"][0]["text"], expected);
        }
    }

    fn git(path: &Path, args: &[&str]) {
        let output = Command::new("git")
            .args(args)
            .current_dir(path)
            .output()
            .expect("git runs");
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn git_is_available() -> bool {
        Command::new("git")
            .arg("--version")
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    }

    async fn task_call(app: &Router, request: Request<Body>) -> (StatusCode, Value) {
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json = if body.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&body).unwrap()
        };
        (status, json)
    }

    /// A Grok Task keeps Notes through its own address, and the Notes record
    /// which Task wrote them.
    #[tokio::test]
    async fn a_grok_task_keeps_notes_through_its_own_address() {
        use std::fs;

        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("bridge.md"), "# Bridge\n").unwrap();
        let (state, leader, _memory, host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let store = state.task_store.clone();
        let app = router(state);

        let (status, created) = task_call(
            &app,
            Request::post("/api/tasks")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({ "titleSource": "Keep notes", "provider": "grok" }).to_string(),
                ))
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{created}");
        let thread_id = created["detail"]["taskId"].as_str().unwrap().to_string();
        let asked = leader.wait_for("session/new").await;
        let token = asked["mcpServers"][0]["headers"][0]["value"]
            .as_str()
            .unwrap()
            .to_string();
        let session =
            session_header(&request(&host, Some(&token), None, initialize("2025-11-25")).await);
        let call = |id: u64, tool: &str, arguments: Value| {
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": tool, "arguments": arguments },
            })
        };

        let created_note = response_json(
            request(
                &host,
                Some(&token),
                Some(&session),
                call(
                    2,
                    "create_note",
                    json!({ "name": "Bridge", "contentPath": "bridge.md" }),
                ),
            )
            .await,
        )
        .await;
        assert_eq!(created_note["result"]["isError"], false, "{created_note}");
        let answer: Value = serde_json::from_str(
            created_note["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        let note_id = answer["noteId"].as_str().unwrap().to_string();

        let refused = response_json(
            request(
                &host,
                Some(&token),
                Some(&session),
                call(
                    3,
                    "delete_note_directory",
                    json!({ "directoryId": "missing" }),
                ),
            )
            .await,
        )
        .await;
        assert_eq!(refused["result"]["isError"], true);
        assert_eq!(
            refused["result"]["content"][0]["text"],
            "No Note directory has the id `missing`."
        );

        let note = store
            .read(|tables| tables.note(&note_id))
            .unwrap()
            .expect("the Note is stored");
        assert_eq!(note.content, "# Bridge\n");
        assert_eq!(note.created_by_task_id, thread_id);
        assert_eq!(note.updated_by_task_id, thread_id);
    }

    /// A Grok Task calls the rename and isolate tools through its own address:
    /// the binding its session was started with names the Task, the rename
    /// lands on the row and on the leader's session, and isolating prepares
    /// the worktree and writes down the move without moving anything yet.
    #[tokio::test]
    async fn a_grok_task_renames_and_isolates_itself_through_its_own_address() {
        if !git_is_available() {
            return;
        }
        let root = tempfile::tempdir().unwrap();
        git(root.path(), &["init", "--initial-branch=main"]);
        fs::write(root.path().join("README.md"), "hello\n").unwrap();
        git(root.path(), &["add", "README.md"]);
        git(
            root.path(),
            &[
                "-c",
                "user.email=caffold@test",
                "-c",
                "user.name=Caffold",
                "commit",
                "-m",
                "start",
            ],
        );

        let (state, leader, _memory, host) = task_state_with_grok(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        let store = state.task_store.clone();
        let bindings_dir = root.path().join(".caffold-test/grok/bindings");
        let app = router(state);

        let (status, created) = task_call(
            &app,
            Request::post("/api/tasks")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({ "titleSource": "Look into the bridge", "provider": "grok" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{created}");
        let thread_id = created["detail"]["taskId"].as_str().unwrap().to_string();
        let asked = leader.wait_for("session/new").await;
        let server = &asked["mcpServers"][0];
        assert_eq!(server["url"], host.endpoint());
        let token = server["headers"][0]["value"].as_str().unwrap().to_string();
        let home = asked["cwd"].as_str().unwrap().to_string();

        let initialized = request(&host, Some(&token), None, initialize("2025-11-25")).await;
        assert_eq!(initialized.status(), StatusCode::OK);
        let session = session_header(&initialized);
        let call = |id: u64, tool: &str, arguments: Value| {
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": tool, "arguments": arguments },
            })
        };

        let renamed = response_json(
            request(
                &host,
                Some(&token),
                Some(&session),
                call(
                    2,
                    "rename_current_task",
                    json!({ "name": "  Grok bridge  " }),
                ),
            )
            .await,
        )
        .await;
        assert_eq!(
            renamed["result"]["content"][0]["text"],
            "Renamed the current Caffold task to `Grok bridge`.",
            "{renamed}"
        );
        let retitled = leader.wait_for("_x.ai/session/rename").await;
        assert_eq!(retitled["sessionId"], thread_id);
        assert_eq!(retitled["title"], "Grok bridge");
        assert_eq!(
            store.get(&thread_id).unwrap().unwrap().display_name,
            "Grok bridge"
        );

        let isolated = response_json(
            request(
                &host,
                Some(&token),
                Some(&session),
                call(
                    3,
                    "isolate_current_task",
                    json!({ "branchName": "grok-bridge" }),
                ),
            )
            .await,
        )
        .await;
        let text = isolated["result"]["content"][0]["text"].as_str().unwrap();
        assert!(
            text.starts_with("Prepared the current Caffold task on branch `grok-bridge` at `"),
            "{text}"
        );
        assert!(text.contains("End this turn; the user's next request will continue there."));
        let worktree = store
            .worktree_for_task(&thread_id)
            .unwrap()
            .expect("the Task owns a worktree now");

        // Nothing is running, so the move follows at once: the session is
        // forked into the worktree, the Task re-bound to the copy, and the
        // source closed.
        let binding_file = bindings_dir.join(format!("{thread_id}.json"));
        let binding = timeout(Duration::from_secs(5), async {
            loop {
                let binding: Value =
                    serde_json::from_str(&fs::read_to_string(&binding_file).unwrap()).unwrap();
                if binding["switch"].is_null() {
                    return binding;
                }
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the move settles");
        assert_eq!(binding["current"]["cwd"], worktree.worktree_path);
        let copy = binding["current"]["sessionId"]
            .as_str()
            .unwrap()
            .to_string();
        assert_ne!(copy, thread_id);
        assert_eq!(binding["history"][0]["sessionId"], thread_id);
        assert_eq!(binding["history"][0]["closePending"], false);
        let forked = leader.wait_for("_x.ai/session/fork").await;
        assert_eq!(forked["sourceSessionId"], thread_id);
        assert_eq!(forked["sourceCwd"], home);
        assert_eq!(forked["newCwd"], worktree.worktree_path);
        assert_eq!(forked["newSessionId"], copy);
        assert_eq!(leader.wait_for("session/load").await["sessionId"], copy);
        assert_eq!(
            leader.wait_for("session/close").await["sessionId"],
            thread_id
        );

        let again = response_json(
            request(
                &host,
                Some(&token),
                Some(&session),
                call(4, "isolate_current_task", json!({})),
            )
            .await,
        )
        .await;
        let text = again["result"]["content"][0]["text"].as_str().unwrap();
        assert!(
            text.starts_with(
                "The current Caffold task is already isolated on branch `grok-bridge` at `"
            ),
            "{text}"
        );
        let binding: Value =
            serde_json::from_str(&fs::read_to_string(&binding_file).unwrap()).unwrap();
        assert!(
            binding["switch"].is_null(),
            "asking again plans no second move"
        );
        assert_eq!(binding["current"]["sessionId"], copy);

        // The next message runs in the worktree, on the copy.
        let (status, prompted) = task_call(
            &app,
            Request::post(format!("/api/tasks/{thread_id}/prompts"))
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({ "prompt": "Carry on here." }).to_string(),
                ))
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{prompted}");
        let prompt = leader.wait_for("session/prompt").await;
        assert_eq!(prompt["sessionId"], copy);
        assert_eq!(prompt["prompt"][0]["text"], "Carry on here.");
    }

    async fn start_live_mcp_host(
        address: std::net::SocketAddr,
        state_dir: &std::path::Path,
        tools: Vec<Value>,
    ) -> anyhow::Result<(
        HttpMcpHost<CodexMcpBindings>,
        std::net::SocketAddr,
        broadcast::Sender<()>,
        tokio::task::JoinHandle<std::io::Result<()>>,
    )> {
        let listener = tokio::net::TcpListener::bind(address)
            .await
            .context("bind live MCP endpoint")?;
        let address = listener.local_addr()?;
        let endpoint = format!("http://{address}");
        let host = HttpMcpHost::codex_with_tools(
            &endpoint,
            McpSessionSigner::persistent(state_dir.to_path_buf()),
            tools,
        );
        let (server_shutdown, _) = broadcast::channel(1);
        let shutdown = server_shutdown.clone();
        let mcp_router = host.router();
        let server = tokio::spawn(async move {
            axum::serve(listener, mcp_router)
                .with_graceful_shutdown(async move {
                    let mut receiver = shutdown.subscribe();
                    let _ = receiver.recv().await;
                })
                .await
        });
        Ok((host, address, server_shutdown, server))
    }

    async fn stop_live_mcp_host(
        shutdown: broadcast::Sender<()>,
        mut server: tokio::task::JoinHandle<std::io::Result<()>>,
    ) {
        let _ = shutdown.send(());
        if tokio::time::timeout(std::time::Duration::from_secs(5), &mut server)
            .await
            .is_err()
        {
            server.abort();
            let _ = server.await;
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "requires the installed Codex CLI; uses an isolated home, socket and local model"]
    async fn live_codex_rediscovers_changed_tools_after_the_running_turn() -> anyhow::Result<()> {
        use crate::app::tasks::sessions::PromptTarget;
        use axum::http::header::CONTENT_TYPE;
        use tokio::sync::{mpsc, oneshot};

        // Hold the model response across replacement and inspect the tools
        // Codex actually offers on each turn. A direct tool call alone can
        // reach a server without proving that the model discovered the tool.
        let (requests, mut model) = mpsc::unbounded_channel();
        let responses = post(move |Json(body): Json<Value>| {
            let requests = requests.clone();
            async move {
                let (finish, wait) = oneshot::channel::<()>();
                let names = body["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|tool| tool["name"] == "mcp__caffold")
                    .flat_map(|namespace| namespace["tools"].as_array().unwrap())
                    .map(|tool| tool["name"].as_str().unwrap().to_owned())
                    .collect::<Vec<_>>();
                requests.send((names, finish)).unwrap();
                wait.await.unwrap();
                (
                    [(CONTENT_TYPE, "text/event-stream")],
                    concat!(
                        "data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_1\"}}\n\n",
                        "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_1\",\"status\":\"completed\",\"output\":[]}}\n\n",
                    ),
                )
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let model_address = listener.local_addr()?;
        let model_server = tokio::spawn(async move {
            let router = Router::new().route("/v1/responses", responses);
            axum::serve(listener, router).await.unwrap();
        });

        let home = tempfile::tempdir()?;
        fs::write(
            home.path().join("config.toml"),
            format!(
                r#"model = "gpt-5.4"
model_provider = "fixture"
[model_providers.fixture]
name = "Local fixture"
base_url = "http://{model_address}/v1"
wire_api = "responses"
supports_websockets = false
"#
            ),
        )?;
        let mut app_server = SocketAppServer::start_with_home(Some(home.path().to_owned())).await?;
        let installation = inspect_codex_installation()
            .await
            .map_err(|error| anyhow::anyhow!(error.diagnostic_message))?;

        let project = tempfile::tempdir()?;
        let cwd = project.path().to_str().unwrap();
        let keys = home.path().join("mcp");
        let mut original = caffold_mcp_tools();
        original.retain(|tool| tool["name"] == "rename_current_task");
        let (host, address, shutdown, server) =
            start_live_mcp_host(SocketAddr::from(([127, 0, 0, 1], 0)), &keys, original).await?;
        let first = CodexThreadClient::start_with_installation_and_mcp_at_socket(
            &installation,
            &app_server.socket_path,
            host.bindings(),
        )
        .await?;

        let started = first
            .start_thread(cwd, None, NORMAL_SERVICE_TIER_ID)
            .await?;
        let id = &started.thread_id;
        let turn = first
            .start_turn(id, cwd, "Before", &[], CodexTurnOptions::default())
            .await?;
        let (before, finish) = timeout(Duration::from_secs(10), model.recv())
            .await?
            .context("model received no request")?;
        assert_eq!(before, ["rename_current_task"]);

        stop_live_mcp_host(shutdown, server).await;
        let mut updated = caffold_mcp_tools();
        updated.retain(|tool| tool["name"] == "read_current_task_name");
        let (replacement, _, shutdown, server) =
            start_live_mcp_host(address, &keys, updated).await?;
        let client = CodexThreadClient::start_with_installation_and_mcp_at_socket(
            &installation,
            &app_server.socket_path,
            replacement.bindings(),
        )
        .await?;
        let state =
            task_state_with_codex_client(RootedFs::new(project.path()).unwrap(), client.clone())
                .await;
        state
            .task_store
            .claim(
                ManagedTask {
                    display_name: "Original Task".into(),
                    ..ManagedTask::new(id, RunBy::Codex, None, None, None)
                },
                1,
            )
            .unwrap();
        replacement.attach_runtime(state.task_runtime.clone());
        state.task_runtime.spawn_test_bridge(client.clone(), 1);

        let sessions = &state.task_sessions;
        let driver = client.driver();
        sessions.recover_loaded_thread(&driver, 1, id).await?;
        first.shutdown().await;
        let request = sessions.reserve_request(id).await;
        let running = sessions.prepare_prompt(&driver, 1, id).await?;
        assert!(matches!(running, PromptTarget::Steer { turn_id } if turn_id == turn.turn_id));
        drop(request);

        finish.send(()).unwrap();
        timeout(Duration::from_secs(10), async {
            while sessions.snapshot(id).await.unwrap().runtime_lease {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await?;
        let _request = sessions.reserve_request(id).await;
        let next = sessions.prepare_prompt(&driver, 1, id).await?;
        assert!(matches!(next, PromptTarget::Start { .. }));

        let mut events = client.subscribe();
        client
            .start_turn(id, cwd, "After", &[], CodexTurnOptions::default())
            .await?;
        let (after, finish) = timeout(Duration::from_secs(10), model.recv())
            .await?
            .context("model received no request")?;
        assert_eq!(after, ["read_current_task_name"]);
        let called = client
            .call_mcp_tool_for_test(id, "read_current_task_name", json!({}))
            .await?;
        assert_eq!(called["content"][0]["text"], "Original Task");
        finish.send(()).unwrap();

        timeout(Duration::from_secs(10), async {
            while let Ok(event) = events.recv().await {
                if matches!(event, CodexRuntimeEvent::Notification(
                    CodexNotification::TurnCompleted { thread_id, .. }
                ) if thread_id == *id)
                {
                    return Ok(());
                }
            }
            anyhow::bail!("Codex closed before completing the second turn")
        })
        .await??;

        client.shutdown().await;
        app_server.stop().await;
        stop_live_mcp_host(shutdown, server).await;
        model_server.abort();
        Ok(())
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "requires an installed authenticated Codex CLI; no model turn is submitted"]
    async fn live_codex_mcp_accepts_note_file_input_through_the_installed_cli() {
        use anyhow::{Result, ensure};

        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().join("task");
        fs::create_dir(&cwd).unwrap();
        fs::write(root.path().join("result.md"), "\u{feff}# File\r\n").unwrap();
        let (host, _, shutdown, server) = start_live_mcp_host(
            SocketAddr::from(([127, 0, 0, 1], 0)),
            &root.path().join("mcp"),
            caffold_mcp_tools(),
        )
        .await
        .unwrap();

        let store = TaskStore::memory().unwrap();
        let (runtime_shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            runtime_shutdown,
        )
        .with_filesystem(Arc::new(RootedFs::new(root.path()).unwrap()));
        host.attach_runtime(runtime.clone());
        let installation = inspect_codex_installation().await.unwrap();
        let client =
            CodexThreadClient::start_with_installation_and_mcp(&installation, host.bindings())
                .await
                .unwrap();
        runtime.install_test_client(1, client.clone()).await;

        let mut thread_id = None;
        let result: Result<()> = async {
            let started = client.start_thread(cwd.to_str().unwrap(), None, NORMAL_SERVICE_TIER_ID).await?;
            thread_id = Some(started.thread_id.clone());
            store.claim(ManagedTask::new(&started.thread_id, RunBy::Codex, None, None, None), 1)?;
            let created = client.call_mcp_tool_for_test(&started.thread_id, "create_note", json!({"name": "Live file", "contentPath": "../result.md"})).await?;
            ensure!(created["isError"] != true, "{created}");
            let answer: Value = serde_json::from_str(created["content"][0]["text"].as_str().context("Note result text")?)?;
            let note_id = answer["noteId"].as_str().context("created Note id")?;
            let note = store.read(|tables| tables.note(note_id))?.context("stored Note")?;
            ensure!(note.content == "\u{feff}# File\r\n");

            std::fs::write(root.path().join("result.md"), "# Changed\n")?;
            let updated = client.call_mcp_tool_for_test(&started.thread_id, "update_note_content", json!({"noteId": note_id, "contentPath": root.path().join("result.md"), "expectedContentVersion": 1})).await?;
            ensure!(updated["isError"] != true, "{updated}");
            let stale = client.call_mcp_tool_for_test(&started.thread_id, "update_note_content", json!({"noteId": note_id, "contentPath": root.path().join("result.md"), "expectedContentVersion": 1})).await?;
            ensure!(stale["isError"] == true, "{stale}");
            ensure!(store.read(|tables| tables.note(note_id))?.context("updated Note")?.content_version == 2);

            let listed = client.call_mcp_tool_for_test(&started.thread_id, "list_note_versions", json!({"noteId": note_id})).await?;
            let list: Value = serde_json::from_str(listed["content"][0]["text"].as_str().context("version list")?)?;
            ensure!(list["versions"][0]["contentVersion"] == 2 && list["versions"][1]["contentVersion"] == 1);
            let read = client.call_mcp_tool_for_test(&started.thread_id, "read_note_version", json!({"noteId":note_id, "contentVersion":1})).await?;
            let version: Value = serde_json::from_str(read["content"][0]["text"].as_str().context("historical body")?)?;
            ensure!(version["content"] == "\u{feff}# File\r\n");
            Ok(())
        }.await;

        let cleanup = match thread_id {
            Some(thread_id) => client.delete_thread(&thread_id).await,
            None => Ok(()),
        };
        client.shutdown().await;
        stop_live_mcp_host(shutdown, server).await;
        result.expect("real Codex CLI forwards file input and version conflicts");
        cleanup.expect("delete the isolated live test thread");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "requires an authenticated installed Codex app-server"]
    async fn live_codex_mcp_survives_backend_replacement_and_runtime_reattachment() {
        use anyhow::ensure;
        use tokio::time::timeout;

        let root = tempfile::tempdir()
            .context("create live MCP test root")
            .unwrap();
        let project = root.path().join("project");
        let capability_state = root.path().join("codex-mcp");
        std::fs::create_dir(&project)
            .context("create live MCP test project")
            .unwrap();
        let (host, address, server_shutdown, server) = start_live_mcp_host(
            std::net::SocketAddr::from(([127, 0, 0, 1], 0)),
            &capability_state,
            caffold_mcp_tools(),
        )
        .await
        .expect("start the first live MCP host");
        let bindings = host.bindings();
        let mut active_server = Some((server_shutdown, server));

        let store = TaskStore::memory().unwrap();
        let (runtime_shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            runtime_shutdown,
        );
        host.attach_runtime(runtime.clone());
        let installation = inspect_codex_installation()
            .await
            .expect("inspect installed Codex for the live MCP test");
        let client = CodexThreadClient::start_with_installation_and_mcp(&installation, bindings)
            .await
            .expect("connect live Codex app-server with Caffold MCP");
        runtime.install_test_client(1, client.clone()).await;

        let mut created_thread_id = None;
        let mut cleanup_client = client.clone();
        let result: anyhow::Result<()> = async {
            let started = client
                .start_thread(
                    project.to_str().context("live project path is not UTF-8")?,
                    None,
                    NORMAL_SERVICE_TIER_ID,
                )
                .await
                .context("start live MCP-backed Codex thread")?;
            let thread_id = started.thread_id.clone();
            created_thread_id = Some(thread_id.clone());
            store.claim(
                ManagedTask::new(&thread_id, RunBy::Codex, None, None, None),
                1,
            )?;

            let bootstrap_call = client
                .call_mcp_tool_for_test(
                    &thread_id,
                    "rename_current_task",
                    json!({ "name": "Live Caffold MCP bootstrap verified" }),
                )
                .await
                .context("call Caffold MCP immediately after session promotion")?;
            ensure!(
                bootstrap_call["content"][0]["text"]
                    .as_str()
                    .is_some_and(|text| text.contains("bootstrap verified")),
                "promoted MCP session returned an unexpected result: {bootstrap_call}"
            );

            let first = client
                .mcp_server_status_for_test(&thread_id)
                .await
                .context("read initial live MCP inventory")?;
            let first_status = first.to_string();
            ensure!(
                !first_status.contains(CAFFOLD_MCP_BINDING_HEADER)
                    && !first_status.contains("\"p1.")
                    && !first_status.contains("\"b1.")
                    && !first_status.contains("\"s1."),
                "Codex MCP status exposed Caffold's header capability"
            );

            // Verify the first model-initiated tool call reaches the bound MCP session.
            let mut events = client.subscribe();
            client
                .start_turn(
                    &thread_id,
                    project.to_str().context("live project path is not UTF-8")?,
                    "Use the rename_current_task tool to rename the current Caffold task to exactly \"Live Caffold MCP first turn\". You must call the tool; do not merely say it was renamed. After the tool succeeds, reply with exactly MCP-READY. Do not run commands or modify files.",
                    &[],
                    CodexTurnOptions {
                        model: Some("gpt-6-luna".to_string()),
                        effort: Some("low".to_string()),
                        service_tier: Some(NORMAL_SERVICE_TIER_ID.to_string()),
                        ..CodexTurnOptions::default()
                    },
                )
                .await
                .context("start the live MCP persistence turn")?;
            timeout(std::time::Duration::from_secs(120), async {
                loop {
                    match events.recv().await {
                        Ok(CodexRuntimeEvent::ServerRequest(request)) => break Err(anyhow::anyhow!(
                            "unexpected server request during live MCP persistence turn: {request:?}"
                        )),
                        Ok(CodexRuntimeEvent::Notification(
                            CodexNotification::TurnCompleted {
                                thread_id: completed,
                                ..
                            },
                        )) if completed == thread_id => break Ok::<(), anyhow::Error>(()),
                        Ok(CodexRuntimeEvent::Error { message }) => {
                            break Err(anyhow::anyhow!(message));
                        }
                        Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                        Err(error) => break Err(anyhow::anyhow!(error)),
                    }
                }
            })
            .await
            .context("wait for live MCP persistence turn")??;
            let first_renamed = client
                .read_thread(&thread_id)
                .await
                .context("read thread after model-driven MCP rename")?;
            ensure!(
                first_renamed.name.as_deref() == Some("Live Caffold MCP first turn"),
                "model did not call rename_current_task through MCP"
            );
            let provider_history = serde_json::to_string(&first_renamed)?;
            ensure!(
                !provider_history.contains(CAFFOLD_MCP_BINDING_HEADER)
                    && !provider_history.contains("\"p1.")
                    && !provider_history.contains("\"b1.")
                    && !provider_history.contains("\"s1."),
                "provider thread history exposed Caffold's header capability"
            );

            // Replace only Caffold's HTTP/backend generation. The provider
            // thread, proxy, and its already initialized MCP client remain
            // alive and keep the original header and endpoint.
            let (shutdown, server) = active_server
                .take()
                .context("first live MCP host was not running")?;
            stop_live_mcp_host(shutdown, server).await;
            let (replacement_host, replacement_address, shutdown, server) =
                start_live_mcp_host(address, &capability_state, caffold_mcp_tools())
                    .await
                    .context("start the replacement live MCP host on the original endpoint")?;
            ensure!(replacement_address == address, "replacement MCP endpoint changed");
            active_server = Some((shutdown, server));
            let (replacement_shutdown, _) = broadcast::channel(1);
            let replacement_runtime = TaskRuntime::for_tests(
                ClaudeClient::mock().0,
                GrokClient::unreachable(),
                AntigravityClient::uninstalled(),
                TaskSessions::default(),
                TaskEvents::default(),
                store.clone(),
                replacement_shutdown,
            );
            replacement_runtime
                .install_test_client(1, client.clone())
                .await;
            replacement_host.attach_runtime(replacement_runtime.clone());

            let survived = client
                .call_mcp_tool_for_test(
                    &thread_id,
                    "rename_current_task",
                    json!({ "name": "Live Caffold MCP backend survived" }),
                )
                .await
                .context("call through the pre-replacement MCP connection")?;
            ensure!(
                survived["content"][0]["text"]
                    .as_str()
                    .is_some_and(|text| text.contains("backend survived")),
                "pre-replacement MCP connection returned an unexpected result: {survived}"
            );

            // Reattach through a second proxy without closing the first one.
            // Both capability generations must overlap until Task deletion.
            let next_client = CodexThreadClient::start_with_installation_and_mcp(
                &installation,
                replacement_host.bindings(),
            )
            .await
            .context("connect a replacement Codex app-server proxy")?;
            cleanup_client = next_client.clone();
            replacement_runtime
                .install_test_client(2, next_client.clone())
                .await;
            next_client
                .resume_thread_with_page(&thread_id, false, NORMAL_SERVICE_TIER_ID)
                .await
                .context("resume through the replacement Caffold MCP generation")?;

            let called = next_client
                .call_mcp_tool_for_test(
                    &thread_id,
                    "rename_current_task",
                    json!({ "name": "Live Caffold MCP reattached" }),
                )
                .await
                .context("call through the reattached MCP connection")?;
            ensure!(
                called["content"][0]["text"]
                    .as_str()
                    .is_some_and(|text| text.contains("reattached")),
                "reattached MCP call returned an unexpected result: {called}"
            );
            let overlap = client
                .call_mcp_tool_for_test(
                    &thread_id,
                    "rename_current_task",
                    json!({ "name": "Live Caffold MCP overlap verified" }),
                )
                .await
                .context("call again through the older live MCP connection")?;
            ensure!(
                overlap["content"][0]["text"]
                    .as_str()
                    .is_some_and(|text| text.contains("overlap verified")),
                "older live MCP connection was revoked during reattach: {overlap}"
            );
            ensure!(
                next_client
                    .read_thread(&thread_id)
                    .await
                    .context("read thread after overlapping MCP calls")?
                    .name
                    .as_deref()
                    == Some("Live Caffold MCP overlap verified"),
                "overlapping live MCP call did not rename the provider thread"
            );
            eprintln!("LIVE_CODEX_MCP thread={thread_id}");
            Ok(())
        }
        .await;

        let cleanup_result = match created_thread_id {
            Some(thread_id) => cleanup_client
                .delete_thread(&thread_id)
                .await
                .context("delete live backend-replacement test thread"),
            None => Ok(()),
        };
        cleanup_client.shutdown().await;
        client.shutdown().await;
        if let Some((shutdown, server)) = active_server {
            stop_live_mcp_host(shutdown, server).await;
        }
        result.expect("live Caffold-owned Codex MCP replacement contract");
        cleanup_result.expect("clean up live backend-replacement test thread");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "requires authenticated Codex; restarts only a test-owned app-server"]
    async fn live_codex_mcp_survives_an_isolated_app_server_restart() {
        use anyhow::ensure;
        use tokio::time::timeout;

        let root = tempfile::tempdir()
            .context("create runtime-restart MCP test root")
            .unwrap();
        let project = root.path().join("project");
        let capability_state = root.path().join("codex-mcp");
        std::fs::create_dir(&project)
            .context("create runtime-restart MCP project")
            .unwrap();
        let (host, _, server_shutdown, server) = start_live_mcp_host(
            std::net::SocketAddr::from(([127, 0, 0, 1], 0)),
            &capability_state,
            caffold_mcp_tools(),
        )
        .await
        .expect("start runtime-restart MCP host");
        let mut app_server = SocketAppServer::start()
            .await
            .expect("start isolated Codex app-server");
        let installation = inspect_codex_installation()
            .await
            .expect("inspect Codex for isolated runtime-restart test");

        let store = TaskStore::memory().unwrap();
        let (runtime_shutdown, _) = broadcast::channel(1);
        let runtime = TaskRuntime::for_tests(
            ClaudeClient::mock().0,
            GrokClient::unreachable(),
            AntigravityClient::uninstalled(),
            TaskSessions::default(),
            TaskEvents::default(),
            store.clone(),
            runtime_shutdown,
        );
        host.attach_runtime(runtime.clone());
        let client = CodexThreadClient::start_with_installation_and_mcp_at_socket(
            &installation,
            &app_server.socket_path,
            host.bindings(),
        )
        .await
        .expect("connect to isolated Codex app-server");
        runtime.install_test_client(1, client.clone()).await;

        let mut created_thread_id = None;
        let mut cleanup_client = client.clone();
        let result: anyhow::Result<()> = async {
            let cwd = project
                .to_str()
                .context("runtime-restart project path is not UTF-8")?;
            let started = client
                .start_thread(cwd, None, NORMAL_SERVICE_TIER_ID)
                .await
                .context("start isolated runtime MCP thread")?;
            let thread_id = started.thread_id;
            created_thread_id = Some(thread_id.clone());
            store.claim(
                ManagedTask::new(&thread_id, RunBy::Codex, None, None, None),
                1,
            )?;

            let mut events = client.subscribe();
            client
                .start_turn(
                    &thread_id,
                    cwd,
                    "Use rename_current_task to rename this Caffold task to exactly \"Live MCP before runtime restart\". You must call the tool. Then reply with exactly MCP-RUNTIME-READY. Do not run commands or modify files.",
                    &[],
                    CodexTurnOptions {
                        model: Some("gpt-6-luna".to_string()),
                        effort: Some("low".to_string()),
                        service_tier: Some(NORMAL_SERVICE_TIER_ID.to_string()),
                        ..CodexTurnOptions::default()
                    },
                )
                .await
                .context("materialize isolated runtime MCP thread")?;
            timeout(std::time::Duration::from_secs(120), async {
                loop {
                    match events.recv().await {
                        Ok(CodexRuntimeEvent::ServerRequest(request)) => break Err(anyhow::anyhow!(
                            "unexpected server request before isolated runtime restart: {request:?}"
                        )),
                        Ok(CodexRuntimeEvent::Notification(
                            CodexNotification::TurnCompleted {
                                thread_id: completed,
                                ..
                            },
                        )) if completed == thread_id => break Ok::<(), anyhow::Error>(()),
                        Ok(CodexRuntimeEvent::Error { message }) => {
                            break Err(anyhow::anyhow!(message));
                        }
                        Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                        Err(error) => break Err(anyhow::anyhow!(error)),
                    }
                }
            })
            .await
            .context("wait for isolated runtime materialization turn")??;

            client.shutdown().await;
            app_server
                .restart()
                .await
                .context("restart only the test-owned Codex app-server")?;
            let replacement = CodexThreadClient::start_with_installation_and_mcp_at_socket(
                &installation,
                &app_server.socket_path,
                host.bindings(),
            )
            .await
            .context("connect after isolated Codex app-server restart")?;
            cleanup_client = replacement.clone();
            runtime.install_test_client(2, replacement.clone()).await;
            replacement
                .resume_thread_with_page(&thread_id, false, NORMAL_SERVICE_TIER_ID)
                .await
                .context("resume MCP thread after isolated app-server restart")?;

            let called = replacement
                .call_mcp_tool_for_test(
                    &thread_id,
                    "rename_current_task",
                    json!({ "name": "Live MCP after runtime restart" }),
                )
                .await
                .context("call Caffold MCP after isolated app-server restart")?;
            ensure!(
                called["content"][0]["text"]
                    .as_str()
                    .is_some_and(|text| text.contains("after runtime restart")),
                "runtime-restarted MCP call returned an unexpected result: {called}"
            );
            ensure!(
                replacement
                    .read_thread(&thread_id)
                    .await
                    .context("read thread after isolated runtime restart")?
                    .name
                    .as_deref()
                    == Some("Live MCP after runtime restart"),
                "runtime-restarted MCP call did not affect the original Task"
            );
            eprintln!("LIVE_CODEX_MCP_RUNTIME_RESTART thread={thread_id}");
            Ok(())
        }
        .await;

        let cleanup_result = match created_thread_id {
            Some(thread_id) => cleanup_client
                .delete_thread(&thread_id)
                .await
                .context("delete live runtime-restart test thread"),
            None => Ok(()),
        };
        cleanup_client.shutdown().await;
        client.shutdown().await;
        app_server.stop().await;
        stop_live_mcp_host(server_shutdown, server).await;
        result.expect("live Caffold MCP isolated runtime-restart contract");
        cleanup_result.expect("clean up live runtime-restart test thread");
    }
}
