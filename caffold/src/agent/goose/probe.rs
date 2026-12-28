//! Short-lived ACP connections for the inventory and isolated model options.
use super::{
    GooseClient, GooseError, Selection,
    protocol::{self, ConfigOption, SessionState},
    settings::{effort, unavailable},
};
use serde_json::{Value, json};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdout, Command},
};

pub(super) struct Probe {
    child: Child,
    lines: Lines<BufReader<ChildStdout>>,
    id: u64,
}

impl GooseClient {
    pub(super) async fn probe(&self) -> Result<Probe, GooseError> {
        Probe::open(Command::new(self.inner.cli.executable().await?)).await
    }

    // Goose returns the choices only for a session's own provider and model.
    // Keep this empty hidden session out of the user's profile. No credentials,
    // extensions, workspace, MCP binding or prompt enter this process.
    pub(super) async fn candidate_effort(
        &self,
        selection: &Selection,
        preference: Option<&str>,
    ) -> Result<Option<ConfigOption>, GooseError> {
        let root = tempfile::tempdir().map_err(io)?;
        let cwd = root.path().canonicalize().map_err(io)?;
        // The inventory connection already checked --version. Each new ACP
        // handshake also verifies the running binary's identity and version.
        let mut command = Command::new(self.inner.cli.path());
        command
            .env_clear()
            .env("HOME", &cwd)
            .env("GOOSE_PATH_ROOT", &cwd)
            .env("GOOSE_DISABLE_KEYRING", "1")
            .env("GOOSE_TELEMETRY_OFF", "1")
            .envs(selection.environment())
            .current_dir(&cwd);
        if let Some(value) = preference {
            command.env("GOOSE_THINKING_EFFORT", value);
        }
        let mut probe = Probe::open(command).await?;
        let result = probe
            .call(
                "session/new",
                json!({
                    "cwd":cwd, "mcpServers":[],
                    "_meta":{"hidden":true,"enabledExtensions":[]}
                }),
            )
            .await;
        let _ = probe.child.kill().await;
        let session: SessionState = serde_json::from_value(result?)
            .map_err(|e| GooseError::Protocol(format!("Invalid Goose model options: {e}")))?;
        if Selection::current(&session.config_options)? != *selection {
            return Err(unavailable());
        }
        Ok(effort(&session.config_options).cloned())
    }
}

impl Probe {
    async fn open(mut command: Command) -> Result<Self, GooseError> {
        let mut child = command
            .arg("acp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(io)?;
        let lines = BufReader::new(child.stdout.take().expect("piped stdout")).lines();
        let mut probe = Probe {
            child,
            lines,
            id: 0,
        };
        let response = probe.call("initialize", protocol::initialize()).await?;
        protocol::check_initialize(&response)?;
        Ok(probe)
    }

    pub(super) async fn call(&mut self, method: &str, params: Value) -> Result<Value, GooseError> {
        self.id += 1;
        let frame = json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params});
        tokio::time::timeout(Duration::from_secs(25), async {
            let stdin = self.child.stdin.as_mut().expect("piped stdin");
            stdin
                .write_all(format!("{frame}\n").as_bytes())
                .await
                .map_err(io)?;
            while let Some(line) = self.lines.next_line().await.map_err(io)? {
                let mut response: Value = serde_json::from_str(&line)
                    .map_err(|_| GooseError::Protocol("Invalid Goose response".into()))?;
                if response.get("method").is_some() || response["id"] != self.id {
                    continue;
                }
                if response.get("result").is_some() {
                    return Ok(response["result"].take());
                }
                return Err(GooseError::Protocol(format!(
                    "Goose rejected {method}. Check your CLI configuration."
                )));
            }
            Err(GooseError::Unreachable(
                "Goose exited during a request".into(),
            ))
        })
        .await
        .map_err(|_| {
            GooseError::Unreachable(format!("{method} timed out. Check Goose authentication."))
        })?
    }
}

fn io(e: std::io::Error) -> GooseError {
    GooseError::Unreachable(e.to_string())
}
