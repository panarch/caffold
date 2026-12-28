//! Passive runner evidence and one explicit, provider-local runtime replacement.
use super::{GooseClient, GooseError, GooseRuntimeEvent};
use crate::agent::runner::RunnerStatus;
use crate::agent::{SessionEvent, SessionEventKind};
use tokio::sync::RwLockReadGuard;

impl GooseClient {
    pub(super) async fn runtime_status(&self) -> RunnerStatus {
        let restarting = self.inner.runtime_gate.try_read().is_err();
        self.inner.runner.settings_status(restarting).await
    }

    pub(super) fn runtime_access(&self) -> Result<RwLockReadGuard<'_, ()>, GooseError> {
        self.inner
            .runtime_gate
            .try_read()
            .map_err(|_| GooseError::Unreachable("Goose runtime is restarting".into()))
    }

    pub(crate) async fn restart_runtime(&self) -> Result<(), GooseError> {
        // One request owns replacement; open/close cannot create a writer across it.
        let _runtime = self.inner.runtime_gate.try_write().map_err(|_| {
            GooseError::Unreachable("wait for the Goose runtime operation to finish".into())
        })?;

        let slots: Vec<_> = self
            .inner
            .sessions
            .lock()
            .await
            .iter()
            .map(|(task, slot)| (task.clone(), slot.clone()))
            .collect();
        for (task, slot) in slots {
            let mut slot = slot.lock().await;
            let Some(session) = &slot.session else {
                continue;
            };
            // Reuse the driver's close boundary to settle replies and approvals.
            session.close().await?;
            session.retire().await;
            slot.session.take();
            let _ = self.inner.events.send(GooseRuntimeEvent::Closed {
                conversation_id: task.clone(),
            });

            match self.read_snapshot(&task, None, 100).await {
                Ok(snapshot) => {
                    let _ = self.inner.events.send(GooseRuntimeEvent::Session(Box::new(
                        SessionEvent {
                            thread_id: task,
                            kind: SessionEventKind::ConversationReplaced {
                                turns_page: snapshot.page,
                            },
                        },
                    )));
                }
                Err(error) => {
                    let _ = self.inner.events.send(GooseRuntimeEvent::Unreachable {
                        conversation_id: task,
                        message: error.to_string(),
                    });
                }
            }
        }

        self.inner
            .runner
            .restart()
            .await
            .map_err(|error| GooseError::Unreachable(error.to_string()))?;
        self.inner.runner.disconnect().await;
        Ok(())
    }
}
