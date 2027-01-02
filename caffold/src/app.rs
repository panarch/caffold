use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    path::PathBuf,
    sync::Arc,
};

use axum::Router;
use tokio::{net::TcpListener, sync::broadcast};
use tracing::info;

mod auth;
mod browser_use;
mod content_disposition;
mod decision_model;
mod error;
mod etag;
mod fonts;
mod language_servers;
mod live_updates;
mod notes;
mod origin;
mod regular_file;
mod shell;
mod stall;
mod tailscale;
mod tasks;
mod terminal;
mod update;
mod user_agent;
mod voice;
mod workspace;

#[cfg(target_os = "linux")]
pub(crate) use tailscale::configure_installed_serve;

use crate::{
    agent::http_mcp::McpSessionSigner, fs::RootedFs, language_servers::LanguageServers,
    server_settings::ServerSettingsStore, watch::WatchHub,
};

#[allow(clippy::too_many_arguments)]
fn router_with_states(
    auth: &auth::BrowserAuth,
    entry_router: Router,
    shell_router: Router,
    workspace_router: Router,
    tasks_router: Router,
    voice_router: Router,
    fonts_router: Router,
    decision_model_router: Router,
    tailscale_router: Router,
    update_router: Router,
    http_mcp_router: Router,
    language_servers_router: Router,
) -> Router {
    auth.wrap(
        shell_router
            .merge(workspace_router)
            .merge(tasks_router)
            .merge(voice_router)
            .merge(fonts_router)
            .merge(decision_model_router)
            .merge(tailscale_router)
            .merge(update_router)
            .merge(language_servers_router),
    )
    .merge(entry_router)
    .layer(axum::middleware::from_fn(auth::response_policy))
    .merge(http_mcp_router)
}

pub fn router(fs: RootedFs) -> anyhow::Result<Router> {
    Ok(local_router(fs)?.0)
}

fn local_router(fs: RootedFs) -> anyhow::Result<(Router, auth::BrowserAuth)> {
    let data = fs.root().join(".caffold-test");
    std::fs::create_dir_all(&data)?;

    let (auth, registrations) = auth::BrowserAuth::open(&data, 5178)?;
    let (shutdown, _) = broadcast::channel(16);
    let fs = Arc::new(fs);
    let server_settings = Arc::new(ServerSettingsStore::memory());
    let locale = server_settings.subscribe_display_locale();
    let shell_router = shell::router(fs.clone(), server_settings.clone(), String::new(), None);
    let workspace_router = workspace::router(fs.clone());
    let watch_hub = WatchHub::new(fs.clone(), shutdown.clone());
    let language_servers = LanguageServers::open(
        &fs.root().join(".caffold-test"),
        fs.clone(),
        watch_hub.clone(),
    );
    let voice_router = voice::router(&fs.root().join(".caffold-test"));
    let fonts_router = fonts::router(&fs.root().join(".caffold-test"));
    let (decision_model_router, permission_reviewer) =
        decision_model::open(&fs.root().join(".caffold-test"));
    let tailscale_router = tailscale::router(5_178);
    let update_router = update::UpdateRoutes::new(
        fs.clone(),
        update::UpdateConfig {
            data_dir: fs.root().join(".caffold-test"),
            #[cfg(target_os = "macos")]
            app_bundle: None,
            #[cfg(target_os = "linux")]
            install_root: None,
            port: 5_178,
        },
    )
    .router();
    let terminals = terminal::Terminals::new();

    let origin = mcp_origin(SocketAddr::from((Ipv4Addr::LOCALHOST, 5_178)));
    let mcp_signer = McpSessionSigner::memory();
    let mcp = tasks::HttpMcpHosts::new(&origin, mcp_signer);

    let worktree_root = fs.root().join(".caffold-test/worktrees");
    let tasks = tasks::TasksApp::memory(
        fs,
        String::new(),
        shutdown,
        worktree_root,
        mcp.clone(),
        watch_hub,
        locale,
        permission_reviewer,
        terminals.for_tasks(),
    )?;

    tasks.notify_registrations(registrations);

    Ok((
        router_with_states(
            &auth,
            shell::entry_router(&auth, server_settings, false),
            shell_router,
            workspace_router,
            tasks
                .router()
                .fallback(|| async { axum::http::StatusCode::NOT_FOUND }),
            voice_router,
            fonts_router,
            decision_model_router,
            tailscale_router,
            update_router,
            mcp.router(),
            language_servers::router(language_servers),
        ),
        auth,
    ))
}

#[derive(Debug, Clone)]
pub struct ServeConfig {
    pub host: IpAddr,
    pub port: u16,
    pub root: Option<PathBuf>,
    pub data_dir: Option<PathBuf>,
    pub worktree_root: Option<PathBuf>,
    /// The Caffold Server app that runs this server.
    #[cfg(target_os = "macos")]
    pub app_bundle: Option<PathBuf>,
    /// The install directory of the systemd service that runs this server.
    #[cfg(target_os = "linux")]
    pub install_root: Option<PathBuf>,
}

pub async fn serve(config: ServeConfig) -> anyhow::Result<()> {
    let (fs, initial_path, home_path) = match config.root {
        Some(root) => (RootedFs::new(root)?, String::new(), None),
        None => {
            let fs = RootedFs::from_filesystem_root()?;
            let home = RootedFs::home_dir()?;
            let home_path = fs.logical_path_for_absolute(&home)?;
            (fs, home_path.clone(), Some(home_path))
        }
    };
    #[cfg(target_os = "macos")]
    let installed = config.app_bundle.is_some();
    #[cfg(target_os = "linux")]
    let installed = config.install_root.is_some();
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let installed = false;
    let installed = installed || config.data_dir.is_none();
    let data_dir = config.data_dir.unwrap_or(default_data_dir()?);
    std::fs::create_dir_all(&data_dir)?;
    let data_dir = data_dir.canonicalize()?;
    let worktree_root = config
        .worktree_root
        .unwrap_or_else(|| data_dir.join("worktrees"));

    let server_settings = Arc::new(ServerSettingsStore::persistent(
        data_dir.join("server.json"),
    )?);
    let (shutdown, _) = broadcast::channel(16);
    let fs = Arc::new(fs);
    let root = fs.root().to_path_buf();
    let locale = server_settings.subscribe_display_locale();
    let shell_router = shell::router(
        fs.clone(),
        server_settings.clone(),
        initial_path.clone(),
        home_path,
    );
    let workspace_router = workspace::router(fs.clone());
    let watch_hub = WatchHub::new(fs.clone(), shutdown.clone());
    let language_servers = LanguageServers::open(&data_dir, fs.clone(), watch_hub.clone());
    let voice_router = voice::router(&data_dir);
    let fonts_router = fonts::router(&data_dir);
    let (decision_model_router, permission_reviewer) = decision_model::open(&data_dir);

    let listener = TcpListener::bind((config.host, config.port)).await?;
    let addr = listener.local_addr()?;
    let origin = mcp_origin(addr);

    // Running sessions keep using this installation key across backend replacement.
    let mcp_signer = McpSessionSigner::persistent(data_dir.join("codex-mcp"));
    let mcp = tasks::HttpMcpHosts::new(&origin, mcp_signer);

    let preview_port = match addr.port() {
        5178 => 5179,
        5177 => 5180,
        port => port.checked_add(1).unwrap_or(65534),
    };
    let preview_listener = match TcpListener::bind((Ipv4Addr::LOCALHOST, preview_port)).await {
        Ok(listener) => Some(listener),
        Err(error) => {
            tracing::warn!(%error, preview_port, "Preview port unavailable");
            None
        }
    };
    let (tailscale_router, preview_links) = tailscale::with_previews(
        addr.port(),
        preview_port,
        preview_listener.is_some(),
        server_settings.subscribe_preview_proxy_port(),
    );
    let updates = update::UpdateRoutes::new(
        fs.clone(),
        update::UpdateConfig {
            data_dir: data_dir.clone(),
            #[cfg(target_os = "macos")]
            app_bundle: config.app_bundle,
            #[cfg(target_os = "linux")]
            install_root: config.install_root,
            port: addr.port(),
        },
    );
    if let Some(directory) = updates.update_directory() {
        std::fs::create_dir_all(directory)?;
    }
    updates.check_release_in_background();

    let terminals = terminal::Terminals::new();
    let tasks = tasks::PersistentTasksGateway::new(
        fs,
        initial_path.clone(),
        shutdown.clone(),
        data_dir.join("caffold.redb"),
        worktree_root.clone(),
        mcp.clone(),
        watch_hub,
        locale,
        permission_reviewer,
        terminals.for_tasks(),
    );

    let (auth, registrations) = auth::BrowserAuth::open(&data_dir, addr.port())?;
    let requests_in_flight = stall::RequestsInFlight::default();
    let app = requests_in_flight.track(router_with_states(
        &auth,
        shell::entry_router(&auth, server_settings, preview_listener.is_some()),
        shell_router,
        workspace_router,
        tasks.router(),
        voice_router,
        fonts_router,
        decision_model_router,
        tailscale_router,
        updates.router(),
        mcp.router(),
        language_servers::router(language_servers.clone()),
    ));
    let stall_monitor =
        stall::StallMonitor::start(requests_in_flight, data_dir.join("diagnostics/stalls"));

    info!("serving Caffold at http://{addr}");
    info!("browsing root {}", root.display());
    info!("initial path {initial_path}");
    println!("Caffold is serving http://{addr}");
    println!("Browsing root {}", root.display());
    println!("Data directory {}", data_dir.display());
    println!("Managed worktree directory {}", worktree_root.display());
    println!(
        "Initial path {}",
        if initial_path.is_empty() {
            "/"
        } else {
            &initial_path
        }
    );

    let result = {
        let server = async {
            axum::serve(listener, app)
                .with_graceful_shutdown(shutdown_signal(shutdown))
                .await
        };
        tokio::pin!(server);

        let startup = tasks.run_startup(
            preview_listener,
            preview_links,
            installed,
            auth.clone(),
            registrations,
        );
        tokio::pin!(startup);

        tokio::select! {
            result = &mut server => result,
            () = auth.expire_sessions() => unreachable!(),
            () = &mut startup => tokio::select! {
                result = &mut server => result,
                () = auth.expire_sessions() => unreachable!(),
            },
        }
    };

    tasks.shutdown().await;
    terminals.shutdown().await;
    language_servers.shutdown().await;
    stall_monitor.stop();
    result?;

    Ok(())
}

/// The address agents on this machine reach the Caffold server at.
fn mcp_origin(listen: SocketAddr) -> String {
    let ip = match listen.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(ip) if ip.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
        ip => ip,
    };
    format!("http://{}", SocketAddr::new(ip, listen.port()))
}

fn default_data_dir() -> anyhow::Result<PathBuf> {
    Ok(RootedFs::home_dir()?.join(".caffold"))
}

async fn shutdown_signal(shutdown: broadcast::Sender<()>) {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        use tokio::signal::unix::{SignalKind, signal};

        if let Ok(mut signal) = signal(SignalKind::terminate()) {
            signal.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {}
        _ = terminate => {}
    }
    let _ = shutdown.send(());
}

#[cfg(test)]
mod tests {
    use super::*;

    // Language servers start their supervisor task with the router, so it is
    // built inside a runtime.
    #[tokio::test]
    async fn application_router_merges_the_owned_state_routers() {
        let root = tempfile::tempdir().unwrap();
        let _router =
            router(RootedFs::new(root.path()).unwrap()).expect("owned state routers merge");
    }

    #[test]
    fn the_mcp_origin_uses_loopback_for_an_unspecified_listener() {
        assert_eq!(
            mcp_origin(SocketAddr::from((Ipv4Addr::UNSPECIFIED, 5_178))),
            "http://127.0.0.1:5178"
        );
        assert_eq!(
            mcp_origin(SocketAddr::from((Ipv6Addr::UNSPECIFIED, 5_178))),
            "http://[::1]:5178"
        );
    }
}
