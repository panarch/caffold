use serde::Serialize;
use std::collections::HashMap;

use super::{internal, registered};
use crate::{
    agent::ThreadStatus,
    app::{
        error::ApiError,
        tasks::{
            runtime::TaskRuntime,
            sessions::{SessionLifecycle, TaskSessions},
        },
    },
    task_store::TaskStore,
};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct WorkspaceRow {
    pub(in crate::app::tasks) workspace_id: String,
    name: String,
    pub(in crate::app::tasks) bots: Vec<ActiveBot>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct ActiveBot {
    workspace_id: String,
    pub(in crate::app::tasks) bot_id: String,
    pub(in crate::app::tasks) task_id: String,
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
    runtime: &TaskRuntime,
) -> Result<Vec<WorkspaceRow>, ApiError> {
    let store = store.clone();
    let (spaces, rows) =
        tokio::task::spawn_blocking(move || store.read(|t| Ok((t.workspaces()?, registered(t)?))))
            .await
            .map_err(internal)?
            .map_err(internal)?;

    let mut result = spaces
        .into_iter()
        .map(|w| WorkspaceRow {
            workspace_id: w.workspace_id,
            name: w.name,
            bots: vec![],
        })
        .collect::<Vec<_>>();

    let index = result
        .iter()
        .enumerate()
        .map(|(i, w)| (w.workspace_id.clone(), i))
        .collect::<HashMap<_, _>>();

    for (bot, row) in rows {
        let live = sessions
            .snapshot(&row.task_id)
            .await
            .filter(|s| s.lifecycle == SessionLifecycle::Subscribed)
            .and_then(|s| s.conversation);

        let thread_status = match &live {
            Some(c) => runtime.task_status(&row.task_id, c.status.clone()).await,
            None => ThreadStatus::NotLoaded,
        };

        let unseen = row.unseen();

        let i = index
            .get(&bot.workspace_id)
            .ok_or_else(|| internal("Missing workspace"))?;

        result[*i].bots.push(ActiveBot {
            workspace_id: bot.workspace_id,
            bot_id: bot.bot_id,
            task_id: row.task_id,
            title: row.display_name,
            thread_status,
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
