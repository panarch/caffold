//! The Caffold-owned MCP server as one Codex thread sees it.
//!
//! Codex's `dynamicTools` are fixed when a thread is created. An HTTP MCP
//! server gives Caffold a server-owned tool catalog. A loaded thread can
//! retain the MCP client and catalog of an earlier Caffold across resume. Every
//! attachment carries a private binding header and a server-issued MCP session:
//! the transport itself does not tell its server which Codex thread made a
//! call, so trusting a model-supplied thread id would let a call name another
//! Task.

use crate::agent::role::{BotSessions, ConversationRole, bot_tools};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex as StdMutex},
};

use serde_json::{Value, json};
use uuid::Uuid;

use crate::agent::http_mcp::{
    CAFFOLD_MCP_BINDING_HEADER, CAFFOLD_MCP_SERVER_NAME, McpBindings, McpResource,
    McpSessionAuthorization, McpSessionSigner, caffold_tools_digest, looks_like_thread_session,
    new_binding_value, valid_binding,
};

pub(super) const SESSION_READY: McpResource = McpResource {
    uri: "caffold://session/ready",
    name: "Caffold MCP session readiness",
    description: "Internal readiness probe for a Caffold-owned MCP transport session.",
    mime_type: "text/plain",
    text: "ready",
};

pub(super) const STALE_TOOLS: &str = "caffold/toolsStale";

#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CodexMcpBindingTarget {
    Pending,
    Thread(String),
}

#[derive(Default)]
struct BindingState {
    bootstraps: HashMap<String, BootstrapBinding>,
}

struct BootstrapBinding {
    provisional_session: String,
    phase: BootstrapPhase,
}

/// The complete process-local control graph for one MCP attachment.
///
/// `thread/start` moves `PendingStart -> Ready`, while a successful
/// `thread/resume` moves `Reattaching -> Ready`. Cancellation removes either
/// candidate, and a confirmed readiness read removes `Ready`. MCP initialize
/// returns the provisional session before `Ready` and a signed session after
/// it; no other phase edge is accepted.
enum BootstrapPhase {
    PendingStart,
    Reattaching(String),
    Ready(String),
}

struct CodexMcpBindingsInner {
    endpoint: String,
    tools_digest: String,
    bot_tools_digest: String,
    state: StdMutex<BindingState>,
    signer: McpSessionSigner,
}

/// Authenticated identities for Caffold's Codex MCP clients.
///
/// Every app-server attachment receives a private binding header before Codex
/// starts or resumes its provider thread. The process keeps that binding only
/// through bootstrap. Once the provider id is known and the attachment has
/// succeeded, MCP reinitialization promotes it to a signed `P + S` session.
/// Only the signing key is persisted; no Task or connection capability record
/// is written to Caffold storage.
#[derive(Clone)]
pub(crate) struct CodexMcpBindings {
    pub(crate) bots: BotSessions,
    inner: Arc<CodexMcpBindingsInner>,
}

impl CodexMcpBindings {
    /// `endpoint` is the address Codex is told to reach Caffold's MCP server at.
    pub(crate) fn new(endpoint: String, signer: McpSessionSigner, tools: &[Value]) -> Self {
        Self {
            bots: Default::default(),
            inner: Arc::new(CodexMcpBindingsInner {
                bot_tools_digest: caffold_tools_digest(&bot_tools(tools)),
                endpoint,
                tools_digest: caffold_tools_digest(tools),
                state: StdMutex::new(BindingState::default()),
                signer,
            }),
        }
    }

    #[cfg(test)]
    pub(crate) fn memory(endpoint: String) -> Self {
        Self::new(endpoint, McpSessionSigner::memory(), &[])
    }

    /// Reserve an identity before Codex has returned the new thread id.
    pub(crate) async fn begin_pending(&self) -> Result<String, String> {
        self.begin_for(ConversationRole::Task).await
    }

    pub(crate) async fn begin_for(&self, role: ConversationRole) -> Result<String, String> {
        Ok(self.begin_bootstrap(BootstrapPhase::PendingStart, role))
    }

    /// Make a successful `thread/start` bootstrap ready for session promotion.
    pub(crate) async fn bind_pending(&self, token: &str, thread_id: &str) -> Result<(), String> {
        let mut state = self.state();
        let Some(bootstrap) = state.bootstraps.get_mut(token) else {
            return Err("Codex MCP binding is no longer pending.".to_string());
        };
        if !matches!(&bootstrap.phase, BootstrapPhase::PendingStart) {
            return Err("Codex MCP binding is no longer pending.".to_string());
        }
        bootstrap.phase = BootstrapPhase::Ready(thread_id.to_string());
        if self.inner.bot_tools_digest != self.inner.tools_digest
            && stamped_binding_digest(token) == Some(&self.inner.bot_tools_digest)
        {
            self.bots.register(thread_id);
        }
        Ok(())
    }

    /// Stage another bootstrap while Codex is being re-attached.
    ///
    /// A loaded thread can ignore this candidate and keep its original
    /// header. The previous capability remains valid throughout.
    pub(crate) async fn begin_reattach(&self, thread_id: &str) -> Result<String, String> {
        Ok(self.begin_bootstrap(
            BootstrapPhase::Reattaching(thread_id.to_string()),
            self.bots.role(thread_id),
        ))
    }

    /// Make a successful `thread/resume` bootstrap ready for promotion.
    ///
    /// Previously promoted sessions are self-contained and remain valid for
    /// potentially overlapping live connections.
    pub(crate) async fn commit_reattach(&self, token: &str, thread_id: &str) -> Result<(), String> {
        let mut state = self.state();
        let Some(bootstrap) = state.bootstraps.get_mut(token) else {
            return Err("Codex MCP reattachment is no longer pending.".to_string());
        };
        if !matches!(
            &bootstrap.phase,
            BootstrapPhase::Reattaching(target) if target == thread_id
        ) {
            return Err("Codex MCP reattachment is no longer pending.".to_string());
        }
        bootstrap.phase = BootstrapPhase::Ready(thread_id.to_string());
        Ok(())
    }

    /// Forget only the bootstrap belonging to a failed resume attempt.
    pub(crate) async fn cancel_reattach(&self, token: &str, thread_id: &str) -> Result<(), String> {
        let mut state = self.state();
        if state.bootstraps.get(token).is_some_and(|bootstrap| {
            matches!(
                &bootstrap.phase,
                BootstrapPhase::Reattaching(target) | BootstrapPhase::Ready(target)
                    if target == thread_id
            )
        }) {
            state.bootstraps.remove(token);
        }
        Ok(())
    }

    pub(crate) async fn cancel_pending(&self, token: &str) -> Result<(), String> {
        self.state().bootstraps.remove(token);
        Ok(())
    }

    /// Drop the short-lived process state after Codex has adopted the signed
    /// session and successfully retried Caffold's readiness resource.
    pub(crate) async fn complete_bootstrap(
        &self,
        token: &str,
        thread_id: &str,
    ) -> Result<(), String> {
        let mut state = self.state();
        if !state.bootstraps.get(token).is_some_and(|bootstrap| {
            matches!(&bootstrap.phase, BootstrapPhase::Ready(target) if target == thread_id)
        }) {
            return Err("Codex MCP session promotion is no longer pending.".to_string());
        }
        state.bootstraps.remove(token);
        Ok(())
    }

    #[cfg(test)]
    pub(crate) async fn resolve(&self, token: &str) -> Option<CodexMcpBindingTarget> {
        self.state()
            .bootstraps
            .get(token)
            .map(|bootstrap| match &bootstrap.phase {
                BootstrapPhase::Ready(thread_id) => {
                    CodexMcpBindingTarget::Thread(thread_id.clone())
                }
                BootstrapPhase::PendingStart | BootstrapPhase::Reattaching(_) => {
                    CodexMcpBindingTarget::Pending
                }
            })
    }

    /// Request-scoped Codex config that adds only Caffold's own MCP entry.
    ///
    /// The dotted key preserves every MCP server the user configured. The
    /// token is an HTTP header instead of a URL component so ordinary access
    /// logs do not record it.
    pub(crate) fn thread_config(&self, token: &str) -> HashMap<String, Value> {
        HashMap::from([(
            format!("mcp_servers.{CAFFOLD_MCP_SERVER_NAME}"),
            json!({
                "url": self.inner.endpoint,
                "http_headers": {
                    CAFFOLD_MCP_BINDING_HEADER: token,
                },
                "default_tools_approval_mode": "approve",
                "required": true,
                "startup_timeout_ms": 10_000,
                "tool_timeout_sec": 300.0,
                "supports_parallel_tool_calls": false,
            }),
        )])
    }

    fn begin_bootstrap(&self, phase: BootstrapPhase, role: ConversationRole) -> String {
        // The session signer authenticates the entire binding, including the
        // catalog this MCP client was configured to discover.
        let digest = if role == ConversationRole::Bot {
            &self.inner.bot_tools_digest
        } else {
            &self.inner.tools_digest
        };
        let binding = format!("{}.{}", new_binding_value(), digest);
        let bootstrap = BootstrapBinding {
            provisional_session: format!(
                "b1.{}{}",
                Uuid::new_v4().simple(),
                Uuid::new_v4().simple()
            ),
            phase,
        };
        self.state().bootstraps.insert(binding.clone(), bootstrap);
        binding
    }

    fn state(&self) -> std::sync::MutexGuard<'_, BindingState> {
        self.inner
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl McpBindings for CodexMcpBindings {
    fn conversation_role(&self, binding: &str, id: Option<&str>) -> ConversationRole {
        if let Some(id) = id {
            return self.bots.role(id);
        }
        if self.inner.bot_tools_digest != self.inner.tools_digest
            && stamped_binding_digest(binding) == Some(&self.inner.bot_tools_digest)
        {
            ConversationRole::Bot
        } else {
            ConversationRole::Task
        }
    }

    const RESOURCES: &'static [McpResource] = &[SESSION_READY];

    fn read_resource(&self, binding: &str, task: Option<&str>, resource: &McpResource) -> Value {
        let mut result = resource.read();
        // The readiness request uses the thread's actual MCP client. A
        // legacy binding has no catalog stamp and needs one refresh too.
        let digest = match self.conversation_role(binding, task) {
            ConversationRole::Task => &self.inner.tools_digest,
            ConversationRole::Bot => &self.inner.bot_tools_digest,
        };
        if stamped_binding_digest(binding) != Some(digest.as_str()) {
            result["contents"][0]["_meta"] = json!({ STALE_TOOLS: true });
        }
        result
    }

    /// Issue the transport session returned by an MCP `initialize` response.
    async fn initialize_session(&self, binding: &str) -> Option<String> {
        let target = {
            let state = self.state();
            let bootstrap = state.bootstraps.get(binding)?;
            match &bootstrap.phase {
                BootstrapPhase::PendingStart | BootstrapPhase::Reattaching(_) => {
                    return Some(bootstrap.provisional_session.clone());
                }
                BootstrapPhase::Ready(thread_id) => thread_id.clone(),
            }
        };
        self.inner
            .signer
            .issue_thread_session(binding, &target)
            .await
            .ok()
    }

    /// Authenticate a request after MCP initialization.
    async fn authorize_session(&self, binding: &str, session: &str) -> McpSessionAuthorization {
        let provisional = {
            let state = self.state();
            state.bootstraps.get(binding).map(|bootstrap| {
                (
                    bootstrap.provisional_session.clone(),
                    matches!(&bootstrap.phase, BootstrapPhase::Ready(_)),
                )
            })
        };
        if let Some((provisional_session, ready_to_promote)) = provisional
            && session == provisional_session
        {
            return if ready_to_promote {
                McpSessionAuthorization::Expired
            } else {
                McpSessionAuthorization::DiscoveryOnly(
                    "Caffold has not bound this MCP connection to its new Task yet.",
                )
            };
        }

        match self
            .inner
            .signer
            .resolve_thread_session(binding, session)
            .await
        {
            Some(thread_id) => McpSessionAuthorization::Task(thread_id),
            None => McpSessionAuthorization::Unauthorized,
        }
    }
}

/// Remove Caffold MCP transport identities from provider diagnostics before
/// they can reach ordinary logs or Task-facing error state.
pub(super) fn redact_mcp_capabilities(message: &str) -> String {
    if message
        .as_bytes()
        .windows(CAFFOLD_MCP_BINDING_HEADER.len())
        .any(|candidate| candidate.eq_ignore_ascii_case(CAFFOLD_MCP_BINDING_HEADER.as_bytes()))
    {
        return "[REDACTED CAFFOLD MCP HEADER DIAGNOSTIC]".to_string();
    }

    let mut redacted = message.to_string();
    for prefix in ["p1.", "b1.", "s1."] {
        redacted = redact_transport_values(&redacted, prefix);
    }
    redacted
}

fn redact_transport_values(message: &str, prefix: &str) -> String {
    let mut redacted = String::with_capacity(message.len());
    let mut cursor = 0;
    while let Some(offset) = message[cursor..].find(prefix) {
        let start = cursor + offset;
        redacted.push_str(&message[cursor..start]);
        let scanned_length = message[start..]
            .bytes()
            .take_while(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
            .count();
        let recognized_length = (prefix.len()..=scanned_length).rev().find(|length| {
            let candidate = &message[start..start + length];
            match prefix {
                "p1." => valid_binding(candidate) || stamped_binding_digest(candidate).is_some(),
                "b1." => {
                    candidate.len() == 67
                        && candidate[3..].bytes().all(|byte| byte.is_ascii_hexdigit())
                }
                "s1." => looks_like_thread_session(candidate),
                _ => false,
            }
        });
        if let Some(length) = recognized_length {
            redacted.push_str("[REDACTED CAFFOLD MCP CAPABILITY]");
            cursor = start + length;
        } else {
            redacted.push_str(prefix);
            cursor = start + prefix.len();
        }
    }
    redacted.push_str(&message[cursor..]);
    redacted
}

fn stamped_binding_digest(binding: &str) -> Option<&str> {
    // The original p1. binding has 64 hex digits, followed here by .<sha256>.
    let (secret, stamp) = binding.split_at_checked(67)?;
    let digest = stamp.strip_prefix('.')?;
    (valid_binding(secret) && digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()))
        .then_some(digest)
}

#[cfg(test)]
mod tests {
    use crate::agent::http_mcp::caffold_mcp_tools;
    use std::path::PathBuf;

    use super::*;

    fn persistent_bindings(endpoint: &str, state_dir: PathBuf) -> CodexMcpBindings {
        CodexMcpBindings::new(
            endpoint.to_string(),
            McpSessionSigner::persistent(state_dir),
            &[],
        )
    }

    async fn promote_started_binding(
        bindings: &CodexMcpBindings,
        binding: &str,
        thread_id: &str,
    ) -> (String, String) {
        let provisional = bindings.initialize_session(binding).await.unwrap();
        bindings.bind_pending(binding, thread_id).await.unwrap();
        assert_eq!(
            bindings.authorize_session(binding, &provisional).await,
            McpSessionAuthorization::Expired
        );
        let session = bindings.initialize_session(binding).await.unwrap();
        bindings
            .complete_bootstrap(binding, thread_id)
            .await
            .unwrap();
        (provisional, session)
    }

    async fn promote_reattached_binding(
        bindings: &CodexMcpBindings,
        binding: &str,
        thread_id: &str,
    ) -> (String, String) {
        let provisional = bindings.initialize_session(binding).await.unwrap();
        bindings.commit_reattach(binding, thread_id).await.unwrap();
        assert_eq!(
            bindings.authorize_session(binding, &provisional).await,
            McpSessionAuthorization::Expired
        );
        let session = bindings.initialize_session(binding).await.unwrap();
        bindings
            .complete_bootstrap(binding, thread_id)
            .await
            .unwrap();
        (provisional, session)
    }

    #[tokio::test]
    async fn pending_bindings_become_self_contained_thread_sessions() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let binding = bindings.begin_pending().await.unwrap();
        assert_eq!(
            bindings.resolve(&binding).await,
            Some(CodexMcpBindingTarget::Pending)
        );

        let (_, session) = promote_started_binding(&bindings, &binding, "thread_1").await;

        assert_eq!(bindings.resolve(&binding).await, None);
        assert_eq!(
            bindings.authorize_session(&binding, &session).await,
            McpSessionAuthorization::Task("thread_1".to_string())
        );
    }

    #[tokio::test]
    async fn pending_discovery_does_not_open_the_signing_key() {
        let root = tempfile::tempdir().unwrap();
        let state_dir = root.path().join("codex-mcp");
        let bindings =
            persistent_bindings("http://127.0.0.1:5177/api/codex/mcp", state_dir.clone());

        assert!(
            !state_dir.exists(),
            "constructing Codex's bindings must not open the installation signing key"
        );

        let binding = bindings.begin_pending().await.unwrap();
        let provisional = bindings.initialize_session(&binding).await.unwrap();
        assert!(
            !state_dir.exists(),
            "pending discovery must not initialize the signing key"
        );

        bindings.bind_pending(&binding, "thread_1").await.unwrap();
        assert_eq!(
            bindings.authorize_session(&binding, &provisional).await,
            McpSessionAuthorization::Expired
        );
        let session = bindings.initialize_session(&binding).await.unwrap();
        assert!(state_dir.is_dir());
        assert_eq!(
            bindings.authorize_session(&binding, &session).await,
            McpSessionAuthorization::Task("thread_1".to_string())
        );
    }

    #[tokio::test]
    async fn an_unavailable_signing_key_fails_only_session_promotion() {
        let root = tempfile::tempdir().unwrap();
        let obstacle = root.path().join("not-a-directory");
        std::fs::write(&obstacle, b"occupied").unwrap();
        let state_dir = obstacle.join("codex-mcp");
        let bindings =
            persistent_bindings("http://127.0.0.1:5177/api/codex/mcp", state_dir.clone());

        let binding = bindings.begin_pending().await.unwrap();
        bindings.bind_pending(&binding, "thread_1").await.unwrap();
        assert!(bindings.initialize_session(&binding).await.is_none());

        std::fs::remove_file(&obstacle).unwrap();
        std::fs::create_dir(&obstacle).unwrap();
        assert!(bindings.initialize_session(&binding).await.is_some());
        assert!(
            state_dir.is_dir(),
            "a later Codex promotion can retry signing-key access"
        );
    }

    #[tokio::test]
    async fn bot_bootstrap_and_promotion_keep_the_same_catalog() {
        let tools = caffold_mcp_tools();
        let bindings = CodexMcpBindings::new("endpoint".into(), McpSessionSigner::memory(), &tools);
        let binding = bindings.begin_for(ConversationRole::Bot).await.unwrap();
        assert_eq!(
            bindings.conversation_role(&binding, None),
            ConversationRole::Bot
        );

        promote_started_binding(&bindings, &binding, "bot_1").await;
        assert_eq!(
            bindings.conversation_role(&binding, Some("bot_1")),
            ConversationRole::Bot
        );
        assert_eq!(
            bindings.read_resource(&binding, Some("bot_1"), &SESSION_READY),
            SESSION_READY.read()
        );
        let stale = bindings.read_resource(&binding, Some("task_1"), &SESSION_READY);
        assert_eq!(stale["contents"][0]["_meta"][STALE_TOOLS], true);

        bindings.bots.forget("bot_1");
        assert_eq!(
            bindings.conversation_role(&binding, Some("bot_1")),
            ConversationRole::Task
        );
    }

    #[tokio::test]
    async fn readiness_compares_the_catalog_of_the_authenticated_binding() {
        let signer = McpSessionSigner::memory();
        let tools = [json!({"name": "lookup", "inputSchema": {"type": "object"}})];
        let first = CodexMcpBindings::new("endpoint".into(), signer.clone(), &tools);
        let binding = first.begin_pending().await.unwrap();
        let (_, session) = promote_started_binding(&first, &binding, "thread_1").await;

        let same = CodexMcpBindings::new("endpoint".into(), signer.clone(), &tools);
        assert_eq!(
            same.read_resource(&binding, None, &SESSION_READY),
            SESSION_READY.read()
        );

        let changed = [json!({
            "name": "lookup",
            "inputSchema": {"type": "object", "required": ["name"]}
        })];
        let replacement = CodexMcpBindings::new("endpoint".into(), signer, &changed);
        assert_eq!(
            replacement.authorize_session(&binding, &session).await,
            McpSessionAuthorization::Task("thread_1".into())
        );
        let ready = replacement.read_resource(&binding, None, &SESSION_READY);
        assert_eq!(ready["contents"][0]["text"], "ready");
        assert_eq!(ready["contents"][0]["_meta"][STALE_TOOLS], true);

        let (secret, _) = binding.rsplit_once('.').unwrap();
        let modified = format!("{secret}.{}", replacement.inner.tools_digest);
        assert_eq!(
            replacement.authorize_session(&modified, &session).await,
            McpSessionAuthorization::Unauthorized
        );
    }

    #[tokio::test]
    async fn a_legacy_signed_session_remains_authorized_and_needs_a_catalog_refresh() {
        let signer = McpSessionSigner::memory();
        let legacy = new_binding_value();
        let session = signer
            .issue_thread_session(&legacy, "thread_1")
            .await
            .unwrap();
        let bindings = CodexMcpBindings::new("endpoint".into(), signer, &[]);

        assert_eq!(
            bindings.authorize_session(&legacy, &session).await,
            McpSessionAuthorization::Task("thread_1".into())
        );
        let ready = bindings.read_resource(&legacy, None, &SESSION_READY);
        assert_eq!(ready["contents"][0]["_meta"][STALE_TOOLS], true);
    }

    #[tokio::test]
    async fn every_transport_identity_is_redacted_from_provider_diagnostics() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let binding = bindings.begin_pending().await.unwrap();
        let (provisional, session) = promote_started_binding(&bindings, &binding, "thread_1").await;
        for secret in [&binding, &provisional, &session] {
            let diagnostic = format!("provider echoed {secret}.");
            let redacted = redact_mcp_capabilities(&diagnostic);

            assert!(!redacted.contains(secret));
            assert_eq!(
                redacted,
                "provider echoed [REDACTED CAFFOLD MCP CAPABILITY]."
            );
        }
        assert!(
            redact_mcp_capabilities("s1.not-a-token").contains("s1.not-a-token"),
            "ordinary version-like text remains readable"
        );

        let header_diagnostic = redact_mcp_capabilities(&format!(
            "{CAFFOLD_MCP_BINDING_HEADER}: partial-provider-value"
        ));
        assert_eq!(
            header_diagnostic,
            "[REDACTED CAFFOLD MCP HEADER DIAGNOSTIC]"
        );
        assert_eq!(
            redact_mcp_capabilities("X-Caffold-Mcp-Binding: provider-value"),
            "[REDACTED CAFFOLD MCP HEADER DIAGNOSTIC]"
        );
    }

    #[tokio::test]
    async fn request_config_adds_only_the_authenticated_caffold_server() {
        let endpoint = "http://127.0.0.1:5177/api/codex/mcp";
        let bindings = CodexMcpBindings::memory(endpoint.to_string());
        let token = bindings.begin_reattach("thread_1").await.unwrap();
        let config = bindings.thread_config(&token);
        let server = &config["mcp_servers.caffold"];

        assert_eq!(server["url"], endpoint);
        assert_eq!(server["http_headers"][CAFFOLD_MCP_BINDING_HEADER], token);
        assert_eq!(server.get("enabled_tools"), None);
        assert_eq!(server["default_tools_approval_mode"], "approve");
        assert_eq!(config.len(), 1, "user-owned MCP entries remain untouched");
    }

    #[tokio::test]
    async fn backend_replacement_and_reattachment_keep_existing_sessions() {
        let root = tempfile::tempdir().unwrap();
        let endpoint = "http://127.0.0.1:5177/api/codex/mcp";
        let first_bindings = persistent_bindings(endpoint, root.path().to_path_buf());
        let first = first_bindings.begin_reattach("thread_1").await.unwrap();
        let (_, first_session) =
            promote_reattached_binding(&first_bindings, &first, "thread_1").await;

        let replacement = persistent_bindings(endpoint, root.path().to_path_buf());
        assert_eq!(
            replacement.authorize_session(&first, &first_session).await,
            McpSessionAuthorization::Task("thread_1".to_string())
        );
        let second = replacement.begin_reattach("thread_1").await.unwrap();
        let (_, second_session) =
            promote_reattached_binding(&replacement, &second, "thread_1").await;

        for (binding, session) in [(&first, &first_session), (&second, &second_session)] {
            assert_eq!(
                replacement.authorize_session(binding, session).await,
                McpSessionAuthorization::Task("thread_1".to_string())
            );
        }
    }

    #[tokio::test]
    async fn sessions_cannot_move_between_bindings_tasks_or_installations() {
        let root = tempfile::tempdir().unwrap();
        let other_root = tempfile::tempdir().unwrap();
        let endpoint = "http://127.0.0.1:5177/api/codex/mcp";
        let bindings = persistent_bindings(endpoint, root.path().to_path_buf());
        let first = bindings.begin_reattach("thread_1").await.unwrap();
        let (_, first_session) = promote_reattached_binding(&bindings, &first, "thread_1").await;
        let second = bindings.begin_reattach("thread_2").await.unwrap();
        let (_, second_session) = promote_reattached_binding(&bindings, &second, "thread_2").await;
        let other = persistent_bindings(endpoint, other_root.path().to_path_buf());

        assert_eq!(
            bindings.authorize_session(&first, &second_session).await,
            McpSessionAuthorization::Unauthorized
        );
        assert_eq!(
            bindings.authorize_session(&second, &first_session).await,
            McpSessionAuthorization::Unauthorized
        );
        assert_eq!(
            other.authorize_session(&first, &first_session).await,
            McpSessionAuthorization::Unauthorized
        );
    }

    #[tokio::test]
    async fn failed_reattachment_discards_only_its_provisional_session() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let first = bindings.begin_reattach("thread_1").await.unwrap();
        let (_, first_session) = promote_reattached_binding(&bindings, &first, "thread_1").await;
        let failed = bindings.begin_reattach("thread_1").await.unwrap();
        let failed_provisional = bindings.initialize_session(&failed).await.unwrap();

        bindings.cancel_reattach(&failed, "thread_1").await.unwrap();

        assert_eq!(
            bindings.authorize_session(&first, &first_session).await,
            McpSessionAuthorization::Task("thread_1".to_string())
        );
        assert_eq!(
            bindings
                .authorize_session(&failed, &failed_provisional)
                .await,
            McpSessionAuthorization::Unauthorized
        );
    }

    #[tokio::test]
    async fn a_bootstrap_cannot_be_committed_to_another_thread() {
        let bindings = CodexMcpBindings::memory("http://127.0.0.1:5177/api/codex/mcp".to_string());
        let token = bindings.begin_reattach("thread_1").await.unwrap();

        assert!(bindings.bind_pending("missing", "thread_1").await.is_err());
        assert!(bindings.bind_pending(&token, "thread_1").await.is_err());
        assert!(
            bindings
                .commit_reattach("missing", "thread_1")
                .await
                .is_err()
        );
        assert!(
            bindings
                .complete_bootstrap(&token, "thread_1")
                .await
                .is_err()
        );
        assert!(bindings.commit_reattach(&token, "thread_2").await.is_err());
        assert_eq!(
            bindings.resolve(&token).await,
            Some(CodexMcpBindingTarget::Pending)
        );
    }
}
