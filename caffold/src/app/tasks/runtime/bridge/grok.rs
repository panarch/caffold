use tokio::sync::broadcast;

use crate::agent::grok::GrokRuntimeEvent;
use crate::app::tasks::events::now_ms;
use crate::app::tasks::runtime::{
    GROK_GENERATION, TaskRuntime, TaskRuntimeSignal, server_requests::AskedBy,
};

impl TaskRuntime {
    /// Start the driver's event router and its Task subscription before any session opens.
    pub(in crate::app::tasks) fn watch_grok(&self) {
        self.grok.watch();
        self.spawn_grok_bridge(self.shutdown.subscribe());
    }

    /// Carry what Grok sessions say into the Task application.
    ///
    /// The driver has done its translating by the time anything reaches
    /// here, so this bridge only routes: a conversation report goes where
    /// every agent's reports go, and an approval joins the same waiting list
    /// a Codex or Claude approval joins.
    fn spawn_grok_bridge(&self, mut shutdown: broadcast::Receiver<()>) {
        let runtime = self.clone();
        let mut events = self.grok.subscribe();
        tokio::spawn(async move {
            loop {
                let event = tokio::select! {
                    _ = shutdown.recv() => return,
                    event = events.recv() => event,
                };
                match event {
                    Ok(GrokRuntimeEvent::Session(reported)) => {
                        runtime
                            .handle_session_event(GROK_GENERATION, *reported)
                            .await;
                    }
                    Ok(GrokRuntimeEvent::Approval {
                        conversation_id,
                        request,
                    }) => {
                        runtime
                            .record_pending_approval(
                                &conversation_id,
                                *request,
                                now_ms(),
                                AskedBy::Grok,
                            )
                            .await;
                    }
                    Ok(GrokRuntimeEvent::Unreachable {
                        conversation_id,
                        message,
                    }) => {
                        runtime.lost_grok_session(&conversation_id, &message).await;
                    }
                    Ok(GrokRuntimeEvent::Diagnostic { message }) => eprintln!("{message}"),
                    // The driver marks every session it watches as one to
                    // open again when it falls behind; this side only notes
                    // that it did.
                    Err(broadcast::error::RecvError::Lagged(missed)) => {
                        eprintln!("Grok runtime dropped {missed} reports behind a slow reader");
                    }
                    Err(broadcast::error::RecvError::Closed) => return,
                }
            }
        });
    }

    /// Stop answering for a Grok session that has to be opened again.
    ///
    /// The Claude shape, not the Codex one: the leader still has the
    /// session, and opening the Task again is the whole of the repair.
    async fn lost_grok_session(&self, thread_id: &str, message: &str) {
        // The leader keeps the question and asks it again on the next load;
        // until then nobody can answer it from here.
        self.withdraw_grok_approvals(thread_id).await;
        self.lose_worktree_continuation(thread_id, GROK_GENERATION, message);
        self.events.invalidate_continuity(thread_id);
        self.sessions.session_needs_opening_again(thread_id).await;
        let _ = self.signals.send(TaskRuntimeSignal::SessionUnavailable {
            thread_id: thread_id.to_string(),
            message: message.to_string(),
        });
    }
}
