//! Caffold owns its MSP clients, never the shared session daemon.
//! The reader never waits for a tool, a user decision or a second RPC.

use super::{Inner, MuseClient, Result, decode, failed, settings::version, unavailable};
use crate::agent::{AgentError, driver::ModelOption};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    process::Stdio,
    sync::{
        Arc, Weak,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    sync::{Mutex, mpsc, oneshot},
    time::{sleep, timeout},
};

pub(super) struct Connection {
    pub generation: u64,
    pub home: PathBuf,
    pub server_version: String,
    pub trusted: bool,
    pub can_rename: bool,
    pub recent_meta_models: Mutex<Option<(Instant, Vec<ModelOption>)>>,
    rpc: Rpc,
}

struct Rpc {
    tx: mpsc::Sender<Call>,
    next: AtomicU64,
    disconnect: tokio::sync::watch::Sender<bool>,
}

struct Call {
    method: &'static str,
    params: Value,
    id: u64,
    answer: oneshot::Sender<Value>,
}

impl MuseClient {
    pub(super) async fn connection(&self) -> Result<Arc<Connection>> {
        let mut current = self.0.connection.lock().await;
        if self.0.closed.load(Ordering::Acquire) {
            return Err(unavailable("Muse is shutting down."));
        }

        if let Some(c) = current
            .as_ref()
            .filter(|c| !c.rpc.tx.is_closed() && !*c.rpc.disconnect.borrow())
        {
            return Ok(c.clone());
        }

        let executable = self.executable()?;
        version(executable).await?;
        start_if_missing(executable).await?;
        let generation = self.0.generation.fetch_add(1, Ordering::AcqRel) + 1;
        let connection = Connection::join(executable, generation, Arc::downgrade(&self.0)).await?;

        let connection = Arc::new(connection);
        *current = Some(connection.clone());
        Ok(connection)
    }
}

impl Connection {
    async fn join(executable: &str, generation: u64, owner: Weak<Inner>) -> Result<Self> {
        let (rpc, init) =
            Rpc::initialize(command(executable).arg("--join"), Some((owner, generation))).await?;
        let info: Hello = decode(init)?;
        if !info.experimental_api
            || !info.granted_capabilities.iter().any(|c| c == "sessionMcp")
            || info.max_limits.is_none()
            || info.session_durability != "durable"
            || !info.muse_home.is_absolute()
        {
            return Err(AgentError::Held(
                "Muse needs a durable shared daemon with session MCP support. \
                 Check muse serve --listen --allow-workspace-trust."
                    .into(),
            ));
        }
        super::settings::supported(&info.server_info.version)?;

        let home = info.muse_home.canonicalize().map_err(failed)?;
        let limits = rpc.call("host/readLimits", json!({})).await?;
        Ok(Self {
            generation,
            rpc,
            home,
            server_version: info.server_info.version,
            trusted: limits["maxLimits"]["workspaceTrusted"] == true
                && limits["maxLimits"]["sandboxEnabled"] == true,
            can_rename: info
                .granted_capabilities
                .iter()
                .any(|name| name == "sessionRename"),
            recent_meta_models: Default::default(),
        })
    }

    pub(super) fn stop(&self) {
        self.rpc.disconnect.send_replace(true);
    }

    pub async fn call(&self, method: &'static str, params: Value) -> Result<Value> {
        self.rpc.call(method, params).await
    }

    pub(super) async fn leave(&self, native: &str, command: &str) -> Result<()> {
        // A new fork can be idle while Muse finishes recording its name.
        // Only a confirmed rejection permits another attempt at the same leave.
        let params = json!({"sessionId": native, "commandId": command});
        let mut retries = 20;
        loop {
            let frame = self.rpc.request("session/leave", params.clone()).await?;

            let error = &frame["error"];
            let data = &error["data"];
            if retries == 0
                || error["code"] != -32030
                || data["reason"] != "runtime_busy"
                || data["retryable"] != true
                || data["commandId"] != command
            {
                if error.is_object() {
                    return reply("session/leave", &frame).map(|_| ());
                }

                let ack = &frame["result"];
                if ack["commandId"] != command || ack["status"] != "accepted" {
                    return Err(unavailable(
                        "Muse did not acknowledge this session release.",
                    ));
                }

                return Ok(());
            }
            retries -= 1;
            sleep(Duration::from_millis(100)).await;
        }
    }
}

// An explicit model triggers Meta discovery in Muse 1.4.28. This read-only
// client has no session capabilities or notification route into live Tasks.
pub(super) async fn meta_catalog(executable: &str, model: &str) -> Result<Value> {
    let (rpc, _) = Rpc::initialize(
        command(executable).args(["--no-session-log", "--provider", "meta", "--model", model]),
        None,
    )
    .await?;

    loop {
        let catalog = rpc.call("model/list", json!({})).await?;
        match catalog["source"].as_str() {
            Some("providerCatalog") if catalog["providerId"] == "meta" => return Ok(catalog),
            Some("bundledCatalog" | "unresolvedCatalog") => sleep(Duration::from_millis(200)).await,
            _ => {
                return Err(unavailable(
                    "Muse did not return the Meta provider catalog.",
                ));
            }
        }
    }
}

impl Rpc {
    async fn initialize(
        command: &mut Command,
        sessions: Option<(Weak<Inner>, u64)>,
    ) -> Result<(Self, Value)> {
        let child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(unavailable)?;

        let (tx, rx) = mpsc::channel(128);
        let (disconnect, _) = tokio::sync::watch::channel(false);
        let mut capabilities = json!({"experimentalApi": true});
        if sessions.is_some() {
            capabilities["requestedCapabilities"] = json!(["sessionMcp", "sessionRename"]);
        }

        tokio::spawn(serve(child, rx, disconnect.subscribe(), sessions));
        let rpc = Self {
            tx,
            disconnect,
            next: AtomicU64::new(1),
        };

        let init = rpc
            .call(
                "initialize",
                json!({
                    "clientInfo": {"name": "caffold", "version": env!("CARGO_PKG_VERSION")},
                    "capabilities": capabilities,
                }),
            )
            .await?;

        Ok((rpc, init))
    }

    async fn call(&self, method: &'static str, params: Value) -> Result<Value> {
        let frame = self.request(method, params).await?;
        reply(method, &frame)
    }

    async fn request(&self, method: &'static str, params: Value) -> Result<Value> {
        if *self.disconnect.borrow() {
            return Err(unavailable("Muse is disconnected."));
        }

        let (answer, rx) = oneshot::channel();
        let call = Call {
            method,
            params,
            id: self.next.fetch_add(1, Ordering::Relaxed),
            answer,
        };

        let response = timeout(Duration::from_secs(35), async {
            self.tx
                .send(call)
                .await
                .map_err(|_| unavailable("Muse is disconnected."))?;
            rx.await.map_err(|_| {
                unavailable("The Muse connection closed before confirming the request.")
            })
        })
        .await;

        match response {
            Ok(out) => out,
            Err(_) => {
                self.disconnect.send_replace(true);
                Err(AgentError::TimedOut(format!(
                    "Muse did not confirm {method}. Check the session before resending."
                )))
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Hello {
    server_info: Server,
    experimental_api: bool,
    granted_capabilities: Vec<String>,
    max_limits: Option<Value>,
    session_durability: String,
    muse_home: PathBuf,
}

#[derive(Deserialize)]
struct Server {
    version: String,
}

fn command(executable: &str) -> Command {
    let mut command = Command::new(executable);
    command
        .args(["serve"])
        .env("MUSE_NO_AUTO_UPDATE", "1")
        .stderr(Stdio::null())
        .stdin(Stdio::null())
        .stdout(Stdio::null());
    command
}

// An existing socket may belong to another client. Never replace or signal it.
async fn listening(socket: &std::path::Path) -> Result<bool> {
    match tokio::net::UnixStream::connect(socket).await {
        Ok(_) => Ok(true),
        Err(e)
            if matches!(
                e.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
            ) =>
        {
            Ok(false)
        }

        Err(e) => Err(unavailable(e)),
    }
}

async fn start_if_missing(executable: &str) -> Result<()> {
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|p| PathBuf::from(p).join(".local/share")))
        .ok_or_else(|| unavailable("Muse data directory is unknown."))?;
    let socket = data.join("muse/session-server/session-server.sock");
    if listening(&socket).await? {
        return Ok(());
    }

    let mut daemon = command(executable)
        .args(["--listen", "--allow-workspace-trust"])
        .process_group(0)
        .spawn()
        .map_err(unavailable)?;
    tokio::spawn(async move {
        let _ = daemon.wait().await;
    });

    for _ in 0..400 {
        if listening(&socket).await? {
            return Ok(());
        }

        sleep(Duration::from_millis(50)).await;
    }
    Err(unavailable(
        "Muse did not open its session socket. Check muse serve --listen.",
    ))
}

async fn serve(
    mut child: Child,
    mut commands: mpsc::Receiver<Call>,
    mut stop: tokio::sync::watch::Receiver<bool>,
    sessions: Option<(Weak<Inner>, u64)>,
) {
    let mut write = child.stdin.take().expect("piped MSP stdin");
    let mut lines = BufReader::new(child.stdout.take().expect("piped MSP stdout")).lines();

    let mut pending = HashMap::new();
    loop {
        let outgoing = tokio::select! {
            _ = stop.changed() => break,
            command = commands.recv() => {
                let Some(call) = command else { break };
                if call.answer.is_closed() {
                    continue;
                }

                pending.insert(call.id, (call.method, call.answer));
                json!({
                    "jsonrpc": "2.0", "id": call.id,
                    "method": call.method, "params": call.params,
                })
            }
            line = lines.next_line() => {
                let Ok(Some(line)) = line else { break };

                let Ok(frame) = serde_json::from_str::<Value>(&line) else { break };
                if frame["jsonrpc"] != "2.0" {
                    break;
                }

                if *stop.borrow() {
                    break;
                }
                let session = if let Some((owner, generation)) = &sessions {
                    let Some(inner) = owner.upgrade() else { break };
                    if inner.generation.load(Ordering::Acquire) != *generation {
                        break;
                    }

                    Some((MuseClient(inner), *generation))
                } else {
                    None
                };
                if let Some(method) = frame["method"].as_str() {
                    let handled = session.is_some_and(|(client, generation)| {
                        client.receive(generation, method, &frame["params"])
                    });

                    let Some(id) = frame.get("id") else { continue };
                    if handled {
                        json!({"jsonrpc": "2.0", "id": id, "result": {}})
                    } else {
                        json!({
                            "jsonrpc": "2.0", "id": id,
                            "error": {"code": -32601, "message": "Unsupported Muse request"},
                        })
                    }
                } else {
                    let Some(id) = frame["id"].as_u64() else { break };

                    let Some((method, sender)) = pending.remove(&id) else { continue };
                    let handshake = method == "initialize" && frame.get("error").is_none() && frame["result"].is_object();
                    let _ = sender.send(frame);
                    if !handshake {
                        continue;
                    }
                    json!({"jsonrpc": "2.0", "method": "initialized", "params": {}})
                }
            }
        };

        let mut line = outgoing.to_string().into_bytes();
        line.push(b'\n');
        if !matches!(
            timeout(Duration::from_secs(10), write.write_all(&line)).await,
            Ok(Ok(()))
        ) {
            break;
        }
    }

    commands.close();
    drop(pending);
    drop(write);
    if let Some((owner, generation)) = sessions
        && let Some(inner) = owner.upgrade()
    {
        MuseClient(inner).disconnected(generation);
    }

    if timeout(Duration::from_secs(2), child.wait()).await.is_err() {
        let _ = child.kill().await;
    }
}

fn reply(method: &str, frame: &Value) -> Result<Value> {
    if let Some(err) = frame.get("error") {
        let reason = err["data"]["reason"].as_str().unwrap_or_default();
        return Err(match (method, err["code"].as_i64(), reason) {
            (_, Some(-32020), _) => AgentError::ConversationGone("Muse session not found.".into()),
            (_, Some(-32021), _) => {
                AgentError::Held("Another Muse host is using this session.".into())
            }
            (
                "turn/steer",
                _,
                "missing_run" | "turn_not_running" | "turn_mismatch" | "no_active_turn"
                | "turn_not_active",
            ) => AgentError::TurnGone("The Muse turn ended.".into()),
            (_, Some(401), _) | (_, _, "auth_required") => {
                AgentError::Held("Sign in with the Muse CLI on the server.".into())
            }
            (_, Some(429), _) | (_, _, "quota_exceeded") => {
                AgentError::Held("Muse usage limit reached. Check usage in Settings.".into())
            }
            (_, Some(402), _) | (_, _, "billing_error") => {
                AgentError::Held("Check billing for your Muse account.".into())
            }

            // A remote error can quote the entire MCP config, including
            // headers. Only expose a provider code and the operation name.
            _ => failed(format!(
                "Muse {method} failed ({}).",
                err["code"].as_i64().unwrap_or_default()
            )),
        });
    }

    frame
        .get("result")
        .filter(|v| v.is_object())
        .cloned()
        .ok_or_else(|| failed(format!("Malformed Muse {method} response.")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn timeout_retires_the_connection_and_the_late_receipt() {
        let (tx, mut rx) = mpsc::channel(1);
        let conn = Rpc {
            tx,
            next: AtomicU64::new(1),
            disconnect: tokio::sync::watch::channel(false).0,
        };

        let result = conn.call("turn/start", json!({})).await;
        assert!(matches!(result, Err(AgentError::TimedOut(_))));
        let late = rx.try_recv().unwrap();
        assert!(
            late.answer
                .send(json!({"result": {"status": "accepted"}}))
                .is_err()
        );

        let next = conn.call("session/read", json!({})).await;
        assert!(matches!(next, Err(AgentError::Unreachable(_))));
        assert!(rx.is_empty());
    }

    #[test]
    fn only_an_explicit_steer_rejection_can_retarget_the_input() {
        let frame = json!({"error": {"code": -32030, "data": {"reason": "missing_run"}}});
        assert!(matches!(
            reply("turn/steer", &frame),
            Err(AgentError::TurnGone(_))
        ));

        assert!(matches!(
            reply("turn/start", &frame),
            Err(AgentError::Failed(_))
        ));
        assert!(matches!(
            reply("turn/steer", &json!({"result": null})),
            Err(AgentError::Failed(_))
        ));
    }

    #[test]
    fn a_rejected_configuration_cannot_leak_the_mcp_binding() {
        let frame = json!({
            "error": {
                "code": -32602,
                "message": "rejected x-caffold-mcp-binding: p1.private"
            }
        });

        let error = reply("session/start", &frame).unwrap_err().to_string();

        assert!(!error.contains("private"));
        assert!(error.contains("-32602"));
    }

    #[test]
    fn a_storage_error_is_not_confirmation_of_deletion() {
        let missing = reply("session/read", &json!({"error": {"code": -32020}}));
        assert!(matches!(missing, Err(AgentError::ConversationGone(_))));

        let unreadable = reply("session/read", &json!({"error": {"code": -32603}}));

        assert!(matches!(unreadable, Err(AgentError::Failed(_))));
    }
}
