//! Command line for the Caffold runner.
//!
//! The shell interface uses one subscription per attach command. It prints
//! journal entries before acknowledging them and reads input only once live.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use clap::{Args, Parser, Subcommand};
use serde_json::value::RawValue;
use tokio::io::AsyncWriteExt;
use tokio::sync::mpsc;

use caffold_runner::client::Client;
use caffold_runner::{SOCKET_NAME, daemon, protocol};
use protocol::{Checkpoint, EventKind, ReplyBody, Request, SessionState, SpawnRequest, WireEvent};

#[derive(Debug, Parser)]
#[command(
    name = "caffold-runner",
    about = "Supervises agent sessions for Caffold and recovers unacknowledged output"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Runner process lifecycle.
    #[command(subcommand)]
    Daemon(DaemonCommand),
    /// Session lifecycle.
    #[command(subcommand)]
    Session(SessionCommand),
    /// Exchange frames with a session: stdin is forwarded to it, and everything
    /// it produces is written to stdout.
    Attach(AttachArgs),
}

#[derive(Debug, Subcommand)]
enum DaemonCommand {
    /// Start a runner if one is not already listening.
    Start(DataDirArgs),
    /// Run in the foreground. This is what `start` launches, and what a test
    /// runs directly so it can supervise the process itself.
    Run(RunArgs),
    Stop(DataDirArgs),
    Restart(DataDirArgs),
    Status(DataDirArgs),
}

#[derive(Debug, Args)]
struct RunArgs {
    #[command(flatten)]
    data: DataDirArgs,
    /// End the runner after this many seconds with no subscribed client.
    ///
    /// The runner outlives the backend on purpose, so a backend that dies
    /// without ceremony cannot say so; going unsubscribed this long is the
    /// signal. Zero disables the timeout.
    #[arg(long, default_value_t = 600)]
    idle_timeout: u64,
}

#[derive(Debug, Subcommand)]
enum SessionCommand {
    /// Ensure a session exists, starting it from the given command if it does
    /// not. Repeating the call on a live session is not an error.
    Create(CreateArgs),
    List(DataDirArgs),
    Close(SessionArgs),
}

#[derive(Debug, Args)]
struct DataDirArgs {
    /// Caffold data directory. Defaults to the same location the server uses.
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,
    /// Use a dedicated runner socket and its directory for child records.
    #[arg(long, global = true, conflicts_with = "data_dir")]
    socket: Option<PathBuf>,
}

#[derive(Debug, Args)]
struct SessionArgs {
    #[arg(long)]
    session: String,
    #[command(flatten)]
    data: DataDirArgs,
}

#[derive(Debug, Args)]
struct CreateArgs {
    #[arg(long)]
    session: String,
    /// Working directory for the child.
    #[arg(long)]
    cwd: PathBuf,
    /// Extra environment entries, as KEY=VALUE.
    #[arg(long = "env")]
    env: Vec<String>,
    #[command(flatten)]
    data: DataDirArgs,
    /// The command to run, after `--`. The runner passes it through without
    /// interpreting any of it.
    #[arg(last = true, required = true)]
    argv: Vec<String>,
}

#[derive(Debug, Args)]
struct AttachArgs {
    #[arg(long)]
    session: String,
    /// Working directory for a session this command has to create. Defaults to
    /// the current directory.
    #[arg(long)]
    cwd: Option<PathBuf>,
    #[command(flatten)]
    data: DataDirArgs,
    /// A command to start the session with, after `--`. Given one, the session
    /// is created and attached in a single request. Without one, the
    /// session must already exist.
    #[arg(last = true)]
    argv: Vec<String>,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    match cli.command {
        Command::Daemon(DaemonCommand::Run(args)) => {
            let timeout = (args.idle_timeout > 0).then(|| Duration::from_secs(args.idle_timeout));
            run_foreground(socket_path(&args.data)?, timeout).await
        }
        Command::Daemon(DaemonCommand::Start(args)) => start(socket_path(&args)?).await,
        Command::Daemon(DaemonCommand::Stop(args)) => stop(socket_path(&args)?).await,
        Command::Daemon(DaemonCommand::Restart(args)) => {
            let socket = socket_path(&args)?;
            stop(socket.clone()).await.ok();
            start(socket).await
        }
        Command::Daemon(DaemonCommand::Status(args)) => status(socket_path(&args)?).await,
        Command::Session(SessionCommand::Create(args)) => create(args).await,
        Command::Session(SessionCommand::List(args)) => list(socket_path(&args)?).await,
        Command::Session(SessionCommand::Close(args)) => close(args).await,
        Command::Attach(args) => attach(args).await,
    }
}

fn socket_path(args: &DataDirArgs) -> anyhow::Result<PathBuf> {
    if let Some(socket) = &args.socket {
        return Ok(socket.clone());
    }
    let data_dir = match &args.data_dir {
        Some(explicit) => explicit.clone(),
        None => default_data_dir()?,
    };
    Ok(data_dir.join(SOCKET_NAME))
}

fn default_data_dir() -> anyhow::Result<PathBuf> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| anyhow::anyhow!("HOME is not set"))?;
    Ok(home.join(".caffold"))
}

async fn run_foreground(socket: PathBuf, idle_timeout: Option<Duration>) -> anyhow::Result<()> {
    let listener = daemon::bind(&socket).await?;
    let runner = daemon::Runner::new(socket, idle_timeout);
    runner.serve(listener).await
}

/// Idempotent, like the session lifecycle one level down: asking for a runner
/// that already exists reports the existing one rather than failing.
async fn start(socket: PathBuf) -> anyhow::Result<()> {
    if daemon::is_running(&socket).await {
        println!("alreadyRunning {}", socket.display());
        return Ok(());
    }
    if let Some(parent) = socket.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }

    let executable = std::env::current_exe()?;
    let mut command = std::process::Command::new(executable);
    command
        .arg("daemon")
        .arg("run")
        .arg("--socket")
        .arg(&socket)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Its own process group, so a terminal that hangs up on the client that
    // started it does not take the runner with it. Credentials survive this:
    // the audit session the child inherits is what macOS keys keychain access
    // on, and that outlives the parent.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    command.spawn()?;

    for _ in 0..100 {
        if daemon::is_running(&socket).await {
            println!("started {}", socket.display());
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    anyhow::bail!("the runner did not start listening on {}", socket.display())
}

async fn stop(socket: PathBuf) -> anyhow::Result<()> {
    let mut client = Client::connect(&socket).await?;
    commit(&mut client, Request::DaemonStop).await?;
    println!("stopped");
    Ok(())
}

async fn status(socket: PathBuf) -> anyhow::Result<()> {
    let mut client = Client::connect(&socket).await?;
    let reply = client.request(Request::DaemonStatus).await?;
    print_json(&reply)
}

async fn create(args: CreateArgs) -> anyhow::Result<()> {
    let socket = socket_path(&args.data)?;
    let mut env = BTreeMap::new();
    for entry in &args.env {
        let (key, value) = entry
            .split_once('=')
            .ok_or_else(|| anyhow::anyhow!("--env expects KEY=VALUE, got {entry}"))?;
        env.insert(key.to_string(), value.to_string());
    }

    let mut client = session_client(&socket).await?;
    let spawn = SpawnRequest {
        argv: args.argv,
        cwd: args.cwd.display().to_string(),
        env,
    };
    let reply = client.request(creation(args.session, spawn, false)).await?;
    print_json(&reply)
}

async fn list(socket: PathBuf) -> anyhow::Result<()> {
    let mut client = Client::connect(&socket).await?;
    let reply = client.request(Request::SessionList).await?;
    print_json(&reply)
}

async fn close(args: SessionArgs) -> anyhow::Result<()> {
    let socket = socket_path(&args.data)?;
    let mut client = Client::connect(&socket).await?;
    commit(
        &mut client,
        Request::SessionClose {
            incarnation: None,
            session: args.session,
        },
    )
    .await?;
    println!("closed");
    Ok(())
}

// Only this CLI owns the meaning of this checkpoint. A shared socket may
// also contain sessions whose output belongs to an application driver.
const CLI_STATE: &str = "caffold-runner-cli/1";
const CLI_EXITED: &str = "caffold-runner-cli/1/exited";

enum Attachment {
    Replaying(u64),
    Interactive(mpsc::Receiver<Box<RawValue>>),
    Draining,
}

async fn attach(args: AttachArgs) -> anyhow::Result<()> {
    let socket = socket_path(&args.data)?;
    let mut client = session_client(&socket).await?;
    let session = args.session;
    let request = if args.argv.is_empty() {
        let ReplyBody::Sessions { sessions } = client.request(Request::SessionList).await? else {
            anyhow::bail!("unexpected session list");
        };
        let Some(incarnation) = sessions
            .into_iter()
            .find(|s| s.session == session)
            .and_then(|s| s.incarnation)
        else {
            anyhow::bail!("unknown_session: no session with that identifier");
        };
        Request::SessionAttachRecovery {
            session: session.clone(),
            incarnation,
        }
    } else {
        let cwd = match args.cwd {
            Some(cwd) => cwd,
            None => std::env::current_dir()?,
        };
        creation(
            session.clone(),
            SpawnRequest {
                argv: args.argv,
                cwd: cwd.display().to_string(),
                env: BTreeMap::new(),
            },
            true,
        )
    };
    let ReplyBody::Recovery { recovery } = client.request(request).await? else {
        anyhow::bail!("unexpected subscription response");
    };
    if recovery.session.session != session
        || recovery.incarnation.is_empty()
        || recovery.lease.is_empty()
        || recovery.session.incarnation.as_ref() != Some(&recovery.incarnation)
        || !matches!(recovery.checkpoint.as_str(), CLI_STATE | CLI_EXITED)
        || recovery.acknowledged > recovery.fence
    {
        anyhow::bail!("this session does not have a valid CLI checkpoint");
    }

    let mut checkpoint = Checkpoint {
        incarnation: recovery.incarnation,
        lease: recovery.lease,
        through: recovery.acknowledged,
        state: recovery.checkpoint,
    };
    let mut phase = Attachment::Replaying(recovery.fence);
    let mut stdout = tokio::io::stdout();
    loop {
        let line = match &mut phase {
            Attachment::Interactive(input) => tokio::select! {
                result = client.next_event() => result?,
                frame = input.recv() => {
                    if let Some(frame) = frame {
                        commit(&mut client, Request::SessionSendRecovery {
                            session: session.clone(), checkpoint: checkpoint.clone(), frame,
                        }).await?;
                    } else {
                        phase = Attachment::Draining;
                    }
                    continue;
                }
            },
            Attachment::Replaying(_) | Attachment::Draining => client.next_event().await?,
        };

        let event: WireEvent = serde_json::from_str(&line)?;
        if (event.t == EventKind::Frame && event.frame.is_none())
            || (matches!(event.t, EventKind::TransportError | EventKind::Stderr)
                && event.line.is_none())
        {
            anyhow::bail!("incomplete runner output");
        }
        if event.s != session {
            anyhow::bail!("unexpected session in output");
        }
        if event.t != EventKind::Stderr
            && event.incarnation.as_ref() != Some(&checkpoint.incarnation)
        {
            anyhow::bail!("unexpected child in output");
        }

        if event.t == EventKind::ReplayFence {
            if !matches!(phase, Attachment::Replaying(end) if event.seq == Some(end) && checkpoint.through == end)
            {
                anyhow::bail!("invalid replay fence");
            }
            commit(
                &mut client,
                Request::SessionReplayLive {
                    session: session.clone(),
                    checkpoint: checkpoint.clone(),
                },
            )
            .await?;
            phase = if checkpoint.state == CLI_STATE
                && recovery.session.state == SessionState::Running
            {
                Attachment::Interactive(read_input())
            } else {
                Attachment::Draining
            };
        } else {
            if event.t != EventKind::Stderr
                && (checkpoint.state == CLI_EXITED
                    || event.seq != checkpoint.through.checked_add(1)
                    || matches!(phase, Attachment::Replaying(end) if event.seq > Some(end)))
            {
                anyhow::bail!("non-contiguous session output");
            }
            stdout.write_all(line.as_bytes()).await?;
            stdout.write_all(b"\n").await?;
            stdout.flush().await?;
            if event.t == EventKind::Stderr {
                continue;
            }
            checkpoint.through += 1;
            if event.t == EventKind::Exit {
                checkpoint.state = CLI_EXITED.to_owned();
            }
            commit(
                &mut client,
                Request::SessionCheckpoint {
                    session: session.clone(),
                    checkpoint: checkpoint.clone(),
                },
            )
            .await?;
            if event.t == EventKind::TransportError {
                anyhow::bail!("child transport failed");
            }
        }
        if checkpoint.state == CLI_EXITED && !matches!(phase, Attachment::Replaying(_)) {
            return Ok(());
        }
    }
}

async fn session_client(socket: &Path) -> anyhow::Result<Client> {
    let mut client = Client::connect(socket).await?;
    let ReplyBody::Daemon(status) = client.request(Request::DaemonStatus).await? else {
        anyhow::bail!("unexpected daemon status");
    };
    if status.protocol_version != protocol::PROTOCOL_VERSION
        || status.recovery_version != Some(protocol::RECOVERY_VERSION)
    {
        anyhow::bail!("incompatible runner protocol; update and restart the selected daemon");
    }
    Ok(client)
}

fn creation(session: String, spawn: SpawnRequest, attach: bool) -> Request {
    Request::SessionCreateRecoverable {
        session,
        spawn,
        attach,
        limits: Default::default(),
        initial_state: CLI_STATE.to_string(),
    }
}

async fn commit(client: &mut Client, request: Request) -> anyhow::Result<()> {
    match client.request(request).await? {
        ReplyBody::Empty(_) => Ok(()),
        _ => anyhow::bail!("unexpected write response, outcome unknown"),
    }
}

// A terminal read can outlive the child. It must not block runtime shutdown.
fn read_input() -> mpsc::Receiver<Box<RawValue>> {
    let (tx, rx) = mpsc::channel(1);
    std::thread::spawn(move || {
        for line in std::io::stdin().lines().map_while(Result::ok) {
            if line.trim().is_empty() {
                continue;
            }
            let Ok(frame) = RawValue::from_string(line) else {
                eprintln!("skipping a line that is not JSON");
                continue;
            };
            if tx.blocking_send(frame).is_err() {
                break;
            }
        }
    });
    rx
}

fn print_json<T: serde::Serialize>(value: &T) -> anyhow::Result<()> {
    println!("{}", serde_json::to_string_pretty(value)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::CommandFactory;

    #[test]
    fn the_command_line_definition_is_valid() {
        Cli::command().debug_assert();
    }

    #[test]
    fn the_spawn_command_is_taken_verbatim_after_a_separator() {
        // Arguments meant for the child must not be interpreted here: a flag
        // the runner happens to share a name with still belongs to the child.
        let cli = Cli::try_parse_from([
            "caffold-runner",
            "session",
            "create",
            "--session",
            "s1",
            "--cwd",
            "/tmp",
            "--",
            "claude",
            "-p",
            "--session",
            "not-ours",
        ])
        .expect("parse");

        let Command::Session(SessionCommand::Create(args)) = cli.command else {
            panic!("wrong command");
        };
        assert_eq!(args.session, "s1");
        assert_eq!(args.argv, ["claude", "-p", "--session", "not-ours"]);
    }

    #[test]
    fn the_socket_lives_in_the_data_directory() {
        let socket = socket_path(&DataDirArgs {
            data_dir: Some(PathBuf::from("/tmp/example-data")),
            socket: None,
        })
        .expect("socket path");

        assert_eq!(
            socket,
            PathBuf::from("/tmp/example-data/claude-runner.sock")
        );
    }

    #[test]
    fn an_explicit_socket_selects_a_separate_instance() {
        let cli = Cli::try_parse_from([
            "caffold-runner",
            "daemon",
            "status",
            "--socket",
            "/tmp/agy/runner.sock",
        ])
        .expect("explicit socket");
        let Command::Daemon(DaemonCommand::Status(args)) = cli.command else {
            panic!("status command");
        };
        assert_eq!(
            socket_path(&args).expect("socket"),
            PathBuf::from("/tmp/agy/runner.sock")
        );

        assert!(
            Cli::try_parse_from([
                "caffold-runner",
                "daemon",
                "status",
                "--socket",
                "/tmp/agy/runner.sock",
                "--data-dir",
                "/tmp/claude",
            ])
            .is_err()
        );
    }
}
