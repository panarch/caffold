//! The daemon survives Caffold. Only reattach to sessions owned by active Tasks.

use crate::app::tasks::{
    events::now_ms,
    runtime::{MUSE_GENERATION, TaskRuntime, TaskRuntimeSignal, server_requests::AskedBy},
};
use crate::{agent::muse::MuseEvent, task_store::TaskProvider};
use tokio::sync::broadcast;

impl TaskRuntime {
    pub(in crate::app::tasks::runtime) fn spawn_muse_bridge(
        &self,
        mut shutdown: broadcast::Receiver<()>,
    ) {
        let runtime = self.clone();
        let mut events = self.muse.subscribe();
        tokio::spawn(async move {
            loop {
                let event = tokio::select! {
                    _=shutdown.recv()=>return,
                    event=events.recv()=>event,
                };

                match event {
                    Ok(MuseEvent::Session(event)) => {
                        runtime.handle_session_event(MUSE_GENERATION, *event).await
                    }

                    Ok(MuseEvent::Approval(id, request)) => {
                        runtime
                            .record_pending_approval(&id, *request, now_ms(), AskedBy::Muse)
                            .await;
                    }

                    Ok(MuseEvent::Pending(id, requests)) => {
                        runtime
                            .restore_provider_approvals(AskedBy::Muse, &id, requests)
                            .await
                    }

                    Ok(MuseEvent::Resolved(id, approval, outcome)) => {
                        runtime
                            .end_provider_approval(AskedBy::Muse, &id, &approval, outcome)
                            .await
                    }

                    Ok(MuseEvent::Lost(id)) => {
                        runtime.events.invalidate_continuity(&id);
                        runtime.sessions.session_needs_opening_again(&id).await;
                        let _ = runtime.signals.send(TaskRuntimeSignal::SessionUnavailable {
                            thread_id: id.clone(),
                            message: "Muse is reconnecting.".into(),
                        });

                        let reconnect = runtime.clone();
                        tokio::spawn(async move {
                            reconnect
                                .resubscribe_surviving_tasks(TaskProvider::Muse, vec![id])
                                .await;
                        });
                    }

                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        runtime.muse.invalidate_subscriptions()
                    }
                    Err(broadcast::error::RecvError::Closed) => return,
                }
            }
        });
    }

    pub(in crate::app::tasks::runtime) fn take_up_muse(&self) {
        let runtime = self.clone();
        let store = self.task_store.clone();
        tokio::spawn(async move {
            let Ok(Ok(tasks)) = tokio::task::spawn_blocking(move || {
                store.read(|tables| tables.active_managed_tasks())
            })
            .await
            else {
                return;
            };

            let mut live = Vec::new();
            for task in tasks
                .into_iter()
                .filter(|t| t.run_by.provider() == TaskProvider::Muse)
            {
                if runtime.muse.restore_binding(&task.task_id).is_ok()
                    && runtime.muse.running(&task.task_id).await.unwrap_or(false)
                {
                    live.push(task.task_id)
                }
            }

            runtime
                .resubscribe_surviving_tasks(TaskProvider::Muse, live)
                .await;
        });
    }
}
