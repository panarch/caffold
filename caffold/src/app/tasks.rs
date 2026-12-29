mod active_list;
mod archived;
mod board;
mod bots;
mod composer_settings;
mod detail;
mod events;
mod generated_images;
mod http_mcp;
mod lifecycle;
mod live;
mod presence;
mod previews;
mod projection;
mod push;
mod recovery;
mod reference;
mod routes;
mod runtime;
mod schedules;
mod sections;
mod sent_by_agent;
pub(super) mod sessions;
mod startup;
mod sync;
pub(super) mod workspace_access;
mod worktrees;

use super::{browser_use::BrowserUse, live_updates, notes};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use axum::Router;
use tokio::sync::{broadcast, mpsc};

use crate::{
    agent::{
        antigravity::AntigravityClient, claude::ClaudeClient, codex::CodexMcpBindings,
        copilot::CopilotClient, goose::GooseClient, grok::GrokClient, muse::MuseClient,
    },
    app::{decision_model::PermissionReviewer, terminal::TaskTerminals},
    fs::RootedFs,
    server_settings::DisplayLocaleReceiver,
    task_store::TaskStore,
    watch::WatchHub,
};

#[cfg(test)]
use detail::TaskDetailSync;
use detail::{DetailContext, TaskDetailPublication};
use events::TaskEvents;
#[cfg(test)]
use http_mcp::HttpMcpHost;
pub(in crate::app) use http_mcp::HttpMcpHosts;
use lifecycle::TaskLifecycle;
use live::TaskListEvents;
pub(in crate::app::tasks) use projection::TaskRecord;
use push::{PushRuntime, PushService};
use runtime::TaskRuntime;
pub(in crate::app) use startup::PersistentTasksGateway;
use sync::TaskSync;
use worktrees::ManagedWorktrees;

pub(super) fn task_path(id: &str) -> String {
    conversation_path("tasks", id)
}

pub(super) fn bot_path(id: &str) -> String {
    conversation_path("bots", id)
}

fn conversation_path(root: &str, id: &str) -> String {
    use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
    const SEGMENT: &AsciiSet = &NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'~');
    format!("/{root}/{}", utf8_percent_encode(id, SEGMENT))
}

#[derive(Clone)]
struct TaskState {
    fs: Arc<RootedFs>,
    default_cwd_path: String,
    task_runtime: TaskRuntime,
    task_sessions: sessions::TaskSessions,
    detail: DetailContext,
    task_events: TaskEvents,
    task_sync: TaskSync<TaskDetailPublication>,
    task_list_events: TaskListEvents,
    task_store: TaskStore,
    lifecycle: TaskLifecycle,
    section_directories: sections::SectionDirectories,
    push: PushService,
    shutdown: broadcast::Sender<()>,
}

struct AgentRuntimeDependencies {
    claude: ClaudeClient,
    grok: GrokClient,
    antigravity: AntigravityClient,
    goose: GooseClient,
    copilot: CopilotClient,
    muse: MuseClient,
    codex_mcp: Option<CodexMcpBindings>,
}

impl TaskState {
    #[cfg(test)]
    fn new(
        fs: Arc<RootedFs>,
        default_cwd_path: String,
        shutdown: broadcast::Sender<()>,
        task_store: TaskStore,
        worktree_root: PathBuf,
        claude: ClaudeClient,
        grok: GrokClient,
    ) -> anyhow::Result<Self> {
        let (push, _receiver) = PushService::test_channel(task_store.clone());
        Self::new_with_push(
            fs,
            default_cwd_path,
            shutdown,
            task_store,
            worktree_root.with_file_name("workspaces"),
            worktree_root,
            push,
            AgentRuntimeDependencies {
                claude,
                grok,
                antigravity: AntigravityClient::uninstalled(),
                copilot: CopilotClient::uninstalled(),
                goose: GooseClient::uninstalled(),
                muse: MuseClient::uninstalled(),
                codex_mcp: None,
            },
            None,
            None,
            TaskTerminals::for_tests(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn new_with_push(
        fs: Arc<RootedFs>,
        default_cwd_path: String,
        shutdown: broadcast::Sender<()>,
        task_store: TaskStore,
        workspace_root: PathBuf,
        worktree_root: PathBuf,
        push: PushService,
        agents: AgentRuntimeDependencies,
        browser: Option<BrowserUse>,
        permission_reviewer: Option<PermissionReviewer>,
        terminals: TaskTerminals,
    ) -> anyhow::Result<Self> {
        let task_events = TaskEvents::default();
        let task_sessions = sessions::TaskSessions::new(task_events.clone());
        let task_list_events = TaskListEvents::new();
        let managed_worktrees =
            ManagedWorktrees::new(fs.clone(), task_store.clone(), worktree_root)?;
        let section_directories = sections::SectionDirectories::new(
            fs.clone(),
            task_store.clone(),
            managed_worktrees.clone(),
            terminals.clone(),
        );
        let preview_root = workspace_root.with_file_name("previews");
        let call_root = workspace_root.with_file_name("call-transcripts");
        let lifecycle = TaskLifecycle::new(
            fs.clone(),
            task_sessions.clone(),
            task_list_events.clone(),
            task_store.clone(),
            managed_worktrees.clone(),
            workspace_root,
            terminals.clone(),
        );

        let mut task_runtime = TaskRuntime::new(
            agents,
            task_sessions.clone(),
            task_events.clone(),
            task_store.clone(),
            preview_root,
            shutdown.clone(),
        );
        task_runtime.calls = runtime::calls::Calls::new(call_root);
        let task_runtime = task_runtime
            .with_filesystem(fs.clone())
            .with_push_service(push.clone())
            .with_lifecycle(lifecycle.clone());
        let task_runtime = task_runtime.with_browser(browser);
        let task_runtime = match permission_reviewer {
            Some(reviewer) => task_runtime.with_permission_reviewer(reviewer),
            None => task_runtime,
        };

        let task_runtime_signals = task_runtime.subscribe();
        let task_sync = TaskSync::new();
        let refresh = lifecycle.clone();
        let detail = DetailContext::new(
            fs.clone(),
            task_store.clone(),
            managed_worktrees,
            task_runtime.clone(),
            task_runtime_signals,
            task_sessions.clone(),
            task_events.clone(),
            task_sync.clone(),
            shutdown.clone(),
            move |id| refresh.refresh_conversation_list(id),
        );

        Ok(Self {
            fs,
            default_cwd_path,
            task_runtime,
            task_sessions,
            detail,
            task_events,
            task_sync,
            task_list_events,
            task_store,
            lifecycle,
            section_directories,
            push,
            shutdown,
        })
    }
}

pub(in crate::app) struct TasksApp {
    router: Router,
    runtime: TaskRuntime,
    detail: DetailContext,
    push: PushRuntime,
}

impl TasksApp {
    pub(super) fn notify_registrations(&self, mut registrations: mpsc::Receiver<()>) {
        let push = self.push.service();
        tokio::spawn(async move {
            while registrations.recv().await.is_some() {
                push.notify_registration();
            }
        });
    }

    pub(in crate::app) fn router(&self) -> Router {
        self.router.clone()
    }

    #[allow(clippy::too_many_arguments)]
    fn new(
        fs: Arc<RootedFs>,
        default_cwd_path: String,
        shutdown: broadcast::Sender<()>,
        task_store: TaskStore,
        workspace_root: PathBuf,
        worktree_root: PathBuf,
        browser: BrowserUse,
        claude: ClaudeClient,
        grok: GrokClient,
        antigravity: AntigravityClient,
        goose: GooseClient,
        copilot: CopilotClient,
        muse: MuseClient,
        mcp: HttpMcpHosts,
        watch_hub: WatchHub,
        locale: DisplayLocaleReceiver,
        permission_reviewer: PermissionReviewer,
        terminals: TaskTerminals,
    ) -> anyhow::Result<Self> {
        let push = PushRuntime::new(task_store.clone(), locale.clone())?;
        let notes_router = notes::router(task_store.clone());

        let HttpMcpHosts {
            codex: codex_mcp,
            claude: claude_mcp,
            grok: grok_mcp,
            antigravity: antigravity_mcp,
            goose: goose_mcp,
            copilot: copilot_mcp,
            muse: muse_mcp,
        } = mcp;
        let claude = claude.with_mcp(claude_mcp.bindings(), claude_mcp.endpoint());

        // Restore the discovery role before any surviving native session reconnects.
        task_store.read(|tables| {
            use crate::task_store::TaskProvider;
            for (_, task) in bots::registered(tables)? {
                let id = &task.task_id;
                match task.run_by.provider() {
                    TaskProvider::Codex => codex_mcp.bindings().bots.register(id),
                    TaskProvider::Claude => claude.bots.register(id),
                    TaskProvider::Grok => grok_mcp.bindings().bots.register(id),
                    TaskProvider::Antigravity => antigravity_mcp.bindings().bots.register(id),
                    TaskProvider::Goose => goose_mcp.bindings().bots.register(id),
                    TaskProvider::Copilot => copilot_mcp.bindings().bots.register(id),
                    TaskProvider::Muse => muse_mcp.bindings().bots.register(id),
                }
            }
            Ok(())
        })?;

        grok.attach_mcp(grok_mcp.bindings(), grok_mcp.endpoint());
        antigravity.attach_mcp(
            antigravity_mcp.bindings(),
            antigravity_mcp.endpoint(),
            antigravity_mcp.tools(),
        );
        goose.attach_mcp(
            goose_mcp.bindings(),
            goose_mcp.endpoint(),
            goose_mcp.tools(),
        );
        copilot.attach_mcp(copilot_mcp.bindings(), copilot_mcp.endpoint());
        muse.attach_mcp(muse_mcp.bindings(), muse_mcp.endpoint(), muse_mcp.tools());

        let mut bindings = codex_mcp.bindings();
        let previews = workspace_root.with_file_name("previews");
        if previews.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            bindings.preview_root = previews.to_str().map(Arc::from);
        }
        let state = TaskState::new_with_push(
            fs,
            default_cwd_path,
            shutdown.clone(),
            task_store,
            workspace_root,
            worktree_root,
            push.service(),
            AgentRuntimeDependencies {
                claude,
                grok,
                antigravity,
                goose,
                copilot,
                muse,
                codex_mcp: Some(bindings),
            },
            Some(browser.clone()),
            Some(permission_reviewer),
            terminals.clone(),
        )?;

        let runtime = state.task_runtime.clone();
        let detail = state.detail.clone();
        let live_source = TaskLiveSource::new(&state);
        let terminal_router = terminals.router(
            state.fs.clone(),
            state.task_store.clone(),
            state.task_sessions.clone(),
            state.lifecycle.managed_root().to_path_buf(),
        );

        claude_mcp.attach_runtime(runtime.clone());
        codex_mcp.attach_runtime(runtime.clone());
        grok_mcp.attach_runtime(runtime.clone());
        antigravity_mcp.attach_runtime(runtime.clone());
        goose_mcp.attach_runtime(runtime.clone());
        copilot_mcp.attach_runtime(runtime.clone());
        muse_mcp.attach_runtime(runtime.clone());

        Ok(Self {
            router: routes::router(state)
                .merge(terminal_router)
                .merge(live_updates::router(
                    live_source,
                    watch_hub,
                    locale,
                    shutdown,
                ))
                .merge(notes_router)
                .merge(browser.router()),
            runtime,
            detail,
            push,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(in crate::app::tasks) async fn persistent(
        fs: Arc<RootedFs>,
        default_cwd_path: String,
        shutdown: broadcast::Sender<()>,
        database_path: PathBuf,
        worktree_root: PathBuf,
        mcp: HttpMcpHosts,
        watch_hub: WatchHub,
        locale: DisplayLocaleReceiver,
        permission_reviewer: PermissionReviewer,
        terminals: TaskTerminals,
    ) -> anyhow::Result<Self> {
        // The runner's socket lives beside the database, so an installed
        // application and a development server each drive their own.
        let data_dir = database_path
            .parent()
            .map(Path::to_path_buf)
            .ok_or_else(|| anyhow::anyhow!("the Task database has no directory"))?;
        let store = TaskStore::redb(database_path)?;
        if let Err(error) = previews::ensure_root(&data_dir.join("previews")) {
            tracing::warn!(%error, "Could not prepare the preview directory");
        }
        bots::recover_workspace_removals(&store, &data_dir.join("workspaces"))?;
        if let Err(error) =
            runtime::calls::Calls::recover_removals(&store, &data_dir.join("call-transcripts"))
        {
            tracing::warn!(%error, "Could not finish recovering call transcripts");
        }
        bots::move_legacy_directories(&store, &data_dir)?;
        let claude = ClaudeClient::in_data_dir(&data_dir);
        let previous = claude.upgrade_runner().await;
        let app = Self::new(
            fs,
            default_cwd_path,
            shutdown,
            store,
            data_dir.join("workspaces"),
            worktree_root,
            BrowserUse::new(&data_dir)?,
            claude,
            GrokClient::in_data_dir(&data_dir),
            AntigravityClient::in_data_dir(&data_dir),
            GooseClient::in_data_dir(&data_dir),
            CopilotClient::in_data_dir(&data_dir),
            MuseClient::in_data_dir(&data_dir),
            mcp,
            watch_hub,
            locale,
            permission_reviewer,
            terminals,
        )?;

        app.runtime.reopen_empty_claude_sessions(previous).await;
        app.runtime.startup();
        app.detail.start_runtime_signal_driver();
        Ok(app)
    }

    #[allow(clippy::too_many_arguments)]
    pub(in crate::app) fn memory(
        fs: Arc<RootedFs>,
        default_cwd_path: String,
        shutdown: broadcast::Sender<()>,
        worktree_root: PathBuf,
        mcp: HttpMcpHosts,
        watch_hub: WatchHub,
        locale: DisplayLocaleReceiver,
        permission_reviewer: PermissionReviewer,
        terminals: TaskTerminals,
    ) -> anyhow::Result<Self> {
        let data_dir = worktree_root.clone();
        Self::new(
            fs,
            default_cwd_path,
            shutdown,
            TaskStore::memory()?,
            data_dir.join("workspaces"),
            worktree_root,
            BrowserUse::new(&data_dir)?,
            ClaudeClient::in_data_dir(&data_dir),
            GrokClient::in_data_dir(&data_dir),
            AntigravityClient::in_data_dir(&data_dir),
            GooseClient::in_data_dir(&data_dir),
            CopilotClient::in_data_dir(&data_dir),
            MuseClient::in_data_dir(&data_dir),
            mcp,
            watch_hub,
            locale,
            permission_reviewer,
            terminals,
        )
    }

    pub(in crate::app::tasks) async fn shutdown(self) {
        tokio::join!(self.runtime.shutdown(), self.push.shutdown());
    }
}

pub(in crate::app::tasks) use detail::TaskDetailResponse;
pub(in crate::app::tasks) use events::{TaskEventRecord, now_ms};
pub(in crate::app) use live::TaskLiveSource;
pub(in crate::app::tasks) use projection::task_activity_ms;
pub(in crate::app) use reference::{TaskReference, task_reference};
pub(in crate::app::tasks) use runtime::{ApprovalResolveError, TaskAgent};

#[cfg(test)]
pub(in crate::app::tasks) mod test_support {
    use crate::agent;
    use crate::agent::{antigravity::AntigravityClient, copilot::CopilotClient, muse::MuseClient};
    use std::{
        env,
        path::Path,
        sync::{Arc, Mutex as StdMutex},
        time::Duration,
    };

    use serde_json::{Value as JsonValue, json};
    use tokio::sync::broadcast;
    use uuid::Uuid;

    use super::{
        AgentRuntimeDependencies, HttpMcpHost, PermissionReviewer, PushService, TaskState,
        TaskTerminals, projection::*, routes::test_claim_task,
    };
    use crate::{
        agent::{
            Conversation, SessionEvent,
            claude::ClaudeClient,
            codex::{self, CodexThread, CodexThreadClient, session_events},
            goose::GooseClient,
            grok::{
                GrokClient, MockLeader,
                test_support::{LeaderMemory, scripted_leader},
            },
            http_mcp::McpSessionSigner,
        },
        fs::RootedFs,
        task_store::{
            CheckoutAnchor, ManagedWorktree, ManagedWorktreeState, PushSubscriptionInput, TaskStore,
        },
    };

    const MOCK_METHOD_WAIT_TIMEOUT: Duration = Duration::from_secs(2);
    const MOCK_METHOD_POLL_INTERVAL: Duration = Duration::from_millis(5);

    pub(in crate::app::tasks) async fn task_state_with_codex_client(
        fs: RootedFs,
        client: CodexThreadClient,
    ) -> TaskState {
        let (state, _runner) = task_state_with_agents(fs, client).await;
        state
    }

    /// The same state, keeping a hand on the Claude stand-in so a test can
    /// speak as that agent too.
    pub(in crate::app::tasks) async fn task_state_with_agents(
        fs: RootedFs,
        client: CodexThreadClient,
    ) -> (TaskState, agent::claude::MockRunnerHandle) {
        task_state_with_reviewer(fs, client, None).await
    }

    /// The same state with a permission reviewer attached, for the paths where
    /// something answers before a person is asked.
    pub(in crate::app::tasks) async fn task_state_with_reviewer(
        fs: RootedFs,
        client: CodexThreadClient,
        permission_reviewer: Option<PermissionReviewer>,
    ) -> (TaskState, agent::claude::MockRunnerHandle) {
        task_state_with(
            fs,
            client,
            permission_reviewer,
            TaskTerminals::for_tests(),
            antigravity_in_a_new_data_dir(),
        )
        .await
    }

    /// The same state with the given Antigravity, for the paths that depend on
    /// whether its executable is installed.
    pub(in crate::app::tasks) async fn task_state_with_antigravity(
        fs: RootedFs,
        client: CodexThreadClient,
        antigravity: AntigravityClient,
    ) -> TaskState {
        let (state, _runner) =
            task_state_with(fs, client, None, TaskTerminals::for_tests(), antigravity).await;
        state
    }

    /// The same state, keeping the Task terminals so a test can open one and
    /// see what closes it.
    pub(in crate::app::tasks) async fn task_state_with_terminals(
        fs: RootedFs,
        client: CodexThreadClient,
    ) -> (TaskState, TaskTerminals) {
        let terminals = TaskTerminals::for_tests();
        let (state, _runner) = task_state_with(
            fs,
            client,
            None,
            terminals.clone(),
            antigravity_in_a_new_data_dir(),
        )
        .await;
        (state, terminals)
    }

    async fn task_state_with(
        fs: RootedFs,
        client: CodexThreadClient,
        permission_reviewer: Option<PermissionReviewer>,
        terminals: TaskTerminals,
        antigravity: AntigravityClient,
    ) -> (TaskState, agent::claude::MockRunnerHandle) {
        let (shutdown, _) = broadcast::channel(16);
        let worktree_root = fs.root().join(".caffold-test/worktrees");
        // Conversations are kept under the test's own root rather than the
        // developer's home, so a test can write one down and see it removed.
        let (claude, runner) =
            ClaudeClient::mock_writing_to(fs.root().join(".caffold-test/projects"));
        let (push, _receiver) = PushService::test_channel(TaskStore::memory().unwrap());

        let state = TaskState::new_with_push(
            Arc::new(fs),
            String::new(),
            shutdown,
            TaskStore::memory().expect("in-memory task store"),
            worktree_root.with_file_name("workspaces"),
            worktree_root,
            push,
            AgentRuntimeDependencies {
                claude,
                grok: GrokClient::unreachable(),
                copilot: CopilotClient::uninstalled(),
                goose: GooseClient::uninstalled(),
                muse: MuseClient::uninstalled(),
                antigravity,
                codex_mcp: None,
            },
            None,
            permission_reviewer,
            terminals,
        )
        .expect("task state");

        state.task_runtime.install_test_client(1, client).await;
        state.detail.start_runtime_signal_driver();
        (state, runner)
    }

    fn antigravity_in_a_new_data_dir() -> AntigravityClient {
        AntigravityClient::in_data_dir(&env::temp_dir().join(Uuid::new_v4().to_string()))
    }

    /// The same state, with a Grok whose leader a scripted stand-in plays,
    /// and the MCP host its sessions are pointed at.
    pub(in crate::app::tasks) async fn task_state_with_grok(
        fs: RootedFs,
        client: CodexThreadClient,
    ) -> (
        TaskState,
        MockLeader,
        Arc<StdMutex<LeaderMemory>>,
        HttpMcpHost,
    ) {
        let (shutdown, _) = broadcast::channel(16);
        let worktree_root = fs.root().join(".caffold-test/worktrees");
        let (claude, _runner) =
            ClaudeClient::mock_writing_to(fs.root().join(".caffold-test/projects"));

        let (grok, bridges) = GrokClient::mock(&fs.root().join(".caffold-test"));
        let (leader, memory) = scripted_leader(bridges);
        let host = HttpMcpHost::grok("http://127.0.0.1:1", McpSessionSigner::memory());
        grok.attach_mcp(host.bindings(), host.endpoint());

        let task_store = TaskStore::memory().expect("in-memory task store");
        let (push, _receiver) = PushService::test_channel(task_store.clone());
        let state = TaskState::new_with_push(
            Arc::new(fs),
            String::new(),
            shutdown,
            task_store,
            worktree_root.with_file_name("workspaces"),
            worktree_root,
            push,
            AgentRuntimeDependencies {
                claude,
                grok,
                antigravity: AntigravityClient::uninstalled(),
                copilot: CopilotClient::uninstalled(),
                goose: GooseClient::uninstalled(),
                muse: MuseClient::uninstalled(),
                codex_mcp: None,
            },
            None,
            None,
            TaskTerminals::for_tests(),
        )
        .expect("task state");

        state.task_runtime.install_test_client(1, client).await;
        state.detail.start_runtime_signal_driver();
        state.task_runtime.watch_grok();
        host.attach_runtime(state.task_runtime.clone());
        (state, leader, memory, host)
    }

    pub(in crate::app::tasks) async fn wait_for_mock_method(
        client: &CodexThreadClient,
        method: &str,
    ) {
        wait_for_mock_method_count(client, method, 1).await;
    }

    pub(in crate::app::tasks) async fn wait_for_mock_method_count(
        client: &CodexThreadClient,
        method: &str,
        expected: usize,
    ) {
        let deadline = tokio::time::Instant::now() + MOCK_METHOD_WAIT_TIMEOUT;
        loop {
            if client
                .mock_requests()
                .await
                .iter()
                .filter(|(requested, _)| requested == method)
                .count()
                >= expected
            {
                return;
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            tokio::time::sleep(remaining.min(MOCK_METHOD_POLL_INTERVAL)).await;
        }
        panic!("mock Codex client did not receive {expected} {method} request(s)");
    }

    pub(in crate::app::tasks) fn task_thread_list(thread_id: &str, cwd: &Path) -> JsonValue {
        json!({
            "data": [{
                "id": thread_id,
                "preview": "Cached task detail regression",
                "status": { "type": "idle" },
                "cwd": cwd.display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 2.0,
                "turns": []
            }],
            "nextCursor": null,
            "backwardsCursor": null
        })
    }

    pub(in crate::app::tasks) async fn manage_test_thread(
        state: &TaskState,
        thread_id: &str,
        cwd: &Path,
    ) {
        let thread: CodexThread =
            serde_json::from_value(task_thread_list(thread_id, cwd)["data"][0].clone())
                .expect("the fixture decodes as a Codex thread");
        let conversation = Conversation::from(&thread);
        let resolved = resolve_conversation_cwd(&state.fs, &conversation);
        let task = task_record_from_conversation(&conversation, &[], resolved.as_ref());
        test_claim_task(state, &task)
            .await
            .expect("test thread is managed");
    }

    pub(in crate::app::tasks) async fn cache_and_manage_test_thread(
        state: &TaskState,
        thread_id: &str,
        cwd: &Path,
    ) {
        let thread: CodexThread =
            serde_json::from_value(task_thread_list(thread_id, cwd)["data"][0].clone())
                .expect("canonical test thread");
        state
            .task_sessions
            .observe_thread_metadata(Conversation::from(&thread))
            .await;
        manage_test_thread(state, thread_id, cwd).await;
    }

    /// A managed worktree record for a Task, at a path nothing was made at.
    pub(in crate::app::tasks) fn record_managed_worktree(
        store: &TaskStore,
        thread_id: &str,
        state: ManagedWorktreeState,
    ) {
        // Every state but ready keeps the checkout the worktree came from.
        let checkout_anchor = (state != ManagedWorktreeState::Ready).then(|| CheckoutAnchor {
            branch_name: format!("caffold/{thread_id}"),
            head_sha: "0123456789abcdef".to_string(),
        });
        store
            .create_worktree(ManagedWorktree {
                worktree_id: format!("worktree-{thread_id}"),
                task_id: Some(thread_id.to_string()),
                repository_git_dir: "/nowhere/repository/.git".to_string(),
                worktree_path: format!("/nowhere/worktrees/{thread_id}"),
                state,
                checkout_anchor,
                created_at_ms: 1,
                updated_at_ms: 1,
            })
            .unwrap();
    }

    /// One installation subscribed to this Caffold, so that a terminal turn
    /// has somewhere to be delivered.
    pub(super) fn subscribed_installation() -> PushSubscriptionInput {
        PushSubscriptionInput {
            client_id: "00000000-0000-4000-8000-000000000001".to_owned(),
            installation_label: "Chrome on macOS · 00000000".to_owned(),
            endpoint: "https://push.example.test/subscription".to_owned(),
            p256dh: "test-public-key".to_owned(),
            auth: "test-auth".to_owned(),
            expiration_time_ms: None,
        }
    }

    /// Decode a Codex notification into its final session report.
    pub(super) async fn codex_report(method: &str, params: JsonValue) -> SessionEvent {
        let notification = codex::decode_notification(method, params).expect("Codex sends this");
        session_events(&notification, &CodexThreadClient::mock(Vec::new()))
            .await
            .pop()
            .expect("the notification says something Caffold acts on")
    }

    pub(super) fn active_codex_resume(thread_id: &str) -> JsonValue {
        json!({
            "cwd": "/Users/example/project",
            "thread": {
                "id": thread_id,
                "preview": "Recovered task",
                "status": { "type": "active", "activeFlags": [] },
                "cwd": "/Users/example/project",
                "createdAt": 1.0,
                "updatedAt": 2.0,
                "turns": [{
                    "id": "turn-active",
                    "items": [],
                    "status": "inProgress",
                    "startedAt": 2.0
                }]
            },
            "initialTurnsPage": {
                "data": [],
                "nextCursor": null,
                "backwardsCursor": null
            }
        })
    }

    pub(in crate::app::tasks) fn resumed_task(thread_id: &str, cwd: &Path) -> JsonValue {
        json!({
            "thread": {
                "id": thread_id,
                "preview": "Cached task detail regression",
                "status": { "type": "idle" },
                "cwd": cwd.display().to_string(),
                "createdAt": 1.0,
                "updatedAt": 2.0,
                "turns": []
            },
            "cwd": cwd.display().to_string(),
            "initialTurnsPage": {
                "data": [],
                "nextCursor": null,
                "backwardsCursor": null
            }
        })
    }
}
