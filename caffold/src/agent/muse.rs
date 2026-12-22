//! Muse Code speaks MSP through one disposable client of the user's session daemon.
//! A persisted binding names the session and its HTTP tool credential. Only Muse
//! stores the transcript. A View lives for exactly one subscription.

mod approval;
mod background;
mod binding;
mod erase;
mod history;
mod lifecycle;
mod output;
mod settings;
mod transport;
mod turn;
mod view;

pub(super) use history::Revision;

use super::{
    AgentError, ApprovalOutcome, ApprovalRequest, CAFFOLD_SESSION_INSTRUCTIONS, Driver,
    SessionEvent,
    http_mcp::{CAFFOLD_MCP_BINDING_HEADER, TaskMcpBindings, caffold_tools_digest},
    role::{ConversationRole, bot_instructions, bot_tools},
};
use binding::{Binding, Bindings};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
pub(crate) use settings::MuseStatus;
use std::{
    collections::HashMap,
    fmt::Display,
    path::Path,
    sync::{
        Arc, Mutex as StdMutex, MutexGuard, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
use tokio::sync::{Mutex, broadcast};
use transport::Connection;
use uuid::Uuid;
use view::View;

#[derive(Clone)]
pub(crate) struct MuseClient(Arc<Inner>);

struct Inner {
    executable: String,
    bindings: Option<Bindings>,
    tools: OnceLock<Tools>,
    connection: Mutex<Option<Arc<Connection>>>,
    generation: AtomicU64,
    closed: AtomicBool,
    events: broadcast::Sender<MuseEvent>,
    sessions: StdMutex<HashMap<String, Subscription>>,
}

// Ember repeatedly rewrites the server name "caffold" as "scaffold" in
// function calls. This name is local to the Muse session's tool namespace.
const MCP_SERVER_NAME: &str = "task_tools";

struct Catalog {
    digest: String,
    names: Vec<String>,
}

struct Tools {
    task: Catalog,
    bot: Catalog,
    bindings: TaskMcpBindings,
    url: String,
}

struct Subscription {
    task: String,
    generation: u64,
    state: Watch,
    leave: Option<(String, tokio::sync::oneshot::Sender<bool>)>,
}

enum Watch {
    Opening(Vec<(String, Value)>),
    Live(Box<View>),
}

#[derive(Debug, Clone)]
pub(crate) enum MuseEvent {
    Session(Box<SessionEvent>),
    Approval(String, Box<ApprovalRequest>),
    Pending(String, Vec<ApprovalRequest>),
    Resolved(String, String, ApprovalOutcome),
    Lost(String),
}

type Result<T> = std::result::Result<T, AgentError>;

impl MuseClient {
    pub(crate) fn in_data_dir(dir: &Path) -> Self {
        Self::new(Some(Bindings::new(dir.join("muse-bindings"))))
    }

    #[cfg(test)]
    pub(crate) fn uninstalled() -> Self {
        Self::new(None)
    }

    fn new(bindings: Option<Bindings>) -> Self {
        Self(Arc::new(Inner {
            executable: std::env::var("CAFFOLD_MUSE_BIN").unwrap_or_else(|_| "muse".into()),
            bindings,
            tools: OnceLock::new(),
            connection: Mutex::new(None),
            generation: AtomicU64::new(0),
            closed: AtomicBool::new(false),
            events: broadcast::channel(1024).0,
            sessions: StdMutex::new(HashMap::new()),
        }))
    }

    pub(crate) fn driver(&self) -> Driver {
        Driver::Muse(self.clone())
    }

    pub(crate) fn attach_mcp(&self, bindings: TaskMcpBindings, url: String, catalog: &[Value]) {
        let _ = self.0.tools.set(Tools {
            bindings,
            url,
            task: Catalog::new(catalog),
            bot: Catalog::new(&bot_tools(catalog)),
        });
    }

    pub(super) fn forget_role(&self, id: &str) {
        if let Some(tools) = self.0.tools.get() {
            tools.bindings.bots.forget(id);
        }
    }

    pub(crate) fn subscribe(&self) -> broadcast::Receiver<MuseEvent> {
        self.0.events.subscribe()
    }

    pub(crate) async fn stop(&self) {
        self.0.closed.store(true, Ordering::Release);
        if let Some(c) = self.0.connection.lock().await.take() {
            c.stop();
        }
    }

    pub(crate) fn restore_binding(&self, task: &str) -> Result<()> {
        let binding = self.binding(task)?;
        let tools = self.tools()?;
        if binding.erasing || binding.endpoint != tools.url {
            return Err(AgentError::Held(
                "This Muse session cannot use the current Caffold tool address.".into(),
            ));
        }

        tools
            .bindings
            .restore(&binding.mcp_binding, task)
            .map_err(failed)
    }

    fn tools(&self) -> Result<&Tools> {
        self.0
            .tools
            .get()
            .ok_or_else(|| unavailable("Muse tools are not connected."))
    }

    fn bindings(&self) -> Result<&Bindings> {
        self.0
            .bindings
            .as_ref()
            .ok_or_else(|| unavailable("Muse Code is not installed."))
    }

    fn binding(&self, task: &str) -> Result<Binding> {
        self.bindings()?
            .read(task)?
            .ok_or_else(|| AgentError::ConversationGone("Muse Task binding is missing.".into()))
    }

    fn sessions(&self) -> MutexGuard<'_, HashMap<String, Subscription>> {
        self.0.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn emit(&self, event: MuseEvent) {
        let _ = self.0.events.send(event);
    }

    fn disconnected(&self, generation: u64) {
        self.sessions().retain(|_, sub| {
            if sub.generation != generation {
                return true;
            }

            if !self.0.closed.load(Ordering::Acquire) {
                self.emit(MuseEvent::Lost(sub.task.clone()));
            }
            false
        });
    }

    fn receive(&self, generation: u64, method: &str, params: &Value) -> bool {
        let Some(id) = params["sessionId"].as_str() else {
            return false;
        };
        let mut sessions = self.sessions();
        let Some(sub) = sessions.get_mut(id).filter(|s| s.generation == generation) else {
            return false;
        };

        if method == "userInput/request" {
            self.clarify(generation, params);
            return true;
        }

        if method == "session/leaveCompleted" {
            // A future outcome leaves ownership uncertain. Dropping the
            // sender makes the waiter reopen instead of assuming failure.
            if let Some((_, done)) = sub.leave.take_if(|(id, _)| params["commandId"] == *id)
                && let Some(outcome @ ("released" | "failed")) = params["outcome"].as_str()
            {
                let _ = done.send(outcome == "released");
            }

            return false;
        }

        let result = match &mut sub.state {
            Watch::Opening(events) if events.len() < 2048 => {
                events.push((method.to_owned(), params.clone()));

                Ok(())
            }
            Watch::Opening(_) => Err(failed("Too many Muse events while reopening.")),
            Watch::Live(view) => view.event(self, method, params),
        };
        if result.is_err() {
            let task = sub.task.clone();
            sessions.remove(id);

            self.emit(MuseEvent::Lost(task));
            return false;
        }
        method == "approval/request"
    }
}

impl Catalog {
    fn new(tools: &[Value]) -> Self {
        let mut names: Vec<_> = tools
            .iter()
            .map(|tool| tool["name"].as_str().expect("Caffold tool name").to_owned())
            .collect();
        names.sort_unstable();

        Self {
            names,
            digest: format!("{MCP_SERVER_NAME}:{}", caffold_tools_digest(tools)),
        }
    }
}

impl Tools {
    fn catalog(&self, task: &str) -> &Catalog {
        match self.bindings.bots.role(task) {
            ConversationRole::Bot => &self.bot,
            ConversationRole::Task => &self.task,
        }
    }

    fn config(&self, task: &str, key: &str, first: bool) -> Value {
        let role = self.bindings.bots.role(task);
        let instructions = match role {
            ConversationRole::Task => CAFFOLD_SESSION_INSTRUCTIONS.to_owned(),
            ConversationRole::Bot => bot_instructions(first),
        };
        let mut prompt = format!(
            "{}\n\n{}\n\nCaffold tools are in the `mcp__{MCP_SERVER_NAME}` namespace.",
            instructions,
            super::CAFFOLD_CLARIFICATION_FEEDBACK
        );
        if first && role == ConversationRole::Task {
            prompt.push_str(&format!(
                "\n\nOn the first ordinary user request, including a greeting, call \
                 `mcp__{MCP_SERVER_NAME}__rename_current_task` once before replying. \
                 Pass a single `name` string with a concise title in the user's language. \
                 If the tool is unavailable or denied, continue the request without retrying.",
            ));
        }

        json!({
            "developerPrompt": prompt,
            "mcpServers": {
                (MCP_SERVER_NAME): {
                    "transport": "streamableHttp",
                    "url": self.url,
                    "mode": "required",
                    "headers": { (CAFFOLD_MCP_BINDING_HEADER): key },
                },
            },
        })
    }
}

fn command_id() -> String {
    Uuid::now_v7().to_string()
}

fn decode<T: DeserializeOwned>(value: Value) -> Result<T> {
    // Serde diagnostics can include the rejected value from the host.
    serde_json::from_value(value).map_err(|_| failed("Invalid Muse response."))
}

fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| failed(format!("Missing Muse {key}.")))
}

fn failed(e: impl Display) -> AgentError {
    AgentError::Failed(e.to_string())
}

fn unavailable(e: impl Display) -> AgentError {
    AgentError::Unreachable(e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn muse_inventory_and_first_request_follow_the_bound_conversation() {
        use crate::agent::http_mcp::{McpSessionSigner, caffold_mcp_tools};

        let client = MuseClient::uninstalled();
        let bindings = TaskMcpBindings::new(McpSessionSigner::memory());
        let catalog = caffold_mcp_tools();
        client.attach_mcp(bindings.clone(), "http://localhost".into(), &catalog);
        let tools = client.tools().unwrap();

        let task_key = bindings.bind("task");
        let task = tools.catalog("task");
        assert!(task.names.iter().any(|name| name == "isolate_current_task"));
        let first = tools.config("task", &task_key, true);
        assert!(
            first["developerPrompt"]
                .as_str()
                .unwrap()
                .contains("__rename_current_task")
        );

        bindings.bots.register("assistant");
        let key = bindings.bind("assistant");
        let bot = tools.catalog("assistant");
        assert_ne!(bot.digest, task.digest);
        assert!(bot.names.iter().any(|name| name == "rename_current_bot"));
        assert!(!bot.names.iter().any(|name| name == "isolate_current_task"));
        let first = tools.config("assistant", &key, true);
        assert!(
            first["developerPrompt"]
                .as_str()
                .unwrap()
                .contains("rename_current_bot")
        );

        let resumed = tools.config("assistant", &key, false);
        let prompt = resumed["developerPrompt"].as_str().unwrap();
        assert!(prompt.contains("Caffold bot"));
        assert!(!prompt.contains("rename_current_bot"));
        assert_eq!(tools.catalog("task").digest, task.digest);
    }

    #[test]
    fn malformed_fields_do_not_echo_provider_values() {
        let error = decode::<u64>(json!("private-value")).unwrap_err();
        assert!(!error.to_string().contains("private-value"));
    }

    #[test]
    fn a_late_disconnect_or_frame_cannot_disturb_the_new_subscription() {
        let client = MuseClient::uninstalled();
        let mut events = client.subscribe();
        client.sessions().insert(
            "native".into(),
            Subscription {
                task: "task".into(),
                generation: 2,
                state: Watch::Live(Box::new(View::new("task"))),
                leave: None,
            },
        );

        let p = json!({"sessionId": "native", "turnId": "first"});
        assert!(!client.receive(1, "turn/started", &p));
        client.disconnected(1);
        assert!(events.try_recv().is_err());

        client.receive(2, "turn/started", &p);

        assert!(matches!(events.try_recv(),Ok(MuseEvent::Session(s)) if s.thread_id == "task"));

        client.receive(2, "view/gap", &p);
        assert!(matches!(events.try_recv(),Ok(MuseEvent::Lost(t)) if t == "task"));

        client.receive(2, "turn/started", &p);
        client.disconnected(2);

        assert!(events.try_recv().is_err());
    }

    #[test]
    fn overflow_discards_only_the_incomplete_subscription() {
        let client = MuseClient::uninstalled();
        let mut events = client.subscribe();
        client.sessions().insert(
            "native".into(),
            Subscription {
                task: "a".into(),
                generation: 3,
                state: Watch::Opening(vec![("item/started".into(), json!({})); 2047]),
                leave: None,
            },
        );
        client.sessions().insert(
            "sibling".into(),
            Subscription {
                task: "b".into(),
                generation: 3,
                state: Watch::Live(Box::new(View::new("b"))),
                leave: None,
            },
        );

        let p = json!({"sessionId": "native", "turnId": "turn"});
        client.receive(3, "turn/started", &p);
        assert!(events.try_recv().is_err());

        client.receive(3, "item/delta", &p);
        assert!(matches!(events.try_recv(),Ok(MuseEvent::Lost(t)) if t=="a"));
        assert!(!client.sessions().contains_key("native"));
        assert!(client.sessions().contains_key("sibling"));

        client.disconnected(3);

        assert!(matches!(events.try_recv(),Ok(MuseEvent::Lost(t)) if t=="b"));
    }

    #[tokio::test]
    async fn leave_waits_for_the_matching_release_before_removing_the_binding() {
        let client = MuseClient::uninstalled();
        let (done, mut answer) = tokio::sync::oneshot::channel();
        client.sessions().insert(
            "native".into(),
            Subscription {
                task: "a".into(),
                generation: 2,
                state: Watch::Live(Box::new(View::new("a"))),
                leave: Some(("release".into(), done)),
            },
        );

        let mut msg = json!({"sessionId": "native", "commandId": "old", "outcome": "released"});
        client.receive(2, "session/leaveCompleted", &msg);
        assert!(answer.try_recv().is_err());

        msg["commandId"] = json!("release");
        client.receive(2, "session/leaveCompleted", &msg);

        assert!(answer.await.unwrap());
    }
}
