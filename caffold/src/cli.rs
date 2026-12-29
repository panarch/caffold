use std::{
    io::{self, IsTerminal},
    net::IpAddr,
    path::PathBuf,
    process::ExitCode,
};

use clap::{Args, Parser, Subcommand};
use tracing_subscriber::EnvFilter;

#[cfg(target_os = "linux")]
use crate::update::caffold_link;
use crate::{
    app::{self, ServeConfig},
    fs::RootedFs,
    update::{self, UpdateRequest},
};

#[derive(Debug, Parser)]
#[command(name = "caffold")]
#[command(about = "A browser-based review and control surface for agent-assisted development")]
pub struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Serve the Caffold web console.
    Serve(ServeArgs),
    /// Register a browser with the running Caffold server.
    #[command(subcommand)]
    Auth(AuthCommand),
    /// Configure the user service's Tailscale mappings during installation.
    #[cfg(target_os = "linux")]
    #[command(hide = true)]
    ConfigureServe,
    /// Update the installed Caffold to the newest release, and put the
    /// current version back if the new one does not start.
    Update(UpdateArgs),
    /// Own one Copilot SDK connection on behalf of caffold-runner.
    #[command(hide = true)]
    CopilotAdapter {
        #[arg(long)]
        program: PathBuf,
    },
}

#[derive(Debug, Subcommand)]
enum AuthCommand {
    /// Show a one-time device registration key valid for five minutes.
    Pair {
        /// The data directory used by the running server.
        #[arg(long, value_name = "PATH")]
        data_dir: Option<PathBuf>,
    },
}

#[derive(Debug, Args)]
struct ServeArgs {
    /// Address to bind.
    #[arg(long, default_value = "127.0.0.1")]
    host: IpAddr,

    /// Port to bind.
    #[arg(long, default_value_t = 5177)]
    port: u16,

    /// Filesystem root boundary to browse. Without this, Caffold starts at $HOME and allows parent navigation.
    #[arg(long, value_name = "PATH")]
    root: Option<PathBuf>,

    /// Directory for Caffold's local metadata database.
    #[arg(long, value_name = "PATH")]
    data_dir: Option<PathBuf>,

    /// Directory exclusively owned by Caffold for managed Git worktrees.
    #[arg(long, value_name = "PATH")]
    worktree_root: Option<PathBuf>,

    /// The Caffold Server app running this server. Only such a server offers
    /// to update the app.
    #[cfg(target_os = "macos")]
    #[arg(long, value_name = "PATH")]
    app_bundle: Option<PathBuf>,

    /// The install directory of the systemd service running this server.
    /// Only such a server offers to update Caffold.
    #[cfg(target_os = "linux")]
    #[arg(long, value_name = "PATH")]
    install_root: Option<PathBuf>,
}

#[derive(Debug, Args)]
struct UpdateArgs {
    /// The installed Caffold Server app.
    #[cfg(target_os = "macos")]
    #[arg(long, value_name = "PATH")]
    app: PathBuf,

    /// The install directory the systemd service runs Caffold from.
    #[cfg(target_os = "linux")]
    #[arg(long, value_name = "PATH")]
    install_root: PathBuf,

    /// The data directory of the app's server. Attempts are recorded in its
    /// caffold-updates directory.
    #[arg(long, value_name = "PATH")]
    data_dir: PathBuf,

    /// The port of the app's server.
    #[arg(long)]
    port: u16,

    /// The menu-bar app started this update and shows its result.
    #[cfg(target_os = "macos")]
    #[arg(long)]
    from_menu_bar: bool,

    /// The recorded attempt to run; `caffold update` starts itself with it.
    #[arg(long, value_name = "ID", hide = true)]
    attempt: Option<String>,
}

/// axum reports a connection it failed to accept, such as when the server has
/// run out of file descriptors, only through its own log.
const DEFAULT_LOG_FILTER: &str = "caffold=info,axum::serve=error";

pub async fn run() -> anyhow::Result<ExitCode> {
    let cli = Cli::parse();
    if let Command::CopilotAdapter { program } = &cli.command {
        // The runner reads protocol frames from stdout. SDK diagnostics belong on stderr.
        tracing_subscriber::fmt()
            .with_writer(io::stderr)
            .with_ansi(false)
            .with_env_filter(EnvFilter::from_default_env())
            .init();
        crate::agent::copilot::run(program).await?;
        return Ok(ExitCode::SUCCESS);
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new(DEFAULT_LOG_FILTER)),
        )
        // Colors are terminal escapes: the macOS app's log file and the
        // systemd journal would keep them as text inside every line.
        .with_ansi(io::stdout().is_terminal())
        .init();

    match cli.command {
        Command::CopilotAdapter { .. } => unreachable!("adapter served above"),
        #[cfg(target_os = "linux")]
        Command::ConfigureServe => {
            app::configure_installed_serve().await?;
            Ok(ExitCode::SUCCESS)
        }
        Command::Auth(AuthCommand::Pair { data_dir }) => {
            pair(data_dir).await?;
            Ok(ExitCode::SUCCESS)
        }
        Command::Serve(args) => {
            app::serve(ServeConfig {
                host: args.host,
                port: args.port,
                root: args.root,
                data_dir: args.data_dir,
                worktree_root: args.worktree_root,
                #[cfg(target_os = "macos")]
                app_bundle: args.app_bundle,
                #[cfg(target_os = "linux")]
                install_root: args.install_root,
            })
            .await?;
            Ok(ExitCode::SUCCESS)
        }
        Command::Update(args) => Ok(update::run(update_request(&args)?, args.attempt).await),
    }
}

async fn pair(data_dir: Option<PathBuf>) -> anyhow::Result<()> {
    let directory = match data_dir {
        Some(path) => path,
        None => {
            let home = RootedFs::home_dir()?;
            let directory = home.join(".caffold");

            #[cfg(target_os = "macos")]
            let directory = {
                let installed = home.join("Library/Application Support/Caffold/data");
                if installed.join("auth/host.key").exists() {
                    installed
                } else {
                    directory
                }
            };

            directory
        }
    };

    let file = std::fs::read_to_string(directory.join("auth/host.key"))
        .map_err(|_| anyhow::anyhow!("Start Caffold first or specify its --data-dir."))?;
    let mut lines = file.lines();
    let port: u16 = lines.next().unwrap_or_default().parse()?;
    let key = lines
        .next()
        .ok_or_else(|| anyhow::anyhow!("Missing host key"))?;

    let response = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(5))
        .build()?
        .post(format!("http://127.0.0.1:{port}/api/auth/pairing-keys"))
        .header("x-caffold-host", key)
        .send()
        .await?
        .error_for_status()?;

    #[derive(serde::Deserialize)]
    struct PairingKey {
        key: String,
    }

    let result: PairingKey = serde_json::from_slice(&response.bytes().await?)?;
    println!("{}  (one use, expires in 5 minutes)", result.key);
    Ok(())
}

#[cfg(target_os = "macos")]
fn update_request(args: &UpdateArgs) -> anyhow::Result<UpdateRequest> {
    Ok(UpdateRequest {
        app: args.app.clone(),
        data_dir: args.data_dir.clone(),
        port: args.port,
        from_menu_bar: args.from_menu_bar,
    })
}

/// The `caffold` link the update moves is the one the install script put in
/// this user's home.
#[cfg(target_os = "linux")]
fn update_request(args: &UpdateArgs) -> anyhow::Result<UpdateRequest> {
    Ok(UpdateRequest {
        install_root: args.install_root.clone(),
        link: caffold_link(&RootedFs::home_dir()?),
        data_dir: args.data_dir.clone(),
        port: args.port,
    })
}

#[cfg(test)]
mod tests {
    use std::{
        io,
        sync::{Arc, Mutex},
    };

    use super::*;

    /// A writer that keeps what the subscriber prints.
    #[derive(Clone, Default)]
    struct Printed(Arc<Mutex<Vec<u8>>>);

    impl io::Write for Printed {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn the_default_filter_prints_failed_accepts_among_caffold_messages() {
        let printed = Printed::default();
        let subscriber = tracing_subscriber::fmt()
            .with_env_filter(EnvFilter::new(DEFAULT_LOG_FILTER))
            .with_writer({
                let printed = printed.clone();
                move || printed.clone()
            })
            .with_ansi(false)
            .finish();

        tracing::subscriber::with_default(subscriber, || {
            // What axum's listener logs when accept fails.
            tracing::error!(
                target: "axum::serve::listener",
                "accept error: Too many open files (os error 24)"
            );
            tracing::info!(target: "caffold::app", "serving Caffold");
            tracing::warn!(target: "axum::serve", "an axum warning");
            tracing::error!(target: "hyper::proto", "a hyper error");
        });

        let printed = String::from_utf8(printed.0.lock().unwrap().clone()).unwrap();
        assert!(
            printed.contains("accept error: Too many open files"),
            "{printed}"
        );
        assert!(printed.contains("serving Caffold"), "{printed}");
        assert!(!printed.contains("an axum warning"), "{printed}");
        assert!(!printed.contains("a hyper error"), "{printed}");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn serves_for_the_app_that_names_itself() {
        let cli = Cli::try_parse_from([
            "caffold",
            "serve",
            "--port",
            "5178",
            "--app-bundle",
            "/Applications/Caffold Server.app",
        ])
        .unwrap();

        let Command::Serve(args) = cli.command else {
            panic!("expected serve");
        };
        assert_eq!(
            args.app_bundle,
            Some(PathBuf::from("/Applications/Caffold Server.app"))
        );

        let Command::Serve(args) = Cli::try_parse_from(["caffold", "serve"]).unwrap().command
        else {
            panic!("expected serve");
        };
        assert_eq!(args.app_bundle, None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_an_update_request() {
        let cli = Cli::try_parse_from([
            "caffold",
            "update",
            "--app",
            "/Applications/Caffold Server.app",
            "--data-dir",
            "/Users/me/Library/Application Support/Caffold/data",
            "--port",
            "5178",
            "--from-menu-bar",
        ])
        .unwrap();

        let Command::Update(args) = cli.command else {
            panic!("expected update");
        };
        assert_eq!(args.app, PathBuf::from("/Applications/Caffold Server.app"));
        assert_eq!(
            args.data_dir,
            PathBuf::from("/Users/me/Library/Application Support/Caffold/data")
        );
        assert_eq!(args.port, 5178);
        assert!(args.from_menu_bar);
        assert_eq!(args.attempt, None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn needs_the_app_its_data_and_its_port_to_update() {
        for missing in [
            ["caffold", "update", "--data-dir", "/data", "--port", "5178"],
            ["caffold", "update", "--app", "/A.app", "--port", "5178"],
            [
                "caffold",
                "update",
                "--app",
                "/A.app",
                "--data-dir",
                "/data",
            ],
        ] {
            assert!(Cli::try_parse_from(missing).is_err());
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn serves_for_the_service_that_names_its_install() {
        let cli = Cli::try_parse_from([
            "caffold",
            "serve",
            "--port",
            "5178",
            "--install-root",
            "/home/me/.local/share/caffold",
        ])
        .unwrap();

        let Command::Serve(args) = cli.command else {
            panic!("expected serve");
        };
        assert_eq!(
            args.install_root,
            Some(PathBuf::from("/home/me/.local/share/caffold"))
        );

        let Command::Serve(args) = Cli::try_parse_from(["caffold", "serve"]).unwrap().command
        else {
            panic!("expected serve");
        };
        assert_eq!(args.install_root, None);

        assert!(Cli::try_parse_from(["caffold", "serve", "--app-bundle", "/A.app"]).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn reads_an_update_request() {
        let cli = Cli::try_parse_from([
            "caffold",
            "update",
            "--install-root",
            "/home/me/.local/share/caffold",
            "--data-dir",
            "/home/me/.caffold",
            "--port",
            "5178",
        ])
        .unwrap();

        let Command::Update(args) = cli.command else {
            panic!("expected update");
        };
        let request = update_request(&args).unwrap();
        assert_eq!(
            request.install_root,
            PathBuf::from("/home/me/.local/share/caffold")
        );
        assert_eq!(request.link, caffold_link(&RootedFs::home_dir().unwrap()));
        assert_eq!(request.data_dir, PathBuf::from("/home/me/.caffold"));
        assert_eq!(request.port, 5178);
        assert_eq!(args.attempt, None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn needs_the_install_its_data_and_its_port_to_update() {
        for missing in [
            ["caffold", "update", "--data-dir", "/data", "--port", "5178"],
            [
                "caffold",
                "update",
                "--install-root",
                "/c",
                "--port",
                "5178",
            ],
            [
                "caffold",
                "update",
                "--install-root",
                "/c",
                "--data-dir",
                "/data",
            ],
        ] {
            assert!(Cli::try_parse_from(missing).is_err());
        }
        assert!(
            Cli::try_parse_from([
                "caffold",
                "update",
                "--install-root",
                "/c",
                "--data-dir",
                "/data",
                "--port",
                "5178",
                "--from-menu-bar",
            ])
            .is_err()
        );
    }
}
