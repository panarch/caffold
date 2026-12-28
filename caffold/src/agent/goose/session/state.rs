//! Input ownership and observations in the opaque same-child recovery checkpoint.
use super::super::{GooseError, binding::Binding, protocol::ConfigOption, record::validate_native};
use super::{InputOperation, commands::Commands};
use crate::agent::{ContextUsage, SessionEventKind, http_mcp::valid_binding};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Phase {
    Absent,
    Starting,
    Restoring,
    Ready,
    Closing,
    Unavailable,
}

#[derive(Debug, Clone, Copy)]
pub(super) enum ConnectionEvent {
    Start,
    Restore,
    Prepared,
    Lost,
    Close,
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", content = "data", rename_all = "camelCase")]
pub(super) enum Input {
    Idle,
    Reserved(u64),
    Running {
        prompt: Prompt,
        run_id: Option<String>,
    },
    Stopping {
        prompt: Prompt,
        sent: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Prompt {
    Submitted(u64),
    Resumed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "method", rename_all = "camelCase")]
pub(super) enum Purpose {
    Initialize,
    Create { source: Option<String>, cwd: String },
    Load { cwd: String },
    Steer,
    Rename,
    Configure { id: String, value: String },
    Prompt { previous: Option<String> },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Checkpoint {
    pub(super) version: u32,
    pub(super) task_id: String,
    pub(super) binding: Option<Binding>,
    pub(super) mcp_binding: String,
    pub(super) initialized: bool,
    /// Last native context report, valid only for this runner child.
    #[serde(default)]
    pub(super) context: Option<Context>,
    #[serde(default)]
    pub(super) commands: Commands,
    pub(super) loaded: bool,
    /// Names the Caffold tool list served when this child loaded its session.
    #[serde(default)]
    pub(super) caffold_tools_digest: Option<String>,
    pub(super) options: Vec<ConfigOption>,
    pub(super) next_rpc: u64,
    pub(super) pending: BTreeMap<u64, Purpose>,
    pub(super) input: Input,
    /// Exact incoming RPC IDs/choices, never aliases for native items.
    pub(super) approvals: BTreeMap<String, Value>,
    pub(super) responses: BTreeMap<String, Value>,
    pub(super) reviewed: bool,
}

/// Native counts, independent of disposable display turns and cumulative cost.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Context {
    used: u64,
    size: u64,
}

impl Context {
    pub(super) fn from_update(update: &Value) -> Option<Self> {
        if update["sessionUpdate"] != "usage_update" {
            return None;
        }
        let context: Self = serde_json::from_value(update.clone()).ok()?;
        (context.size > 0).then_some(context)
    }

    pub(super) fn report(self) -> SessionEventKind {
        SessionEventKind::ContextReported {
            context: ContextUsage {
                used_tokens: self.used,
                window_tokens: self.size,
            },
        }
    }
}

impl Phase {
    /// The only connection-node transition owner. Stale effects cannot revive it.
    pub(super) fn transition(&mut self, event: ConnectionEvent) -> Result<(), GooseError> {
        use ConnectionEvent::*;
        let next = match (*self, event) {
            (Self::Absent, Start) => Self::Starting,
            (Self::Absent | Self::Ready | Self::Unavailable, Restore) => Self::Restoring,
            (Self::Starting | Self::Restoring, Prepared) => Self::Ready,
            (Self::Starting | Self::Restoring | Self::Ready | Self::Closing, Lost) => {
                Self::Unavailable
            }
            (Self::Starting | Self::Restoring | Self::Ready | Self::Unavailable, Close) => {
                Self::Closing
            }
            (Self::Closing, Closed) => Self::Absent,
            _ => {
                return Err(GooseError::Protocol(
                    "invalid or stale connection transition".to_string(),
                ));
            }
        };
        *self = next;
        Ok(())
    }
}

impl Input {
    pub(super) fn begin(&mut self, rpc: u64) -> Result<(), GooseError> {
        if !matches!(self, Self::Idle) {
            return Err(GooseError::InputBusy);
        }
        *self = Self::Reserved(rpc);
        Ok(())
    }

    pub(super) fn contains(&self, id: u64) -> bool {
        matches!(self,
            Self::Reserved(rpc)
            | Self::Running { prompt: Prompt::Submitted(rpc), .. }
            | Self::Stopping { prompt: Prompt::Submitted(rpc), .. } if *rpc == id
        )
    }

    pub(super) fn accepted(&mut self, id: u64) {
        if *self == Self::Reserved(id) {
            *self = Self::Running {
                prompt: Prompt::Submitted(id),
                run_id: None,
            };
        }
    }

    // A load may resume work without any session/prompt on this connection.
    // Only Goose can end that execution. For a submitted prompt its RPC
    // response, never the disappearance of activeRunId, owns completion.
    pub(super) fn observe(&mut self, id: Option<String>, loading: bool) -> bool {
        match self {
            Self::Idle if loading && id.is_some() => {
                *self = Self::Running {
                    prompt: Prompt::Resumed,
                    run_id: id,
                }
            }
            Self::Running {
                prompt: Prompt::Resumed,
                ..
            }
            | Self::Stopping {
                prompt: Prompt::Resumed,
                ..
            } if id.is_none() => {
                *self = Self::Idle;
                return true;
            }
            Self::Running { run_id, .. } => *run_id = id,
            Self::Reserved(rpc) if id.is_some() => {
                *self = Self::Running {
                    prompt: Prompt::Submitted(*rpc),
                    run_id: id,
                }
            }
            _ => {}
        }
        false
    }

    pub(super) fn run_id(&self) -> Result<&str, GooseError> {
        match self {
            Self::Running {
                run_id: Some(id), ..
            } => Ok(id),
            _ => Err(GooseError::InputGone),
        }
    }

    pub(super) fn stop(&mut self) -> Result<(), GooseError> {
        match *self {
            Self::Running { prompt, .. } => {
                *self = Self::Stopping {
                    prompt,
                    sent: false,
                }
            }
            Self::Stopping { .. } => {}
            Self::Reserved(_) => return Err(GooseError::InputBusy),
            Self::Idle => return Err(GooseError::InputGone),
        }
        Ok(())
    }

    pub(super) fn cancel_due(&self) -> Option<Prompt> {
        if let Self::Stopping {
            prompt,
            sent: false,
        } = self
        {
            Some(*prompt)
        } else {
            None
        }
    }

    pub(super) fn cancel_accepted(&mut self, rpc: Prompt) {
        if self.cancel_due() == Some(rpc) {
            *self = Self::Stopping {
                prompt: rpc,
                sent: true,
            };
        }
    }

    pub(super) fn finish(&mut self, id: u64) -> bool {
        if !self.contains(id) {
            return false;
        }
        *self = Self::Idle;
        true
    }

    pub(super) fn operation(&self, phase: Phase) -> InputOperation {
        if phase != Phase::Ready {
            return InputOperation::Unavailable;
        }
        match self {
            Self::Idle => InputOperation::Idle,
            Self::Reserved(_) | Self::Running { .. } => InputOperation::Pending,
            Self::Stopping { .. } => InputOperation::Stopping,
        }
    }

    pub(super) fn was_accepted(&self) -> bool {
        matches!(self, Self::Running { .. } | Self::Stopping { .. })
    }
}

impl Checkpoint {
    pub(super) fn validate(&self, task: &str, disk: Option<&Binding>) -> Result<(), GooseError> {
        let invalid = || GooseError::Protocol("invalid or foreign recovery checkpoint".into());
        if self.version != 1
            || self.context.is_some_and(|context| context.size == 0)
            || self.task_id != task
            || self.next_rpc == 0
            || self
                .pending
                .keys()
                .any(|id| *id == 0 || *id >= self.next_rpc)
            || (self.loaded && (!self.initialized || self.binding.is_none()))
            || self.pending.iter().any(|(id, purpose)| {
                matches!(purpose, Purpose::Prompt { .. }) && !self.input.contains(*id)
            })
        {
            return Err(invalid());
        }

        if let Input::Running {
            prompt: Prompt::Submitted(id),
            ..
        }
        | Input::Stopping {
            prompt: Prompt::Submitted(id),
            ..
        } = self.input
            && !matches!(self.pending.get(&id), Some(Purpose::Prompt { .. }))
        {
            return Err(invalid());
        }

        if !valid_binding(&self.mcp_binding) {
            return Err(invalid());
        }
        if let Some(binding) = &self.binding {
            binding.validate(task)?;
            if binding.mcp_binding != self.mcp_binding
                || disk.is_some_and(|disk| {
                    disk.native_id != binding.native_id
                        || disk.identity != binding.identity
                        || disk.mcp_binding != binding.mcp_binding
                })
            {
                return Err(invalid());
            }
        }

        for purpose in self.pending.values() {
            match purpose {
                Purpose::Create { cwd, .. } | Purpose::Load { cwd }
                    if !Path::new(cwd).is_absolute() =>
                {
                    return Err(invalid());
                }
                Purpose::Create { .. } if self.binding.is_some() => return Err(invalid()),
                Purpose::Create {
                    source: Some(id), ..
                } => validate_native(id)?,
                Purpose::Load { .. } | Purpose::Rename if self.binding.is_none() => {
                    return Err(invalid());
                }
                _ => {}
            }
        }
        Ok(())
    }

    pub(super) fn new(task_id: String, mcp_binding: String, binding: Option<Binding>) -> Self {
        Self {
            version: 1,
            task_id,
            binding,
            mcp_binding,
            initialized: false,
            context: None,
            commands: Commands::default(),
            loaded: false,
            caffold_tools_digest: None,
            options: Vec::new(),
            next_rpc: 1,
            pending: BTreeMap::new(),
            input: Input::Idle,
            approvals: BTreeMap::new(),
            responses: BTreeMap::new(),
            reviewed: false,
        }
    }

    pub(super) fn next_id(&mut self) -> Result<u64, GooseError> {
        let id = self.next_rpc;
        self.next_rpc = id
            .checked_add(1)
            .ok_or_else(|| GooseError::Protocol("RPC identifier exhausted".to_string()))?;
        Ok(id)
    }

    pub(super) fn encode(&self) -> Result<String, GooseError> {
        serde_json::to_string(self).map_err(|e| GooseError::Protocol(e.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::http_mcp::new_binding_value;
    #[test]
    fn only_the_submitted_rpc_finishes_a_turn_even_when_the_run_disappears() {
        let mut input = Input::Idle;
        assert!(input.stop().is_err());
        input.begin(8).unwrap();
        assert!(input.begin(9).is_err());
        assert!(input.stop().is_err());
        assert!(!input.observe(Some("run".into()), false));
        input.accepted(8);
        assert_eq!(input.run_id().unwrap(), "run");
        assert!(!input.observe(None, false));
        assert!(input.run_id().is_err());
        input.stop().unwrap();
        input.stop().unwrap();
        assert_eq!(input.cancel_due(), Some(Prompt::Submitted(8)));
        input.cancel_accepted(Prompt::Submitted(7));
        assert!(input.cancel_due().is_some());
        input.cancel_accepted(Prompt::Submitted(8));
        assert!(input.cancel_due().is_none());
        assert!(!input.finish(7));
        assert!(input.finish(8));
        assert_eq!(input, Input::Idle);
    }

    #[test]
    fn resumed_work_has_no_local_prompt_rpc() {
        let mut input = Input::Idle;
        input.observe(Some("old".into()), false);
        assert_eq!(input, Input::Idle);
        input.observe(Some("new".into()), true);
        assert_eq!(
            input.operation(Phase::Restoring),
            InputOperation::Unavailable
        );
        assert_eq!(input.operation(Phase::Ready), InputOperation::Pending);
        assert!(!input.finish(1));
        input.stop().unwrap();
        assert_eq!(input.cancel_due(), Some(Prompt::Resumed));
        assert_eq!(input.operation(Phase::Ready), InputOperation::Stopping);
        assert!(input.observe(None, false));
        assert_eq!(input, Input::Idle);
    }

    #[test]
    fn recovery_rejects_foreign_and_orphaned_controls() {
        let mut c = Checkpoint::new("one".into(), new_binding_value(), None);
        assert!(c.validate("two", None).is_err());
        let id = c.next_id().unwrap();
        c.input.begin(id).unwrap();
        c.input.accepted(id);
        assert!(c.validate("one", None).is_err());
        c.pending.insert(
            id,
            Purpose::Prompt {
                previous: Some("row".into()),
            },
        );
        let copy: Checkpoint = serde_json::from_str(&c.encode().unwrap()).unwrap();
        copy.validate("one", None).unwrap();
        c.input.finish(id);
        assert!(c.validate("one", None).is_err());
    }

    #[test]
    fn a_pending_fork_is_not_a_load_and_keeps_the_exact_source_across_replay() {
        let mut checkpoint = Checkpoint::new("child".into(), new_binding_value(), None);
        let id = checkpoint.next_id().unwrap();
        let fork = Purpose::Create {
            source: Some("20261228_1".into()),
            cwd: "/target".into(),
        };
        checkpoint.pending.insert(id, fork.clone());
        let mut copy: Checkpoint = serde_json::from_str(&checkpoint.encode().unwrap()).unwrap();
        copy.validate("child", None).unwrap();
        assert_eq!(copy.pending[&id], fork);
        for invalid in [
            Purpose::Load {
                cwd: "/target".into(),
            },
            Purpose::Create {
                source: Some("../other".into()),
                cwd: "/target".into(),
            },
            Purpose::Create {
                source: Some("20261228_1".into()),
                cwd: "relative".into(),
            },
        ] {
            copy.pending.insert(id, invalid);
            assert!(copy.validate("child", None).is_err());
        }
    }

    #[test]
    fn a_retired_observer_cannot_publish_a_late_start_or_restore() {
        use ConnectionEvent::*;
        for event in [Start, Restore] {
            let mut phase = Phase::Absent;
            phase.transition(event).unwrap();
            phase.transition(Prepared).unwrap();
            phase.transition(Lost).unwrap();
            phase.transition(Restore).unwrap();
            phase.transition(Close).unwrap();
            assert!(phase.transition(Prepared).is_err());
            phase.transition(Closed).unwrap();
            assert_eq!(phase, Phase::Absent);
        }
    }
}
