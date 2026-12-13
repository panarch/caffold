use serde::Serialize;

use super::{internal, registered};
use crate::{
    agent::ThreadStatus,
    app::{
        error::ApiError,
        tasks::sessions::{SessionLifecycle, TaskSessions},
    },
    task_store::TaskStore,
};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct ActiveBot {
    pub(in crate::app::tasks) bot_id: String,
    pub(in crate::app::tasks) thread_id: String,
    title: String,
    thread_status: ThreadStatus,
    background_work: bool,
    unseen: bool,
    last_completed_ms: Option<u64>,
    updated_ms: u64,
}

/// Both the initial HTTP read and the live stream use the stored order.
/// Only a subscribed conversation supplies current native status.
pub(in crate::app::tasks) async fn snapshot(
    store: &TaskStore,
    sessions: &TaskSessions,
) -> Result<Vec<ActiveBot>, ApiError> {
    let store = store.clone();
    let rows = tokio::task::spawn_blocking(move || store.read(registered))
        .await
        .map_err(internal)?
        .map_err(internal)?;
    let mut result = Vec::with_capacity(rows.len());
    for (bot_id, row) in rows {
        let live = sessions
            .snapshot(&row.task_id)
            .await
            .filter(|s| s.lifecycle == SessionLifecycle::Subscribed)
            .and_then(|s| s.conversation);
        let unseen = row.unseen();
        result.push(ActiveBot {
            bot_id,
            thread_id: row.task_id,
            title: row.display_name,
            thread_status: live
                .as_ref()
                .map_or(ThreadStatus::NotLoaded, |c| c.status.clone()),
            background_work: live.as_ref().is_some_and(|c| c.background_work.is_active()),
            unseen,
            last_completed_ms: row.last_completed_at_ms,
            updated_ms: live.map_or_else(
                || row.last_observed_recency_ms.unwrap_or(row.claimed_at_ms),
                |c| c.updated_at_ms,
            ),
        });
    }
    Ok(result)
}
