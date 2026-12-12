//! MSP can report an idle session while a tool continues in the background.
//! Workload inventory is authoritative. A session can also be non-quiescent
//! for unrelated reasons, such as assigning a name.

use super::{Connection, MuseClient, MuseEvent, Result, View, failed, field};
use crate::agent::BackgroundWork;
use crate::agent::{SessionEvent, SessionEventKind};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::sync::mpsc;

pub(super) fn session_work(active: bool) -> BackgroundWork {
    if active {
        BackgroundWork::SessionBound
    } else {
        BackgroundWork::None
    }
}

impl Connection {
    pub(super) async fn background_work(&self, session: &Value) -> Result<bool> {
        if session["status"] == "notLoaded" || session["quiescent"] == true {
            return Ok(false);
        }

        self.inventory(field(session, "sessionId")?).await
    }

    async fn inventory(&self, native: &str) -> Result<bool> {
        let reply = self.call("task/list", json!({"sessionId": native})).await?;
        let tasks = reply["tasks"]
            .as_array()
            .ok_or_else(|| failed("Missing Muse task inventory."))?;

        // Absent mode means background on older hosts. MSP leaves both
        // vocabularies open, so an unfamiliar row cannot hide a known one.
        Ok(tasks.iter().any(|row| {
            row["status"] == "inProgress"
                && (row.get("executionMode").is_none() || row["executionMode"] == "background")
        }))
    }
}

impl View {
    /// One serialized reader per live view. Bursts coalesce, and replacing
    /// the view drops its only sender, invalidating any outstanding result.
    pub(super) fn watch_background(
        &mut self,
        client: &MuseClient,
        connection: &Arc<Connection>,
        native: &str,
        mut active: bool,
    ) {
        let (tx, mut rx) = mpsc::channel(1);

        self.background = Some(tx);
        let events = client.0.events.clone();
        let task = self.task.clone();
        let native = native.to_owned();
        let connection = Arc::downgrade(connection);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    signal = rx.recv() => if signal.is_none() { break; },
                    // Not all workloads have an item or a completion event.
                    _ = tokio::time::sleep(Duration::from_secs(1)), if active => {}
                }

                let Some(c) = connection.upgrade() else { break };
                let Ok(next) = c.inventory(&native).await else {
                    continue;
                };
                if rx.is_closed() {
                    break;
                }

                if next != active {
                    active = next;
                    let _ = events.send(MuseEvent::Session(Box::new(SessionEvent {
                        thread_id: task.clone(),
                        kind: SessionEventKind::BackgroundWorkChanged {
                            background_work: session_work(active),
                        },
                    })));
                }
            }
        });
    }

    pub(super) fn refresh_background(&self) {
        if let Some(tx) = &self.background {
            let _ = tx.try_send(());
        }
    }
}
