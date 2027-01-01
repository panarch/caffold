mod bot_board;
mod bot_schedules;
mod bot_tasks;

use std::pin::Pin;
#[cfg(test)]
use std::sync::Arc;

use futures_util::{Stream, StreamExt, stream};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::{broadcast, watch};

use super::{
    TaskState,
    active_list::{
        ActiveTask, ActiveTaskComposerSettings, ActiveTaskRuntimeSnapshot, runs_in_managed_worktree,
    },
    bots,
    detail::{DetailContext, DetailLiveEvent, DetailLiveStream},
    lifecycle::ActiveTaskTopPlacement,
    presence::active_record,
    runtime::TaskRuntime,
    sync::TaskSync,
};
use crate::{
    agent::{Conversation, claude::ClaudeClient, grok::GrokClient},
    app::error::ApiError,
    task_store::{ManagedSection, TaskStore},
};

pub(in crate::app::tasks) type TaskListLiveStream =
    Pin<Box<dyn Stream<Item = TaskListLiveEvent> + Send>>;

/// One Task's detail events, ending with the refusal that says where the Task
/// went if it leaves the active list.
pub(in crate::app) type TaskDetailLiveStream =
    Pin<Box<dyn Stream<Item = Result<DetailLiveEvent, ApiError>> + Send>>;

/// The Task-owned live capabilities consumed by the application live gateway.
///
/// It exposes typed Task events without leaking route state or HTTP framing.
#[derive(Clone)]
pub(in crate::app) struct TaskLiveSource {
    list: TaskListLiveSource,
    detail: DetailContext,
}

impl TaskLiveSource {
    pub(super) fn new(state: &TaskState) -> Self {
        Self {
            list: TaskListLiveSource {
                runtime: state.task_runtime.clone(),
                sessions: state.task_sessions.clone(),
                sync: state.task_sync.clone(),
                events: state.task_list_events.clone(),
                store: state.task_store.clone(),
                claude: state.task_runtime.claude().clone(),
                grok: state.task_runtime.grok().clone(),
                shutdown: state.shutdown.clone(),
            },
            detail: state.detail.clone(),
        }
    }

    pub(in crate::app) async fn voice_chat(
        &self,
        id: Option<String>,
    ) -> impl Stream<Item = Value> + Send + use<> {
        self.list.runtime.calls.subscribe(id).await
    }

    pub(in crate::app) async fn task_list(&self) -> Result<TaskListLiveStream, ApiError> {
        self.list.stream().await
    }

    pub(in crate::app) fn bot_list(&self) -> impl Stream<Item = bots::BotListEvent> + Send + use<> {
        bots::bot_list(
            self.list.store.clone(),
            self.list.sessions.clone(),
            self.list.runtime.clone(),
            self.list.events.bots.subscribe(),
            self.list.sync.subscribe_updates(),
            self.list.shutdown.subscribe(),
        )
    }

    pub(in crate::app) async fn task_detail(
        &self,
        task_id: &str,
    ) -> Result<TaskDetailLiveStream, ApiError> {
        // Heard before the Task's record is read, so an archive or delete that
        // lands in between still ends the stream.
        let removals = self.list.events.removals.subscribe();
        let events = self.detail.stream(task_id).await?;
        Ok(detail_until_removed(
            events,
            removals,
            self.list.store.clone(),
            task_id.to_string(),
        ))
    }
}

/// A Task's detail events until the Task leaves the active list.
///
/// A removal of this Task, or a removal this receiver fell behind on, is the
/// cue to read where the Task is now: a Task restored in the meantime goes on
/// streaming, and any other ends the stream with the refusal its requests get.
/// Removals are heard before the Task's own events, so nothing it publishes
/// after leaving the list goes out first.
fn detail_until_removed(
    events: DetailLiveStream,
    removals: broadcast::Receiver<TaskListRemoval>,
    store: TaskStore,
    task_id: String,
) -> TaskDetailLiveStream {
    let stream = stream::unfold(
        Some((events, removals, store, task_id)),
        |watching| async move {
            let (mut events, mut removals, store, task_id) = watching?;
            loop {
                tokio::select! {
                    biased;
                    removal = removals.recv() => match removal {
                        Ok(removal) if removal.task_id != task_id => {}
                        Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {
                            if let Err(refusal) = active_record(&store, &task_id).await {
                                return Some((Err(refusal), None));
                            }
                        }
                        Err(broadcast::error::RecvError::Closed) => return None,
                    },
                    event = events.next() => {
                        let event = event?;
                        return Some((Ok(event), Some((events, removals, store, task_id))));
                    }
                }
            }
        },
    );
    Box::pin(stream)
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", content = "payload")]
pub(in crate::app) enum TaskListLiveEvent {
    #[serde(rename = "task-list-snapshot")]
    Snapshot(ActiveTaskRuntimeSnapshot),
    #[serde(rename = "task-removed")]
    Removed(TaskListRemoval),
    #[serde(rename = "task-updated")]
    Updated(Box<ActiveTask>),
    #[serde(rename = "task-placed-at-top")]
    Placed(Box<ActiveTaskPlacementUpdate>),
    #[serde(rename = "section-composer-settings")]
    SectionComposerSettings(Box<ActiveTaskSectionComposerSettingsUpdate>),
    #[serde(rename = "task-list-refresh")]
    Refresh,
    #[serde(rename = "task-sync")]
    Sync(Box<TaskListSync>),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct ActiveTaskPlacementUpdate {
    pub(super) task: ActiveTask,
    pub(super) placement: ActiveTaskTopPlacement,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct ActiveTaskSectionComposerSettingsUpdate {
    pub(super) section_id: String,
    pub(super) composer_settings: ActiveTaskComposerSettings,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct TaskListRemoval {
    #[serde(skip)]
    bot: bool,
    pub(super) task_id: String,
    pub(super) reason: &'static str,
}

#[derive(Debug, Clone)]
pub(super) enum TaskListUpdate {
    Task(Box<ActiveTask>),
    Placement(Box<ActiveTaskPlacementUpdate>),
    SectionComposerSettings(Box<ActiveTaskSectionComposerSettingsUpdate>),
    Refresh,
}

#[derive(Clone)]
pub(super) struct TaskListEvents {
    bots: watch::Sender<()>,
    board: broadcast::Sender<String>,
    bot_tasks: watch::Sender<()>,
    bot_schedules: watch::Sender<()>,
    removals: broadcast::Sender<TaskListRemoval>,
    updates: broadcast::Sender<TaskListUpdate>,
    #[cfg(test)]
    refresh_count: Arc<std::sync::atomic::AtomicUsize>,
}

impl TaskListEvents {
    pub(super) fn new() -> Self {
        let (removals, _) = broadcast::channel(64);
        let (updates, _) = broadcast::channel(64);
        Self {
            bots: watch::channel(()).0,
            board: broadcast::channel(64).0,
            bot_tasks: watch::channel(()).0,
            bot_schedules: watch::channel(()).0,
            removals,
            updates,
            #[cfg(test)]
            refresh_count: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
        }
    }

    pub(super) fn remove(&self, task_id: &str, reason: &'static str) {
        let _ = self.removals.send(TaskListRemoval {
            bot: false,
            task_id: task_id.to_string(),
            reason,
        });
    }

    pub(super) fn remove_bot(&self, task_id: &str) {
        let _ = self.removals.send(TaskListRemoval {
            bot: true,
            task_id: task_id.to_owned(),
            reason: "deleted",
        });
        self.refresh_bots();
    }

    pub(super) fn refresh_board(&self, workspace: String) {
        let _ = self.board.send(workspace);
    }

    pub(super) fn refresh_bot_schedules(&self) {
        self.bot_schedules.send_replace(());
    }

    pub(super) fn refresh_bots(&self) {
        // The workspace schedule list includes the owner's name and membership.
        self.refresh_bot_schedules();
        self.bots.send_replace(());
    }

    pub(super) fn refresh_bot_tasks(&self) {
        self.bot_tasks.send_replace(());
    }

    pub(super) fn update(&self, task: ActiveTask) {
        let _ = self.updates.send(TaskListUpdate::Task(Box::new(task)));
    }

    pub(super) fn place(&self, task: ActiveTask, placement: ActiveTaskTopPlacement) {
        let _ = self.updates.send(TaskListUpdate::Placement(Box::new(
            ActiveTaskPlacementUpdate { task, placement },
        )));
    }

    pub(super) fn section_composer_settings(&self, section: &ManagedSection) {
        let Some(settings) = section.last_composer_settings.as_ref() else {
            return;
        };
        let _ = self
            .updates
            .send(TaskListUpdate::SectionComposerSettings(Box::new(
                ActiveTaskSectionComposerSettingsUpdate {
                    section_id: section.section_id.clone(),
                    composer_settings: settings.into(),
                },
            )));
    }

    pub(super) fn refresh(&self) {
        #[cfg(test)]
        self.refresh_count
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let _ = self.updates.send(TaskListUpdate::Refresh);
    }

    #[cfg(test)]
    pub(super) fn refresh_count(&self) -> usize {
        self.refresh_count
            .load(std::sync::atomic::Ordering::Relaxed)
    }

    pub(super) fn subscribe(
        &self,
    ) -> (
        broadcast::Receiver<TaskListRemoval>,
        broadcast::Receiver<TaskListUpdate>,
    ) {
        (self.removals.subscribe(), self.updates.subscribe())
    }
}

#[derive(Clone)]
struct TaskListLiveSource {
    runtime: TaskRuntime,
    sessions: super::sessions::TaskSessions,
    sync: TaskSync<super::TaskDetailPublication>,
    events: TaskListEvents,
    store: TaskStore,
    claude: ClaudeClient,
    grok: GrokClient,
    shutdown: broadcast::Sender<()>,
}

impl TaskListLiveSource {
    async fn stream(&self) -> Result<TaskListLiveStream, ApiError> {
        let receivers = TaskListEventReceivers::subscribe(self);
        // The list answers from what each agent already has, the way Claude's
        // and Grok's watched sessions do: Codex's connection only when one is
        // usable now, never a check or a wait.
        let codex = self.runtime.usable_codex_connection().await;
        let projection = super::active_list::load_runtime_snapshot(
            self.store.clone(),
            &self.sessions,
            codex.as_ref(),
            &self.claude,
            &self.grok,
        )
        .await?;

        if let Some(connection) = &codex {
            for thread in projection.observed_threads {
                self.sessions
                    .observe_listed_thread_metadata(
                        connection.generation,
                        Conversation::from(&thread),
                    )
                    .await;
            }
        }

        Ok(task_list_event_stream(
            receivers,
            self.runtime.task_list_snapshot(projection.snapshot).await,
            self.store.clone(),
        ))
    }
}

struct TaskListEventReceivers {
    sync: broadcast::Receiver<super::TaskDetailPublication>,
    removals: broadcast::Receiver<TaskListRemoval>,
    updates: broadcast::Receiver<TaskListUpdate>,
    shutdown: broadcast::Receiver<()>,
}

impl TaskListEventReceivers {
    fn subscribe(source: &TaskListLiveSource) -> Self {
        let (removals, updates) = source.events.subscribe();
        Self {
            sync: source.sync.subscribe_updates(),
            removals,
            updates,
            shutdown: source.shutdown.subscribe(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct TaskListSync {
    task_id: String,
    revision: u64,
    task: Option<ActiveTask>,
}

impl TaskListSync {
    /// A Task Detail publication, whole or state alone, as the Active list
    /// reads it.
    async fn of(
        store: &TaskStore,
        publication: super::TaskDetailPublication,
    ) -> Result<Self, ApiError> {
        let task = match publication.task() {
            Some(task) => Some(ActiveTask::of(
                task,
                runs_in_managed_worktree(store, &task.task_id).await?,
            )),
            None => None,
        };
        Ok(Self {
            task_id: publication.task_id().to_string(),
            revision: publication.revision(),
            task,
        })
    }
}

/// The Task list's events, its complete snapshot first.
///
/// A receiver that falls behind has dropped publications it cannot name, and a
/// row that cannot be built leaves the list short in the same way. Either way
/// the stream ends rather than go on with a list that is no longer whole.
fn task_list_event_stream(
    receivers: TaskListEventReceivers,
    snapshot: ActiveTaskRuntimeSnapshot,
    store: TaskStore,
) -> TaskListLiveStream {
    let stream = stream::unfold(
        (Some(snapshot), receivers, store),
        |(mut snapshot, mut receivers, store)| async move {
            if let Some(initial_snapshot) = snapshot.take() {
                return Some((
                    TaskListLiveEvent::Snapshot(initial_snapshot),
                    (snapshot, receivers, store),
                ));
            }

            let event = loop {
                let event = tokio::select! {
                    _ = receivers.shutdown.recv() => return None,
                    message = receivers.removals.recv() => {
                        let removed = message.ok()?;
                        if removed.bot {
                            continue;
                        }
                        TaskListLiveEvent::Removed(removed)
                    },
                    message = receivers.updates.recv() => match message.ok()? {
                        TaskListUpdate::Task(task) => TaskListLiveEvent::Updated(task),
                        TaskListUpdate::Placement(update) => TaskListLiveEvent::Placed(update),
                        TaskListUpdate::SectionComposerSettings(update) => {
                            TaskListLiveEvent::SectionComposerSettings(update)
                        }
                        TaskListUpdate::Refresh => TaskListLiveEvent::Refresh,
                    },
                    message = receivers.sync.recv() => {
                        let publication = message.ok()?;
                        if let Some(task) = publication.task() {
                            if task.bot_id.is_some() {
                                continue;
                            }
                        } else if bots::is_bot(&store, publication.task_id()).await.ok()? {
                            continue;
                        }
                        let sync = TaskListSync::of(&store, publication).await.ok()?;
                        TaskListLiveEvent::Sync(Box::new(sync))
                    }
                };
                break event;
            };
            Some((event, (snapshot, receivers, store)))
        },
    );
    Box::pin(stream)
}

#[cfg(test)]
mod tests {
    use crate::agent;
    use futures_util::StreamExt;
    use serde_json::{Value as JsonValue, json};
    use uuid::Uuid;

    use std::{collections::BTreeSet, time::Duration};

    use super::*;
    use crate::agent::NORMAL_SPEED;
    use crate::task_store::{SectionComposerSettings, TaskProvider};
    use crate::{
        agent::{Conversation, codex::CodexThreadClient},
        app::tasks::{
            TaskDetailPublication, TaskDetailSync,
            detail::loading_detail,
            lifecycle::ActiveTaskSectionIdentity,
            projection::{resolve_conversation_cwd, task_record_from_conversation},
            test_support::{
                record_managed_worktree, task_state_with_agents, task_state_with_codex_client,
                task_thread_list, wait_for_mock_method,
            },
        },
        fs::RootedFs,
        task_store::{ComposerSettings, ManagedSection, ManagedTask, ManagedWorktreeState, RunBy},
    };

    /// Everything an Active list row says, and nothing Task Detail reads.
    const ACTIVE_LIST_ROW_KEYS: [&str; 9] = [
        "backgroundWork",
        "lastCompletedMs",
        "recencyMs",
        "taskId",
        "threadStatus",
        "title",
        "unseen",
        "updatedMs",
        "worktree",
    ];

    fn row_keys(row: &JsonValue) -> BTreeSet<&str> {
        row.as_object()
            .expect("a list row is an object")
            .keys()
            .map(String::as_str)
            .collect()
    }

    /// The list's next event, which is already queued when this is asked.
    async fn queued_event(stream: &mut TaskListLiveStream) -> Option<TaskListLiveEvent> {
        tokio::time::timeout(Duration::from_millis(100), stream.next())
            .await
            .expect("the Task list answers from what is already queued")
    }

    fn store_with_active(thread_ids: &[&str]) -> TaskStore {
        let store = TaskStore::memory().unwrap();
        for thread_id in thread_ids {
            store
                .claim(
                    ManagedTask::new(*thread_id, RunBy::Codex, Some(1), None, None),
                    1,
                )
                .unwrap();
        }
        store
    }

    fn removal(thread_id: &str, reason: &'static str) -> TaskListRemoval {
        TaskListRemoval {
            bot: false,
            task_id: thread_id.to_string(),
            reason,
        }
    }

    /// The detail stream's next item, which is already decided when this is
    /// asked.
    async fn decided(
        stream: &mut TaskDetailLiveStream,
    ) -> Option<Result<DetailLiveEvent, ApiError>> {
        tokio::time::timeout(Duration::from_millis(100), stream.next())
            .await
            .expect("the detail stream answers from what is already sent")
    }

    #[tokio::test(start_paused = true)]
    async fn a_detail_stream_ends_with_task_archived_when_its_task_is_archived() {
        let store = store_with_active(&["thread-watched", "thread-other"]);
        let (removals, receiver) = broadcast::channel(8);
        let mut stream = detail_until_removed(
            Box::pin(stream::pending()),
            receiver,
            store.clone(),
            "thread-watched".to_string(),
        );

        store.archive("thread-other", 2).unwrap().unwrap();
        removals.send(removal("thread-other", "archived")).unwrap();
        store.archive("thread-watched", 3).unwrap().unwrap();
        removals
            .send(removal("thread-watched", "archived"))
            .unwrap();

        assert!(matches!(
            decided(&mut stream).await,
            Some(Err(ApiError::Conflict {
                code: "task_archived",
                ..
            }))
        ));
        assert!(decided(&mut stream).await.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_detail_stream_ends_with_task_not_found_when_its_task_is_deleted() {
        let store = store_with_active(&["thread-watched"]);
        let (removals, receiver) = broadcast::channel(8);
        let mut stream = detail_until_removed(
            Box::pin(stream::pending()),
            receiver,
            store.clone(),
            "thread-watched".to_string(),
        );

        store.archive("thread-watched", 2).unwrap().unwrap();
        assert!(store.delete_archived("thread-watched").unwrap());
        removals.send(removal("thread-watched", "deleted")).unwrap();

        assert!(matches!(
            decided(&mut stream).await,
            Some(Err(ApiError::NotFound {
                code: "task_not_found",
                ..
            }))
        ));
    }

    #[tokio::test(start_paused = true)]
    async fn deleting_a_bot_ends_its_detail_even_without_a_list_subscriber() {
        let store = TaskStore::memory().unwrap();
        let bot_id = Uuid::now_v7().to_string();
        let task = ManagedTask::new("conversation", RunBy::Codex, None, None, None);
        store
            .transaction(|t| {
                t.insert_managed_task(&task)?;
                t.insert_bot(&bot_id, "conversation")
            })
            .unwrap();
        let events = TaskListEvents::new();
        let mut detail = detail_until_removed(
            Box::pin(stream::pending()),
            events.removals.subscribe(),
            store.clone(),
            "conversation".into(),
        );

        store
            .transaction(|t| {
                assert!(t.delete_bot(&bot_id)?);
                assert!(t.delete_active_managed_task("conversation")?);
                Ok(())
            })
            .unwrap();
        events.remove_bot("conversation");

        assert!(matches!(
            decided(&mut detail).await,
            Some(Err(ApiError::NotFound {
                code: "task_not_found",
                ..
            }))
        ));
        assert!(decided(&mut detail).await.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_detail_stream_goes_on_when_its_task_is_active_again_by_the_time_it_looks() {
        let store = store_with_active(&["thread-watched"]);
        let (removals, receiver) = broadcast::channel(8);
        let published = DetailLiveEvent::Sync(Box::new(TaskDetailSync {
            task_id: "thread-watched".to_string(),
            revision: 4,
            detail: loading_detail("thread-watched", 4, None),
            reason: "app-server-notification",
            error: None,
        }));
        let mut stream = detail_until_removed(
            Box::pin(stream::iter([published]).chain(stream::pending())),
            receiver,
            store.clone(),
            "thread-watched".to_string(),
        );

        // Archived and restored before the stream reads the removal, which it
        // hears ahead of the event already waiting.
        store.archive("thread-watched", 2).unwrap().unwrap();
        store.restore("thread-watched").unwrap().unwrap();
        removals
            .send(removal("thread-watched", "archived"))
            .unwrap();

        assert!(matches!(
            decided(&mut stream).await,
            Some(Ok(DetailLiveEvent::Sync(_)))
        ));
    }

    #[tokio::test(start_paused = true)]
    async fn a_detail_stream_that_missed_removals_reads_where_its_task_is() {
        let store = store_with_active(&["thread-watched"]);
        let (removals, receiver) = broadcast::channel(1);
        let mut stream = detail_until_removed(
            Box::pin(stream::pending()),
            receiver,
            store.clone(),
            "thread-watched".to_string(),
        );

        store.archive("thread-watched", 2).unwrap().unwrap();
        for other in ["thread-a", "thread-b", "thread-c"] {
            removals.send(removal(other, "deleted")).unwrap();
        }

        assert!(matches!(
            decided(&mut stream).await,
            Some(Err(ApiError::Conflict {
                code: "task_archived",
                ..
            }))
        ));
    }

    #[tokio::test]
    async fn a_detail_stream_ends_when_removals_stop_at_shutdown() {
        let store = store_with_active(&["thread-watched"]);
        let (removals, receiver) = broadcast::channel(8);
        let mut stream = detail_until_removed(
            Box::pin(stream::pending()),
            receiver,
            store,
            "thread-watched".to_string(),
        );

        drop(removals);

        assert!(decided(&mut stream).await.is_none());
    }

    #[tokio::test]
    async fn a_detail_stream_for_an_archived_task_is_refused_when_it_opens() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new("thread-archived", RunBy::Codex, Some(1), None, None),
                1,
            )
            .unwrap();
        state
            .task_store
            .archive("thread-archived", 2)
            .unwrap()
            .unwrap();

        let refused = TaskLiveSource::new(&state)
            .task_detail("thread-archived")
            .await;

        assert!(matches!(
            refused,
            Err(ApiError::Conflict {
                code: "task_archived",
                ..
            })
        ));
        assert!(client.mock_requests().await.is_empty());
    }

    #[tokio::test]
    async fn task_list_snapshot_rows_carry_list_values_and_the_managed_worktree_mark() {
        let root = tempfile::tempdir().unwrap();
        let isolated_id = "thread-list-isolated";
        let plain_id = "thread-list-plain";
        let isolated = task_thread_list(isolated_id, root.path())["data"][0].clone();
        let plain = task_thread_list(plain_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(vec![agent::codex::MockCodexResponse::ok(
            "thread/list",
            json!({
                "data": [isolated, plain],
                "nextCursor": null,
                "backwardsCursor": null,
            }),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        claim_cached_active(&state, isolated_id, "Isolated", 7, "section-marks", "");
        claim_cached_active(&state, plain_id, "Plain", 8, "section-marks", "");
        record_managed_worktree(&state.task_store, isolated_id, ManagedWorktreeState::Ready);
        state.task_runtime.spawn_test_bridge(client.clone(), 1);

        let mut events = TaskLiveSource::new(&state).task_list().await.unwrap();
        let snapshot = tokio::time::timeout(Duration::from_millis(50), events.next())
            .await
            .expect("the Task list sends its snapshot")
            .expect("the Task list remains open");

        let snapshot = serde_json::to_value(snapshot).unwrap();
        assert_eq!(snapshot["type"], "task-list-snapshot");
        let rows = snapshot["payload"]["tasks"].as_array().unwrap();
        let row = |thread_id: &str| {
            rows.iter()
                .find(|row| row["taskId"] == thread_id)
                .unwrap_or_else(|| panic!("{thread_id} is a row"))
        };
        assert_eq!(row(isolated_id)["worktree"], true);
        assert_eq!(row(plain_id)["worktree"], false);
        assert_eq!(
            row_keys(row(isolated_id)),
            BTreeSet::from(ACTIVE_LIST_ROW_KEYS)
        );
    }

    #[tokio::test]
    async fn a_detail_publication_reaches_the_list_as_a_row_marked_by_its_record() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-list-sync-isolated";
        let store = TaskStore::memory().unwrap();
        record_managed_worktree(&store, thread_id, ManagedWorktreeState::Ready);
        let thread: agent::codex::CodexThread =
            serde_json::from_value(task_thread_list(thread_id, root.path())["data"][0].clone())
                .expect("the fixture decodes as a Codex thread");
        let mut detail = loading_detail(thread_id, 3, None);
        detail.task = Some(task_record_from_conversation(
            &Conversation::from(&thread),
            &[],
            None,
        ));

        let sync = TaskListSync::of(
            &store,
            TaskDetailPublication::Sync(Box::new(TaskDetailSync {
                task_id: thread_id.to_string(),
                revision: 3,
                detail,
                reason: "app-server-notification",
                error: None,
            })),
        )
        .await
        .unwrap();

        let sync = serde_json::to_value(sync).unwrap();
        assert_eq!(sync["taskId"], thread_id);
        assert_eq!(sync["revision"], 3);
        assert_eq!(sync["task"]["worktree"], true);
        assert_eq!(
            row_keys(&sync["task"]),
            BTreeSet::from(ACTIVE_LIST_ROW_KEYS)
        );
    }

    #[tokio::test]
    async fn a_task_list_that_falls_behind_ends_instead_of_skipping_what_it_missed() {
        let events = TaskListEvents::new();
        let (removals, updates) = events.subscribe();
        let sync = TaskSync::new();
        let (_shutdown, shutdown) = broadcast::channel(1);
        let mut stream = task_list_event_stream(
            TaskListEventReceivers {
                sync: sync.subscribe_updates(),
                removals,
                updates,
                shutdown,
            },
            ActiveTaskRuntimeSnapshot { tasks: Vec::new() },
            TaskStore::memory().unwrap(),
        );

        // One more update than the list's queue holds.
        for _ in 0..=64 {
            events.refresh();
        }

        let snapshot = serde_json::to_value(queued_event(&mut stream).await.unwrap()).unwrap();
        assert_eq!(snapshot["type"], "task-list-snapshot");
        assert!(
            queued_event(&mut stream).await.is_none(),
            "a list that dropped updates it cannot name must not carry on"
        );
    }

    #[tokio::test]
    async fn the_task_list_carries_its_updates_in_order_after_its_snapshot() {
        let events = TaskListEvents::new();
        let (removals, updates) = events.subscribe();
        let sync = TaskSync::new();
        let (_shutdown, shutdown) = broadcast::channel(1);
        let mut stream = task_list_event_stream(
            TaskListEventReceivers {
                sync: sync.subscribe_updates(),
                removals,
                updates,
                shutdown,
            },
            ActiveTaskRuntimeSnapshot { tasks: Vec::new() },
            TaskStore::memory().unwrap(),
        );

        let placed = ManagedTask::new("thread-placed", RunBy::Codex, Some(1), None, None);
        events.place(
            ActiveTask::stored(&placed, false),
            ActiveTaskTopPlacement {
                section: ActiveTaskSectionIdentity {
                    id: "section-placed".to_string(),
                    name: "Workspace/placed".to_string(),
                    repository: false,
                },
                before_section_id: None,
                before_task_id: None,
            },
        );
        events.section_composer_settings(&ManagedSection {
            section_id: "section-placed".to_string(),
            logical_path: "Workspace/placed".to_string(),
            position: 0,
            last_composer_settings: Some(SectionComposerSettings {
                provider: TaskProvider::Codex,
                settings: ComposerSettings {
                    model: Some("gpt-section".to_string()),
                    reasoning_effort: None,
                    speed: NORMAL_SPEED.to_string(),
                    permission_mode: None,
                },
            }),
        });
        events.refresh();

        let mut types = Vec::new();
        for _ in 0..4 {
            let event = serde_json::to_value(queued_event(&mut stream).await.unwrap()).unwrap();
            types.push(event["type"].as_str().unwrap().to_string());
        }
        assert_eq!(
            types,
            [
                "task-list-snapshot",
                "task-placed-at-top",
                "section-composer-settings",
                "task-list-refresh",
            ]
        );
    }

    #[tokio::test]
    async fn a_detail_publication_without_a_task_reaches_the_list_without_a_row() {
        let thread_id = "thread-list-sync-loading";

        let sync = TaskListSync::of(
            &TaskStore::memory().unwrap(),
            TaskDetailPublication::Sync(Box::new(TaskDetailSync {
                task_id: thread_id.to_string(),
                revision: 2,
                detail: loading_detail(thread_id, 2, None),
                reason: "app-server-notification",
                error: None,
            })),
        )
        .await
        .unwrap();

        let sync = serde_json::to_value(sync).unwrap();
        assert_eq!(sync["taskId"], thread_id);
        assert_eq!(sync["task"], JsonValue::Null);
    }

    #[tokio::test]
    async fn task_list_events_serialize_targeted_section_composer_settings() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        let (_, mut updates) = state.task_list_events.subscribe();

        state
            .task_list_events
            .section_composer_settings(&ManagedSection {
                section_id: "section-settings".to_string(),
                logical_path: "Workspace/settings".to_string(),
                position: 0,
                last_composer_settings: Some(SectionComposerSettings {
                    provider: TaskProvider::Claude,
                    settings: ComposerSettings {
                        model: Some("opus".to_string()),
                        reasoning_effort: Some("xhigh".to_string()),
                        speed: "fast".to_string(),
                        permission_mode: None,
                    },
                }),
            });

        let TaskListUpdate::SectionComposerSettings(update) = updates.recv().await.unwrap() else {
            panic!("expected targeted Section composer settings update");
        };
        let event = serde_json::to_value(TaskListLiveEvent::SectionComposerSettings(update))
            .expect("Task List event JSON");
        assert_eq!(
            event,
            json!({
                "type": "section-composer-settings",
                "payload": {
                    "sectionId": "section-settings",
                    "composerSettings": {
                        "provider": "claude",
                        "model": "opus",
                        "effort": "xhigh",
                        "speed": "fast",
                    },
                },
            })
        );
        assert_eq!(state.task_list_events.refresh_count(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn task_list_live_source_pages_global_threads_and_sends_one_managed_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let first_id = "thread-list-stream-first";
        let second_id = "thread-list-stream-second";
        let mut first = task_thread_list(first_id, root.path())["data"][0].clone();
        first["name"] = json!("Stale list name");
        first["status"] = json!({ "type": "active", "activeFlags": [] });
        let mut second = task_thread_list(second_id, root.path())["data"][0].clone();
        second["name"] = json!("Another stale list name");
        let unmanaged = task_thread_list("unmanaged-thread", root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(vec![
            agent::codex::MockCodexResponse::ok_for(
                "thread/list",
                json!({
                    "limit": 100,
                    "sortKey": "recency_at",
                    "sortDirection": "desc",
                    "archived": false,
                    "useStateDbOnly": true,
                }),
                json!({
                    "data": [unmanaged, first],
                    "nextCursor": "page-2",
                    "backwardsCursor": null,
                }),
            ),
            agent::codex::MockCodexResponse::ok_for(
                "thread/list",
                json!({
                    "cursor": "page-2",
                    "limit": 100,
                    "sortKey": "recency_at",
                    "sortDirection": "desc",
                    "archived": false,
                    "useStateDbOnly": true,
                }),
                json!({
                    "data": [second],
                    "nextCursor": null,
                    "backwardsCursor": null,
                }),
            ),
        ]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        claim_cached_active(
            &state,
            first_id,
            "Persisted first name",
            7,
            "section-list-stream-bootstrap",
            "",
        );
        claim_cached_active(
            &state,
            second_id,
            "Persisted second name",
            8,
            "section-list-stream-bootstrap",
            "",
        );
        claim_cached_active(
            &state,
            "managed-but-missing",
            "Keep cached when absent",
            9,
            "section-list-stream-bootstrap",
            "",
        );
        let before = cached_projection_rows(&state);
        state.task_runtime.spawn_test_bridge(client.clone(), 1);

        let mut events = TaskLiveSource::new(&state).task_list().await.unwrap();
        let snapshot = tokio::time::timeout(Duration::from_millis(50), events.next())
            .await
            .expect("Task List live source replays the current runtime snapshot")
            .expect("Task List live source remains open");

        let snapshot = serde_json::to_value(snapshot).unwrap();
        assert_eq!(snapshot["type"], "task-list-snapshot");
        let payload = &snapshot["payload"];
        assert_eq!(payload["tasks"].as_array().unwrap().len(), 2);
        assert_eq!(payload["tasks"][0]["taskId"], first_id);
        assert_eq!(payload["tasks"][0]["title"], "Persisted first name");
        assert_eq!(payload["tasks"][0]["threadStatus"]["type"], "active");
        assert_eq!(payload["tasks"][1]["taskId"], second_id);
        assert_eq!(payload["tasks"][1]["title"], "Persisted second name");
        assert!(!snapshot.to_string().contains("unmanaged-thread"));
        assert!(!snapshot.to_string().contains("managed-but-missing"));

        client.mock_publish_event(agent::codex::CodexRuntimeEvent::Notification(
            agent::codex::CodexNotification::ThreadStatusChanged {
                thread_id: first_id.to_string(),
                status: agent::codex::ThreadStatus::Idle,
            },
        ));
        let sync = tokio::time::timeout(Duration::from_millis(100), events.next())
            .await
            .expect("tracked global Thread publishes later status changes")
            .expect("Task List live source remains open");
        let sync = serde_json::to_value(sync).unwrap();
        assert_eq!(sync["type"], "task-sync");
        let payload = &sync["payload"];
        assert_eq!(payload["taskId"], first_id);
        assert!(payload["revision"].as_u64().is_some());
        assert_eq!(payload["task"]["title"], "Persisted first name");
        assert_eq!(payload["task"]["threadStatus"]["type"], "idle");
        assert_eq!(payload.as_object().unwrap().len(), 3);
        assert!(payload.get("detail").is_none());
        assert!(payload.get("reason").is_none());
        assert!(
            tokio::time::timeout(Duration::from_millis(20), events.next())
                .await
                .is_err(),
            "one complete snapshot must replace per-Task bootstrap frames"
        );
        assert_eq!(
            client
                .mock_requests()
                .await
                .into_iter()
                .map(|(method, params)| (method, params.get("cursor").cloned()))
                .collect::<Vec<_>>(),
            [
                ("thread/list".to_string(), None),
                ("thread/list".to_string(), Some(json!("page-2"))),
            ]
        );
        assert_eq!(cached_projection_rows(&state), before);
    }

    #[tokio::test]
    async fn task_list_leaves_codex_rows_out_of_incomplete_pagination_without_cache_mutation() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-list-repeated-cursor";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(vec![
            agent::codex::MockCodexResponse::ok(
                "thread/list",
                json!({
                    "data": [thread],
                    "nextCursor": "repeated",
                    "backwardsCursor": null,
                }),
            ),
            agent::codex::MockCodexResponse::ok(
                "thread/list",
                json!({
                    "data": [],
                    "nextCursor": "repeated",
                    "backwardsCursor": null,
                }),
            ),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;
        claim_cached_active(
            &state,
            thread_id,
            "Persisted name",
            7,
            "section-repeated-cursor",
            "",
        );
        let before = cached_projection_rows(&state);

        let mut events = TaskLiveSource::new(&state)
            .task_list()
            .await
            .expect("a Codex list that does not end costs its rows, not the Task list");

        assert_snapshot_without_rows(&mut events).await;
        assert_eq!(cached_projection_rows(&state), before);
    }

    #[tokio::test]
    async fn the_task_list_opens_while_codex_readiness_blocks() {
        // Claude and Grok Tasks never consult Codex readiness, and the browser
        // holds New Task back while this list is down.
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        claim_cached_active(
            &state,
            "thread-held-codex",
            "Persisted name",
            7,
            "section-held-codex",
            "",
        );
        state.task_runtime.hold_codex_readiness_for_tests().await;
        let _status_check = state.task_runtime.hold_codex_status_check().await;

        let mut events = tokio::time::timeout(
            Duration::from_secs(1),
            TaskLiveSource::new(&state).task_list(),
        )
        .await
        .expect("the Task list does not wait for a Codex check in flight")
        .expect("the Task list opens while Codex is held");

        assert_snapshot_without_rows(&mut events).await;
    }

    #[tokio::test]
    async fn a_task_list_without_codex_tasks_does_not_ask_codex() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(Vec::new());
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        state
            .task_store
            .claim(
                ManagedTask::new(
                    "claude-only",
                    RunBy::Claude {
                        cwd: root.path().display().to_string(),
                        config_dir: None,
                    },
                    Some(1_000),
                    None,
                    None,
                ),
                1_000,
            )
            .unwrap();

        let mut events = TaskLiveSource::new(&state)
            .task_list()
            .await
            .expect("the Task list opens");

        assert!(matches!(
            queued_event(&mut events).await,
            Some(TaskListLiveEvent::Snapshot(_))
        ));
        assert!(
            client.mock_requests().await.is_empty(),
            "a list with no Codex Task asks Codex nothing"
        );
    }

    #[tokio::test]
    async fn a_task_list_opened_without_codex_still_carries_a_claude_session_change() {
        // The driver that turns every agent's session changes into the
        // publications this list carries runs from server start, not from any
        // agent's connection.
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().display().to_string();
        let thread_id = "claude-while-codex-is-held";
        let (state, runner) = task_state_with_agents(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;
        state.task_runtime.watch_claude();
        state
            .task_runtime
            .claude()
            .open_conversation(thread_id, &cwd, None, &Default::default())
            .await
            .expect("the conversation opens");
        state
            .task_store
            .claim(
                ManagedTask::new(
                    thread_id,
                    RunBy::Claude {
                        cwd: cwd.clone(),
                        config_dir: None,
                    },
                    Some(1_000),
                    None,
                    None,
                ),
                1_000,
            )
            .unwrap();
        let agent = state
            .task_runtime
            .task_agent(thread_id)
            .await
            .expect("the Claude Task has its agent");
        let _viewer = state
            .task_sessions
            .acquire_viewer(&agent.driver(), agent.generation(), thread_id)
            .await
            .expect("the Claude Task is subscribed");

        state.task_runtime.hold_codex_readiness_for_tests().await;
        let mut events = TaskLiveSource::new(&state)
            .task_list()
            .await
            .expect("the Task list opens while Codex is held");
        assert!(matches!(
            queued_event(&mut events).await,
            Some(TaskListLiveEvent::Snapshot(_))
        ));

        runner
            .say(
                thread_id,
                json!({
                    "type": "system",
                    "subtype": "session_state_changed",
                    "state": "running",
                    "session_id": thread_id,
                }),
            )
            .await;

        let sync = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if let TaskListLiveEvent::Sync(sync) =
                    events.next().await.expect("the Task list stays open")
                    && sync.task_id == thread_id
                {
                    return sync;
                }
            }
        })
        .await
        .expect("the Claude session change reaches the list");
        assert!(sync.task.is_some());
    }

    /// The list's first event is its snapshot, and no agent answered for a row.
    async fn assert_snapshot_without_rows(events: &mut TaskListLiveStream) {
        match queued_event(events).await {
            Some(TaskListLiveEvent::Snapshot(snapshot)) => assert!(
                snapshot.tasks.is_empty(),
                "the Codex Task keeps its stored row: {:?}",
                snapshot.tasks
            ),
            other => panic!("the Task list opens with its snapshot: {other:?}"),
        }
    }

    #[tokio::test]
    async fn task_list_live_source_queues_updates_while_building_its_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let thread_id = "thread-list-snapshot-race";
        let thread = task_thread_list(thread_id, root.path())["data"][0].clone();
        let client = CodexThreadClient::mock(vec![agent::codex::MockCodexResponse::delayed_ok(
            "thread/list",
            json!({
                "data": [thread.clone()],
                "nextCursor": null,
                "backwardsCursor": null,
            }),
            Duration::from_millis(50),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        claim_cached_active(
            &state,
            thread_id,
            "Persisted name",
            7,
            "section-snapshot-race",
            "",
        );

        let stream_state = state.clone();
        let stream_task = tokio::spawn(async move {
            TaskLiveSource::new(&stream_state)
                .task_list()
                .await
                .expect("Task List live source opens")
        });
        wait_for_mock_method(&client, "thread/list").await;
        let thread: agent::codex::CodexThread =
            serde_json::from_value(thread).expect("the fixture decodes as a Codex thread");
        let conversation = Conversation::from(&thread);
        let resolved = resolve_conversation_cwd(&state.fs, &conversation);
        let mut queued = task_record_from_conversation(&conversation, &[], resolved.as_ref());
        queued.title = "Queued after subscription".to_string();
        state
            .task_list_events
            .update(ActiveTask::of(&queued, false));

        let mut events = stream_task.await.unwrap();
        let mut received = Vec::new();
        for _ in 0..2 {
            received.push(
                tokio::time::timeout(Duration::from_millis(100), events.next())
                    .await
                    .expect("expected live event")
                    .expect("Task List live source remains open"),
            );
        }

        let snapshot = serde_json::to_value(&received[0]).unwrap();
        assert_eq!(snapshot["type"], "task-list-snapshot");
        let queued = serde_json::to_value(&received[1]).unwrap();
        assert_eq!(queued["type"], "task-updated");
        assert_eq!(queued["payload"]["title"], "Queued after subscription");
    }

    fn claim_cached_active(
        state: &TaskState,
        thread_id: &str,
        display_name: &str,
        recency_ms: u64,
        section_id: &str,
        logical_path: &str,
    ) {
        state
            .task_store
            .transaction(|tables| {
                let section = ManagedSection {
                    section_id: section_id.to_string(),
                    logical_path: logical_path.to_string(),
                    position: 0,
                    last_composer_settings: None,
                };
                tables.upsert_managed_section(&section)?;
                tables.claim_managed_task_at_top(
                    ManagedTask::new(thread_id, RunBy::Codex, Some(recency_ms), None, None),
                    display_name,
                    &section.section_id,
                    recency_ms,
                )
            })
            .unwrap();
    }

    fn cached_projection_rows(state: &TaskState) -> (Vec<ManagedSection>, Vec<ManagedTask>) {
        state
            .task_store
            .read(|tables| Ok((tables.managed_sections()?, tables.active_managed_tasks()?)))
            .unwrap()
    }
}
