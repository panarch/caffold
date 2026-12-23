//! Current schedules follow the workspace. Run history is read per Bot on demand.
use super::TaskLiveSource;
use crate::app::tasks::schedules;
use futures_util::{Stream, stream};
use serde_json::{Value, json};

impl TaskLiveSource {
    pub(in crate::app) fn workspace_schedule_list(
        &self,
        workspace_id: String,
    ) -> impl Stream<Item = Value> + Send + use<> {
        let changes = self.list.events.bot_schedules.subscribe();
        let shutdown = self.list.shutdown.subscribe();
        let store = self.list.store.clone();
        stream::unfold(
            (store, workspace_id, changes, shutdown, None),
            |(store, id, mut changes, mut shutdown, previous)| async move {
                loop {
                    if previous.is_some() {
                        tokio::select! {
                            _ = shutdown.recv() => return None,
                            change = changes.changed() => change.ok()?,
                        }
                    }
                    let source = store.clone();
                    let workspace = id.clone();
                    let payload = tokio::task::spawn_blocking(move || {
                        schedules::workspace_snapshot(&source, &workspace)
                    })
                    .await
                    .ok()?
                    .ok()?;
                    if previous.as_ref() != Some(&payload) {
                        let event =
                            json!({"type":"workspace-schedule-list-snapshot","payload":payload});
                        return Some((event, (store, id, changes, shutdown, Some(payload))));
                    }
                }
            },
        )
    }
}
