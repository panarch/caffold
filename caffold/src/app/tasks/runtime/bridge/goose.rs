//! Route normalized ACP control and native-record observations into Task owners.
use crate::app::tasks::runtime::{
    GOOSE_GENERATION, TaskRuntime, TaskRuntimeSignal, server_requests::AskedBy,
};
use crate::{
    agent::goose::GooseRuntimeEvent, app::tasks::events::now_ms, task_store::TaskProvider,
};
use tokio::sync::broadcast;

impl TaskRuntime {
    pub(in crate::app::tasks::runtime) fn spawn_goose_bridge(
        &self,
        mut shutdown: broadcast::Receiver<()>,
    ) {
        let runtime = self.clone();
        let mut events = self.goose.subscribe();
        tokio::spawn(async move {
            loop {
                let event = tokio::select! {_=shutdown.recv()=>return,event=events.recv()=>event};
                match event {
                    Ok(GooseRuntimeEvent::Session(event)) => {
                        runtime.handle_session_event(GOOSE_GENERATION, *event).await
                    }
                    Ok(GooseRuntimeEvent::Closed { conversation_id }) => {
                        runtime.worktree_session_closed(&conversation_id, GOOSE_GENERATION);
                        runtime
                            .restore_provider_approvals(AskedBy::Goose, &conversation_id, vec![])
                            .await;
                        runtime
                            .sessions
                            .session_needs_opening_again(&conversation_id)
                            .await;
                    }
                    Ok(GooseRuntimeEvent::RecordChanged { conversation_id }) => {
                        let runtime = runtime.clone();
                        tokio::spawn(async move {
                            match runtime
                                .sessions
                                .refresh_latest_turns(GOOSE_GENERATION, &conversation_id)
                                .await
                            {
                                Ok(Some(snapshot)) => {
                                    let _ =
                                        runtime.signals.send(TaskRuntimeSignal::SessionChanged {
                                            thread_id: conversation_id,
                                            snapshot: Box::new(snapshot),
                                        });
                                }
                                Ok(None) => {}
                                Err(error) => {
                                    let _ = runtime.signals.send(
                                        TaskRuntimeSignal::SessionUnavailable {
                                            thread_id: conversation_id,
                                            message: error.to_string(),
                                        },
                                    );
                                }
                            }
                        });
                    }
                    Ok(GooseRuntimeEvent::Approval {
                        conversation_id,
                        request,
                    }) => {
                        runtime
                            .record_pending_approval(
                                &conversation_id,
                                *request,
                                now_ms(),
                                AskedBy::Goose,
                            )
                            .await
                    }
                    Ok(GooseRuntimeEvent::ApprovalEnded {
                        conversation_id,
                        approval_id,
                        outcome,
                    }) => {
                        runtime
                            .end_provider_approval(
                                AskedBy::Goose,
                                &conversation_id,
                                &approval_id,
                                outcome,
                            )
                            .await
                    }
                    Ok(GooseRuntimeEvent::Unreachable {
                        conversation_id,
                        message,
                    }) => {
                        runtime
                            .restore_provider_approvals(AskedBy::Goose, &conversation_id, vec![])
                            .await;
                        runtime.events.invalidate_continuity(&conversation_id);
                        runtime
                            .sessions
                            .session_needs_opening_again(&conversation_id)
                            .await;
                        runtime.lose_worktree_continuation(
                            &conversation_id,
                            GOOSE_GENERATION,
                            &message,
                        );
                        let _ = runtime.signals.send(TaskRuntimeSignal::SessionUnavailable {
                            thread_id: conversation_id,
                            message,
                        });
                    }
                    Err(broadcast::error::RecvError::Lagged(missed)) => {
                        eprintln!(
                            "Goose runtime missed {missed} observations; invalidating its Task subscriptions"
                        );
                        runtime.invalidate_goose_observations().await;
                    }
                    Err(broadcast::error::RecvError::Closed) => return,
                }
            }
        });
    }

    pub(in crate::app::tasks::runtime) fn take_up_goose(&self) {
        let runtime = self.clone();
        tokio::spawn(async move {
            let live = runtime.goose.live_conversations().await;
            runtime
                .resubscribe_surviving_tasks(TaskProvider::Goose, live)
                .await;
        });
    }

    async fn invalidate_goose_observations(&self) {
        let live = self.goose.live_conversations().await;
        for id in live {
            self.restore_provider_approvals(AskedBy::Goose, &id, vec![])
                .await;
            self.sessions.session_needs_opening_again(&id).await;
            let message = "Goose observations were interrupted; reopen this Task";
            self.lose_worktree_continuation(&id, GOOSE_GENERATION, message);
            let _ = self.signals.send(TaskRuntimeSignal::SessionUnavailable {
                thread_id: id,
                message: message.into(),
            });
        }
    }
}
