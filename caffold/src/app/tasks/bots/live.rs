use futures_util::{Stream, stream};
use serde::Serialize;
use tokio::sync::{broadcast, watch};

use super::{ActiveBot, snapshot};
use crate::{
    app::tasks::{TaskDetailPublication, sessions::TaskSessions},
    task_store::TaskStore,
};

#[derive(Serialize)]
#[serde(tag = "type", content = "payload")]
pub(in crate::app) enum BotListEvent {
    #[serde(rename = "bot-list-snapshot")]
    Snapshot(Vec<ActiveBot>),
}

/// Subscribe before reading. Order and membership come from the store, so
/// consecutive invalidations can coalesce without losing a list edit.
pub(in crate::app::tasks) fn bot_list(
    store: TaskStore,
    sessions: TaskSessions,
    changes: watch::Receiver<()>,
    publications: broadcast::Receiver<TaskDetailPublication>,
    shutdown: broadcast::Receiver<()>,
) -> impl Stream<Item = BotListEvent> + Send {
    stream::unfold(
        (None::<Vec<ActiveBot>>, changes, publications, shutdown),
        move |(mut previous, mut changes, mut publications, mut shutdown)| {
            let store = store.clone();
            let sessions = sessions.clone();
            async move {
                loop {
                    if let Some(rows) = previous.as_ref() {
                        tokio::select! {
                            _ = shutdown.recv() => return None,
                            changed = changes.changed() => changed.ok()?,
                            event = publications.recv() => {
                                let publication = event.ok()?;
                                if !rows.iter().any(|row| row.thread_id == publication.thread_id()) {
                                    continue;
                                }
                            }
                        }
                    }
                    let rows = snapshot(&store, &sessions).await.ok()?;
                    if previous.as_ref() == Some(&rows) {
                        continue;
                    }
                    previous = Some(rows.clone());
                    return Some((
                        BotListEvent::Snapshot(rows),
                        (previous, changes, publications, shutdown),
                    ));
                }
            }
        },
    )
}
