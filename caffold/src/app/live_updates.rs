use std::{
    collections::{HashMap, HashSet},
    convert::Infallible,
    str::FromStr,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    Extension, Json, Router,
    body::{Body, Bytes},
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header, uri::Authority},
    response::Response,
    routing::{get, put},
};
use futures_util::{Stream, StreamExt, stream};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::{
    sync::{broadcast, mpsc},
    task::JoinHandle,
};
use url::Url;
use uuid::Uuid;

use super::{
    auth::VerifiedDevice, error::ApiError, tasks::TaskLiveSource, user_agent::browser_name,
};
use crate::server_settings::DisplayLocaleReceiver;
use crate::watch::{WatchChange, WatchHub, WatchMessage, WatchReady};

pub(in crate::app) fn router(
    task_source: TaskLiveSource,
    watch_hub: WatchHub,
    locale: DisplayLocaleReceiver,
    shutdown: broadcast::Sender<()>,
) -> Router {
    let state = LiveUpdatesState {
        task_source,
        watch_hub,
        locale,
        shutdown,
        sessions: Arc::new(Mutex::new(HashMap::new())),
    };
    Router::new()
        .route("/api/live", get(live_stream))
        .route(
            "/api/live/{connection_id}/subscriptions",
            put(update_subscriptions),
        )
        .with_state(state)
}

const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
/// The most of one channel message a single SSE event carries. EventSource
/// hands over only whole events, so a larger message goes out in parts that a
/// browser on a slow link sees arriving.
const MESSAGE_PART_BYTES: usize = 32 * 1024;
const CHANNEL_QUEUE_CAPACITY: usize = 16;
const CONTROL_QUEUE_CAPACITY: usize = 8;
const MAX_WATCH_SUBSCRIPTIONS: usize = 64;

#[derive(Clone)]
struct LiveUpdatesState {
    task_source: TaskLiveSource,
    watch_hub: WatchHub,
    locale: DisplayLocaleReceiver,
    shutdown: broadcast::Sender<()>,
    sessions: Sessions,
}

type Sessions = Arc<Mutex<HashMap<Uuid, (String, mpsc::Sender<SubscriptionSnapshot>)>>>;

async fn live_stream(
    Extension(device): Extension<VerifiedDevice>,
    State(state): State<LiveUpdatesState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let connection_id = Uuid::new_v4();
    let (control, controls) = mpsc::channel(CONTROL_QUEUE_CAPACITY);

    state
        .sessions
        .lock()
        .map_err(|_| ApiError::Internal("live session registry is unavailable".to_string()))?
        .insert(connection_id, (device.id, control));

    tracing::info!(
        target: "caffold::live_updates",
        "{}",
        arrival_log_line(connection_id, &headers)
    );

    Ok(LiveSession::new(connection_id, controls, state).response())
}

fn arrival_log_line(connection_id: Uuid, headers: &HeaderMap) -> String {
    format!(
        "live connection {connection_id} from {}",
        browser_name(headers)
    )
}

async fn update_subscriptions(
    Extension(device): Extension<VerifiedDevice>,
    State(state): State<LiveUpdatesState>,
    Path(connection_id): Path<String>,
    headers: HeaderMap,
    Json(subscriptions): Json<SubscriptionSnapshot>,
) -> Result<StatusCode, ApiError> {
    require_same_origin(&headers)?;
    let connection_id = parse_connection_id(&connection_id)?;
    subscriptions.validate()?;

    let sender = state
        .sessions
        .lock()
        .map_err(|_| ApiError::Internal("live session registry is unavailable".to_string()))?
        .get(&connection_id)
        .filter(|(owner, _)| *owner == device.id)
        .map(|(_, sender)| sender.clone())
        .ok_or_else(live_session_not_found)?;

    sender
        .send(subscriptions)
        .await
        .map_err(|_| live_session_not_found())?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SubscriptionSnapshot {
    control_revision: u64,
    task_list: Option<ChannelSubscription>,
    bot_list: Option<ChannelSubscription>,
    bot_task_list: Option<BotDetailSubscription>,
    workspace_board: Option<WorkspaceSubscription>,
    workspace_schedule_list: Option<WorkspaceSubscription>,
    schedule_calendar: Option<ChannelSubscription>,
    voice_chat: Option<VoiceSubscription>,
    task_detail: Option<TaskDetailSubscription>,
    #[serde(default)]
    watches: Vec<WatchSubscription>,
}

impl SubscriptionSnapshot {
    fn validate(&self) -> Result<(), ApiError> {
        if self.control_revision == 0 {
            return Err(invalid_subscriptions("control revision must be positive"));
        }
        if self
            .task_list
            .as_ref()
            .is_some_and(|subscription| subscription.generation == 0)
            || self
                .bot_list
                .as_ref()
                .is_some_and(|subscription| subscription.generation == 0)
            || self
                .bot_task_list
                .as_ref()
                .is_some_and(|subscription| subscription.generation == 0)
            || self
                .workspace_board
                .as_ref()
                .is_some_and(|subscription| subscription.generation == 0)
            || self
                .workspace_schedule_list
                .as_ref()
                .is_some_and(|subscription| subscription.generation == 0)
            || self.voice_chat.as_ref().is_some_and(|v| v.generation == 0)
            || self
                .schedule_calendar
                .as_ref()
                .is_some_and(|subscription| subscription.generation == 0)
            || self
                .task_detail
                .as_ref()
                .is_some_and(|subscription| subscription.generation == 0)
            || self
                .watches
                .iter()
                .any(|subscription| subscription.generation == 0)
        {
            return Err(invalid_subscriptions(
                "subscription generations must be positive",
            ));
        }

        if self.bot_task_list.as_ref().is_some_and(|subscription| {
            Uuid::parse_str(&subscription.bot_id)
                .ok()
                .is_none_or(|id| id.to_string() != subscription.bot_id)
        }) {
            return Err(invalid_subscriptions(
                "Bot Task list requires a canonical Bot ID",
            ));
        }

        if self.workspace_board.as_ref().is_some_and(|subscription| {
            Uuid::parse_str(&subscription.workspace_id)
                .ok()
                .is_none_or(|id| id.to_string() != subscription.workspace_id)
        }) {
            return Err(invalid_subscriptions(
                "Bot board requires a canonical workspace ID",
            ));
        }

        if self
            .workspace_schedule_list
            .as_ref()
            .is_some_and(|subscription| {
                Uuid::parse_str(&subscription.workspace_id)
                    .ok()
                    .is_none_or(|id| id.to_string() != subscription.workspace_id)
            })
        {
            return Err(invalid_subscriptions(
                "Bot schedule list requires a canonical workspace ID",
            ));
        }

        if self.task_detail.as_ref().is_some_and(|subscription| {
            subscription.task_id.trim().is_empty()
                || subscription.task_id.trim() != subscription.task_id
        }) {
            return Err(invalid_subscriptions(
                "Task Detail requires a canonical Task ID",
            ));
        }

        if self.watches.len() > MAX_WATCH_SUBSCRIPTIONS {
            return Err(invalid_subscriptions("too many Watch subscriptions"));
        }
        let mut watch_ids = HashSet::new();
        if self.watches.iter().any(|subscription| {
            subscription.subscription_id.trim().is_empty()
                || subscription.subscription_id.trim() != subscription.subscription_id
                || !watch_ids.insert(subscription.subscription_id.as_str())
        }) {
            return Err(invalid_subscriptions(
                "Watch subscription IDs must be canonical and unique",
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChannelSubscription {
    generation: u64,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VoiceSubscription {
    generation: u64,
    call_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BotDetailSubscription {
    generation: u64,
    bot_id: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkspaceSubscription {
    generation: u64,
    workspace_id: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TaskDetailSubscription {
    generation: u64,
    task_id: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WatchSubscription {
    subscription_id: String,
    generation: u64,
    #[serde(default)]
    path: String,
}

struct LiveSession {
    controls: mpsc::Receiver<SubscriptionSnapshot>,
    _registration: SessionRegistration,
    task_source: TaskLiveSource,
    watch_hub: WatchHub,
    locale: DisplayLocaleReceiver,
    shutdown: broadcast::Receiver<()>,
    heartbeat: tokio::time::Interval,
    initial_frame: Option<Bytes>,
    control_revision: u64,
    desired_task_list: Option<ChannelSubscription>,
    desired_bot_list: Option<ChannelSubscription>,
    desired_bot_task_list: Option<BotDetailSubscription>,
    desired_workspace_board: Option<WorkspaceSubscription>,
    desired_workspace_schedule_list: Option<WorkspaceSubscription>,
    desired_schedule_calendar: Option<ChannelSubscription>,
    desired_voice_chat: Option<VoiceSubscription>,
    desired_task_detail: Option<TaskDetailSubscription>,
    desired_watches: HashMap<String, WatchSubscription>,
    channel_outputs: futures_util::stream::SelectAll<ChannelStream>,
    task_list: Option<ChannelTask>,
    bot_list: Option<ChannelTask>,
    bot_task_list: Option<ChannelTask>,
    workspace_board: Option<ChannelTask>,
    workspace_schedule_list: Option<ChannelTask>,
    schedule_calendar: Option<ChannelTask>,
    voice_chat: Option<ChannelTask>,
    task_detail: Option<ChannelTask>,
    watches: HashMap<String, ChannelTask>,
}

impl LiveSession {
    fn new(
        connection_id: Uuid,
        controls: mpsc::Receiver<SubscriptionSnapshot>,
        state: LiveUpdatesState,
    ) -> Self {
        let mut locale = state.locale;
        locale.mark_unchanged();
        let heartbeat = tokio::time::interval_at(
            tokio::time::Instant::now() + HEARTBEAT_INTERVAL,
            HEARTBEAT_INTERVAL,
        );
        Self {
            controls,
            _registration: SessionRegistration {
                connection_id,
                sessions: state.sessions,
            },
            task_source: state.task_source,
            watch_hub: state.watch_hub,
            locale,
            shutdown: state.shutdown.subscribe(),
            heartbeat,
            initial_frame: Some(gateway_ready_frame(connection_id)),
            control_revision: 0,
            desired_task_list: None,
            desired_bot_list: None,
            desired_bot_task_list: None,
            desired_workspace_board: None,
            desired_workspace_schedule_list: None,
            desired_schedule_calendar: None,
            desired_voice_chat: None,
            desired_task_detail: None,
            desired_watches: HashMap::new(),
            channel_outputs: futures_util::stream::SelectAll::new(),
            task_list: None,
            bot_list: None,
            bot_task_list: None,
            workspace_board: None,
            workspace_schedule_list: None,
            schedule_calendar: None,
            voice_chat: None,
            task_detail: None,
            watches: HashMap::new(),
        }
    }

    fn response(self) -> Response {
        let stream = stream::unfold(self, |mut session| async move {
            if let Some(frame) = session.initial_frame.take() {
                return Some((Ok::<_, Infallible>(frame), session));
            }
            loop {
                tokio::select! {
                    _ = session.shutdown.recv() => return None,
                    Ok(()) = session.locale.changed() => {
                        return Some((Ok(Bytes::from_static(b"event: display-locale-changed\ndata: {}\n\n")), session));
                    }
                    control = session.controls.recv() => match control {
                        Some(control) => session.apply(control),
                        None => return None,
                    },
                    _ = session.heartbeat.tick() => {
                        return Some((
                            Ok(Bytes::from_static(b": heartbeat\n\n")),
                            session,
                        ));
                    }
                    Some(frame) = session.channel_outputs.next() => {
                        return Some((Ok(frame), session));
                    }
                }
            }
        });

        let mut response = Response::new(Body::from_stream(stream));
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/event-stream; charset=utf-8"),
        );
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        response
    }

    fn apply(&mut self, subscriptions: SubscriptionSnapshot) {
        if subscriptions.control_revision <= self.control_revision {
            return;
        }
        self.control_revision = subscriptions.control_revision;

        if subscriptions.task_list != self.desired_task_list {
            self.task_list = subscriptions.task_list.as_ref().map(|subscription| {
                self.spawn(spawn_task_list(
                    self.task_source.clone(),
                    subscription.generation,
                ))
            });
            self.desired_task_list = subscriptions.task_list;
        }

        if subscriptions.bot_list != self.desired_bot_list {
            self.bot_list = subscriptions.bot_list.as_ref().map(|subscription| {
                self.spawn(spawn_bot_list(
                    self.task_source.clone(),
                    subscription.generation,
                ))
            });
            self.desired_bot_list = subscriptions.bot_list;
        }

        if subscriptions.bot_task_list != self.desired_bot_task_list {
            self.bot_task_list = subscriptions.bot_task_list.as_ref().map(|subscription| {
                self.spawn(spawn_bot_task_list(
                    self.task_source.clone(),
                    subscription.clone(),
                ))
            });
            self.desired_bot_task_list = subscriptions.bot_task_list;
        }

        if subscriptions.workspace_board != self.desired_workspace_board {
            self.workspace_board = subscriptions.workspace_board.as_ref().map(|subscription| {
                self.spawn(spawn_workspace_board(
                    self.task_source.clone(),
                    subscription.clone(),
                ))
            });
            self.desired_workspace_board = subscriptions.workspace_board;
        }

        if subscriptions.workspace_schedule_list != self.desired_workspace_schedule_list {
            self.workspace_schedule_list =
                subscriptions
                    .workspace_schedule_list
                    .as_ref()
                    .map(|subscription| {
                        self.spawn(spawn_workspace_schedule_list(
                            self.task_source.clone(),
                            subscription.clone(),
                        ))
                    });
            self.desired_workspace_schedule_list = subscriptions.workspace_schedule_list;
        }

        if subscriptions.voice_chat != self.desired_voice_chat {
            self.voice_chat = subscriptions
                .voice_chat
                .as_ref()
                .map(|sub| self.spawn(spawn_voice_chat(self.task_source.clone(), sub.clone())));
            self.desired_voice_chat = subscriptions.voice_chat;
        }
        if subscriptions.schedule_calendar != self.desired_schedule_calendar {
            self.schedule_calendar = subscriptions
                .schedule_calendar
                .as_ref()
                .map(|subscription| {
                    self.spawn(spawn_schedule_calendar(
                        self.task_source.clone(),
                        subscription.generation,
                    ))
                });
            self.desired_schedule_calendar = subscriptions.schedule_calendar;
        }

        if subscriptions.task_detail != self.desired_task_detail {
            self.task_detail = subscriptions.task_detail.as_ref().map(|subscription| {
                self.spawn(spawn_task_detail(
                    self.task_source.clone(),
                    subscription.generation,
                    subscription.task_id.trim().to_string(),
                ))
            });
            self.desired_task_detail = subscriptions.task_detail;
        }

        let desired_watches = subscriptions
            .watches
            .into_iter()
            .map(|subscription| (subscription.subscription_id.clone(), subscription))
            .collect::<HashMap<_, _>>();
        self.watches
            .retain(|subscription_id, _| desired_watches.contains_key(subscription_id));
        for (subscription_id, subscription) in &desired_watches {
            if self.desired_watches.get(subscription_id) == Some(subscription) {
                continue;
            }
            let spawned = spawn_watch(
                self.watch_hub.clone(),
                subscription.subscription_id.clone(),
                subscription.generation,
                subscription.path.clone(),
            );
            let task = self.spawn(spawned);
            self.watches.insert(subscription_id.clone(), task);
        }
        self.desired_watches = desired_watches;
    }

    fn spawn(&mut self, channel: SpawnedChannel) -> ChannelTask {
        self.channel_outputs.push(channel.messages);
        ChannelTask(channel.task)
    }
}

struct SessionRegistration {
    connection_id: Uuid,
    sessions: Sessions,
}

impl Drop for SessionRegistration {
    fn drop(&mut self) {
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.remove(&self.connection_id);
        }
    }
}

struct ChannelTask(JoinHandle<()>);

impl Drop for ChannelTask {
    fn drop(&mut self) {
        self.0.abort();
    }
}

type ChannelStream = std::pin::Pin<Box<dyn Stream<Item = Bytes> + Send>>;

struct SpawnedChannel {
    messages: ChannelStream,
    task: JoinHandle<()>,
}

fn spawn_bot_list(source: TaskLiveSource, generation: u64) -> SpawnedChannel {
    spawn_channel(move |messages| async move {
        send_frame(&messages, channel_open_frame("bot-list", None, generation)).await?;
        let events = Box::pin(source.bot_list());
        forward_list(
            &messages,
            generation,
            "bot-list",
            "Bot list updates stopped.",
            events,
        )
        .await
    })
}

fn spawn_bot_task_list(
    source: TaskLiveSource,
    subscription: BotDetailSubscription,
) -> SpawnedChannel {
    spawn_channel(move |messages| async move {
        let generation = subscription.generation;
        send_frame(
            &messages,
            channel_open_frame("bot-task-list", None, generation),
        )
        .await?;
        let events = Box::pin(source.bot_task_list(subscription.bot_id));
        forward_list(
            &messages,
            generation,
            "bot-task-list",
            "Bot Task list updates stopped.",
            events,
        )
        .await
    })
}

fn spawn_workspace_board(
    source: TaskLiveSource,
    subscription: WorkspaceSubscription,
) -> SpawnedChannel {
    spawn_channel(move |messages| async move {
        let generation = subscription.generation;
        send_frame(
            &messages,
            channel_open_frame("workspace-board", None, generation),
        )
        .await?;
        let events = Box::pin(source.workspace_board(subscription.workspace_id));
        forward_list(
            &messages,
            generation,
            "workspace-board",
            "Bot board updates stopped.",
            events,
        )
        .await
    })
}

fn spawn_workspace_schedule_list(
    source: TaskLiveSource,
    subscription: WorkspaceSubscription,
) -> SpawnedChannel {
    spawn_channel(move |messages| async move {
        let generation = subscription.generation;
        send_frame(
            &messages,
            channel_open_frame("workspace-schedule-list", None, generation),
        )
        .await?;
        let events = Box::pin(source.workspace_schedule_list(subscription.workspace_id));
        forward_list(
            &messages,
            generation,
            "workspace-schedule-list",
            "Bot schedule list updates stopped.",
            events,
        )
        .await
    })
}

fn spawn_voice_chat(source: TaskLiveSource, sub: VoiceSubscription) -> SpawnedChannel {
    spawn_channel(move |messages| async move {
        let stream = source.voice_chat(sub.call_id).await;
        let events = Box::pin(stream.map(|event| json!({"type":"voice-chat","payload":event})));
        send_frame(
            &messages,
            channel_open_frame("voice-chat", None, sub.generation),
        )
        .await?;
        forward_list(
            &messages,
            sub.generation,
            "voice-chat",
            "Call updates stopped.",
            events,
        )
        .await
    })
}

fn spawn_schedule_calendar(source: TaskLiveSource, generation: u64) -> SpawnedChannel {
    spawn_channel(move |messages| async move {
        // The browser reads its span once the channel opens, so a change from here on is either
        // in that read or announced.
        let events = Box::pin(source.schedule_calendar());
        send_frame(
            &messages,
            channel_open_frame("schedule-calendar", None, generation),
        )
        .await?;
        forward_list(
            &messages,
            generation,
            "schedule-calendar",
            "Calendar updates stopped.",
            events,
        )
        .await
    })
}

fn spawn_task_list(source: TaskLiveSource, generation: u64) -> SpawnedChannel {
    spawn_channel(move |messages| async move {
        send_frame(&messages, channel_open_frame("task-list", None, generation)).await?;
        let events = match source.task_list().await {
            Ok(events) => events,
            Err(error) => {
                send_frame(
                    &messages,
                    channel_error_frame("task-list", None, generation, &error.to_string()),
                )
                .await?;
                return Some(());
            }
        };
        forward_list(
            &messages,
            generation,
            "task-list",
            "Task list updates stopped.",
            events,
        )
        .await
    })
}

/// Carry a list until it ends, then report the end as an error.
///
/// Apart from shutdown, the list ends only when it can no longer be kept
/// whole, and the browser answers the error by loading the whole list again.
async fn forward_list<E: Serialize>(
    messages: &mpsc::Sender<Bytes>,
    generation: u64,
    channel: &'static str,
    stopped: &str,
    mut events: impl Stream<Item = E> + Unpin,
) -> Option<()> {
    while let Some(event) = events.next().await {
        send_frame(
            messages,
            channel_event_frame(channel, None, generation, &event),
        )
        .await?;
    }
    send_frame(
        messages,
        channel_error_frame(channel, None, generation, stopped),
    )
    .await
}

fn spawn_task_detail(source: TaskLiveSource, generation: u64, task_id: String) -> SpawnedChannel {
    spawn_channel(move |messages| async move {
        send_frame(
            &messages,
            channel_open_frame("task-detail", None, generation),
        )
        .await?;
        let events = match source.task_detail(&task_id).await {
            Ok(events) => events,
            Err(error) => {
                send_frame(
                    &messages,
                    channel_refusal_frame("task-detail", None, generation, error),
                )
                .await?;
                return Some(());
            }
        };
        forward_task_detail(&messages, generation, events).await
    })
}

/// Carry one Task's detail until it ends, then report how it ended.
///
/// A Task that left the active list ends with the refusal its requests get, so
/// the browser can tell an archived or missing Task from a stream that merely
/// stopped.
async fn forward_task_detail<E: Serialize>(
    messages: &mpsc::Sender<Bytes>,
    generation: u64,
    mut events: impl Stream<Item = Result<E, ApiError>> + Unpin,
) -> Option<()> {
    while let Some(event) = events.next().await {
        let frame = match event {
            Ok(event) => channel_event_frame("task-detail", None, generation, &event),
            Err(error) => {
                return send_frame(
                    messages,
                    channel_refusal_frame("task-detail", None, generation, error),
                )
                .await;
            }
        };
        send_frame(messages, frame).await?;
    }
    send_frame(
        messages,
        channel_error_frame("task-detail", None, generation, "Task Detail stream ended."),
    )
    .await
}

fn spawn_watch(
    hub: WatchHub,
    subscription_id: String,
    generation: u64,
    path: String,
) -> SpawnedChannel {
    spawn_channel(move |messages| async move {
        send_frame(
            &messages,
            channel_open_frame("watch", Some(&subscription_id), generation),
        )
        .await?;
        let mut subscription = match hub.subscribe(&path).await {
            Ok(subscription) => subscription,
            Err(error) => {
                send_frame(
                    &messages,
                    channel_error_frame(
                        "watch",
                        Some(&subscription_id),
                        generation,
                        &error.to_string(),
                    ),
                )
                .await?;
                return Some(());
            }
        };

        let mut revision = subscription.ready.revision;
        send_frame(
            &messages,
            channel_event_frame(
                "watch",
                Some(&subscription_id),
                generation,
                &WatchLiveEvent::Ready(subscription.ready.clone()),
            ),
        )
        .await?;

        loop {
            match subscription.recv().await {
                Ok(WatchMessage::Change(change)) => {
                    revision = change.revision;
                    send_frame(
                        &messages,
                        channel_event_frame(
                            "watch",
                            Some(&subscription_id),
                            generation,
                            &WatchLiveEvent::Change(change),
                        ),
                    )
                    .await?;
                }
                Ok(WatchMessage::Error(message)) => {
                    send_frame(
                        &messages,
                        channel_event_frame(
                            "watch",
                            Some(&subscription_id),
                            generation,
                            &WatchLiveEvent::Error(WatchErrorPayload { message }),
                        ),
                    )
                    .await?;
                    return Some(());
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    revision = revision.saturating_add(1);
                    let repository = subscription.ready.repository_root_path.is_some();
                    let change = WatchChange {
                        revision,
                        paths: Vec::new(),
                        git_status_changed: repository,
                        git_refs_changed: repository,
                        overflow: true,
                    };
                    send_frame(
                        &messages,
                        channel_event_frame(
                            "watch",
                            Some(&subscription_id),
                            generation,
                            &WatchLiveEvent::Change(change),
                        ),
                    )
                    .await?;
                }
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    })
}

fn spawn_channel<F, Fut>(run: F) -> SpawnedChannel
where
    F: FnOnce(mpsc::Sender<Bytes>) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = Option<()>> + Send + 'static,
{
    let (messages, receiver) = mpsc::channel(CHANNEL_QUEUE_CAPACITY);
    let task = tokio::spawn(async move {
        let _ = run(messages).await;
    });
    let messages = Box::pin(stream::unfold(receiver, |mut receiver| async move {
        receiver.recv().await.map(|message| (message, receiver))
    }));
    SpawnedChannel { messages, task }
}

/// The SSE events that carry one channel message, in the order they go out.
struct ChannelFrame(Vec<Bytes>);

async fn send_frame(messages: &mpsc::Sender<Bytes>, frame: ChannelFrame) -> Option<()> {
    for event in frame.0 {
        messages.send(event).await.ok()?;
    }
    Some(())
}

#[derive(Serialize)]
struct ChannelEnvelope<'a, T> {
    channel: &'static str,
    #[serde(rename = "subscriptionId", skip_serializing_if = "Option::is_none")]
    subscription_id: Option<&'a str>,
    generation: u64,
    #[serde(flatten)]
    event: &'a T,
}

/// Which message a `live-update-part` belongs to, and its place in it.
#[derive(Serialize)]
struct MessagePart<'a> {
    channel: &'static str,
    #[serde(rename = "subscriptionId", skip_serializing_if = "Option::is_none")]
    subscription_id: Option<&'a str>,
    generation: u64,
    index: usize,
    count: usize,
}

#[derive(Serialize)]
#[serde(tag = "type", content = "payload")]
enum WatchLiveEvent {
    #[serde(rename = "ready")]
    Ready(WatchReady),
    #[serde(rename = "change")]
    Change(WatchChange),
    #[serde(rename = "watch-error")]
    Error(WatchErrorPayload),
}

#[derive(Serialize)]
struct WatchErrorPayload {
    message: String,
}

#[derive(Serialize)]
#[serde(tag = "type", content = "payload")]
enum ChannelLifecycleEvent<'a> {
    #[serde(rename = "channel-open")]
    Open,
    #[serde(rename = "channel-error")]
    Error(ChannelErrorPayload<'a>),
}

#[derive(Serialize)]
struct ChannelErrorPayload<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'a str>,
    message: &'a str,
}

fn gateway_ready_frame(connection_id: Uuid) -> Bytes {
    sse_frame(
        "gateway-ready",
        &json!({ "connectionId": connection_id.hyphenated().to_string() }),
    )
}

fn channel_open_frame(
    channel: &'static str,
    subscription_id: Option<&str>,
    generation: u64,
) -> ChannelFrame {
    channel_event_frame(
        channel,
        subscription_id,
        generation,
        &ChannelLifecycleEvent::Open,
    )
}

fn channel_error_frame(
    channel: &'static str,
    subscription_id: Option<&str>,
    generation: u64,
    message: &str,
) -> ChannelFrame {
    channel_event_frame(
        channel,
        subscription_id,
        generation,
        &ChannelLifecycleEvent::Error(ChannelErrorPayload {
            code: None,
            message,
        }),
    )
}

/// A channel refused with an API error, whose code tells the browser why.
fn channel_refusal_frame(
    channel: &'static str,
    subscription_id: Option<&str>,
    generation: u64,
    error: ApiError,
) -> ChannelFrame {
    let error = error.into_error_body();
    channel_event_frame(
        channel,
        subscription_id,
        generation,
        &ChannelLifecycleEvent::Error(ChannelErrorPayload {
            code: Some(error.code),
            message: &error.message,
        }),
    )
}

/// One channel message as a `live-update`, or, when it is larger than one
/// part, as `live-update-part`s. Each part's data is its header on the first
/// line and its piece of the message on the second; the pieces in order join
/// back into the message.
fn channel_event_frame<T: Serialize>(
    channel: &'static str,
    subscription_id: Option<&str>,
    generation: u64,
    event: &T,
) -> ChannelFrame {
    let message = json_text(&ChannelEnvelope {
        channel,
        subscription_id,
        generation,
        event,
    });
    if message.len() <= MESSAGE_PART_BYTES {
        return ChannelFrame(vec![sse_event("live-update", &message)]);
    }

    let pieces = split_at_char_boundaries(&message, MESSAGE_PART_BYTES);
    let count = pieces.len();
    ChannelFrame(
        pieces
            .into_iter()
            .enumerate()
            .map(|(index, piece)| {
                let header = json_text(&MessagePart {
                    channel,
                    subscription_id,
                    generation,
                    index,
                    count,
                });
                Bytes::from(format!(
                    "event: live-update-part\ndata: {header}\ndata: {piece}\n\n"
                ))
            })
            .collect(),
    )
}

/// Pieces of at most `limit` bytes that each end on a character boundary.
/// Serialized JSON holds no line breaks, so a piece fits on one data line.
fn split_at_char_boundaries(text: &str, limit: usize) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut rest = text;
    while rest.len() > limit {
        let mut end = limit;
        while !rest.is_char_boundary(end) {
            end -= 1;
        }
        let (piece, tail) = rest.split_at(end);
        pieces.push(piece);
        rest = tail;
    }
    pieces.push(rest);
    pieces
}

fn sse_frame<T: Serialize>(event: &str, payload: &T) -> Bytes {
    sse_event(event, &json_text(payload))
}

fn sse_event(event: &str, data: &str) -> Bytes {
    Bytes::from(format!("event: {event}\ndata: {data}\n\n"))
}

fn json_text<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string())
}

fn parse_connection_id(value: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(value).map_err(|_| invalid_subscriptions("invalid live connection ID"))
}

fn require_same_origin(headers: &HeaderMap) -> Result<(), ApiError> {
    let origin = headers
        .get("origin")
        .and_then(|value| value.to_str().ok())
        .ok_or_else(same_origin_required)?;
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(same_origin_required)?;
    if !same_origin_host(origin, host) {
        return Err(same_origin_required());
    }
    Ok(())
}

fn same_origin_host(origin: &str, request_host: &str) -> bool {
    let Ok(origin) = Url::parse(origin) else {
        return false;
    };
    let Ok(authority) = Authority::from_str(request_host) else {
        return false;
    };
    if !matches!(origin.scheme(), "http" | "https")
        || origin.path() != "/"
        || origin.query().is_some()
        || origin.fragment().is_some()
        || !origin.username().is_empty()
        || origin.password().is_some()
    {
        return false;
    }
    let Some(origin_host) = origin.host_str() else {
        return false;
    };
    if !origin_host.eq_ignore_ascii_case(authority.host()) {
        return false;
    }
    let request_port = authority.port_u16().or_else(|| match origin.scheme() {
        "http" => Some(80),
        "https" => Some(443),
        _ => None,
    });
    request_port == origin.port_or_known_default()
}

fn invalid_subscriptions(message: &str) -> ApiError {
    ApiError::BadRequest {
        code: "invalid_live_subscriptions",
        message: message.to_string(),
    }
}

fn same_origin_required() -> ApiError {
    ApiError::Forbidden {
        code: "same_origin_live_control_required",
        message: "Live subscription changes require a same-origin request.".to_string(),
    }
}

fn live_session_not_found() -> ApiError {
    ApiError::NotFound {
        code: "live_session_not_found",
        message: "Live connection is no longer active.".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use axum::{body::Body, http::Request, middleware::map_request};
    use futures_util::StreamExt;
    use tower::ServiceExt;

    use super::*;
    use crate::{app::local_router, fs::RootedFs};

    #[tokio::test]
    async fn saving_a_host_display_language_invalidates_the_open_gateway() {
        let root = tempfile::tempdir().unwrap();
        let app = router(RootedFs::new(root.path()).unwrap()).unwrap();
        let response = app
            .clone()
            .oneshot(Request::get("/api/live").body(Body::empty()).unwrap())
            .await
            .unwrap();
        let mut frames = response.into_body().into_data_stream();
        let ready = frames.next().await.unwrap().unwrap();
        assert!(ready.starts_with(b"event: gateway-ready"));

        let request = Request::patch("/api/server/settings")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"displayLocale":"ko"}"#))
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let change = tokio::time::timeout(std::time::Duration::from_secs(2), frames.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(
            change.as_ref(),
            b"event: display-locale-changed\ndata: {}\n\n"
        );
    }

    #[tokio::test]
    async fn gateway_registers_controls_and_unregisters_with_the_response_body() {
        let root = tempfile::tempdir().unwrap();
        let app = router(RootedFs::new(root.path()).unwrap()).unwrap();
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/live")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "text/event-stream; charset=utf-8"
        );

        let mut body = response.into_body().into_data_stream();
        let ready = tokio::time::timeout(Duration::from_millis(100), body.next())
            .await
            .expect("gateway-ready frame")
            .expect("gateway remains open")
            .unwrap();
        let ready = std::str::from_utf8(&ready).unwrap();
        let payload = ready
            .strip_prefix("event: gateway-ready\ndata: ")
            .and_then(|frame| frame.strip_suffix("\n\n"))
            .expect("gateway-ready SSE envelope");
        let connection_id =
            serde_json::from_str::<serde_json::Value>(payload).unwrap()["connectionId"]
                .as_str()
                .unwrap()
                .to_string();

        let control_uri = format!("/api/live/{connection_id}/subscriptions");
        let accepted = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(&control_uri)
                    .header(header::HOST, "localhost:5178")
                    .header("origin", "http://localhost:5178")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "controlRevision": 2,
                            "taskList": null,
                            "botList": {"generation": 3},
                            "botTaskList": {"generation": 4, "botId": Uuid::now_v7()},
                            "workspaceScheduleList":{"generation":5,"workspaceId":Uuid::now_v7()},
                            "scheduleCalendar": {"generation": 6},
                            "taskDetail": null,
                            "watches": [
                                {
                                    "subscriptionId": "first",
                                    "generation": 1,
                                    "path": "",
                                },
                                {
                                    "subscriptionId": "second",
                                    "generation": 2,
                                    "path": "",
                                },
                            ],
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(accepted.status(), StatusCode::NO_CONTENT);

        let stale = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(&control_uri)
                    .header(header::HOST, "localhost:5178")
                    .header("origin", "http://localhost:5178")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "controlRevision": 1,
                            "taskList": null,
                            "taskDetail": null,
                            "watches": [],
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(stale.status(), StatusCode::NO_CONTENT);

        // A Watch channel opens before it starts watching files, so this wait
        // does not depend on how fast the file watcher starts.
        let mut open_watches = HashSet::new();
        let mut received_bots = false;
        let mut missing_bot = false;
        let mut missing_schedule_bot = false;
        let mut calendar_open = false;
        tokio::time::timeout(Duration::from_secs(5), async {
            while open_watches.len() < 2
                || !received_bots
                || !missing_bot
                || !missing_schedule_bot
                || !calendar_open
            {
                let frame = body.next().await.expect("gateway remains open").unwrap();
                let frame = std::str::from_utf8(&frame).unwrap();
                let Some(payload) = frame
                    .strip_prefix("event: live-update\ndata: ")
                    .and_then(|frame| frame.strip_suffix("\n\n"))
                else {
                    continue;
                };
                let payload: serde_json::Value = serde_json::from_str(payload).unwrap();
                if payload["channel"] == "watch" && payload["type"] == "channel-open" {
                    open_watches.insert(payload["subscriptionId"].as_str().unwrap().to_string());
                }
                if payload["channel"] == "bot-list" && payload["type"] == "bot-list-snapshot" {
                    assert_eq!(payload["generation"], 3);
                    assert_eq!(payload["payload"], json!([]));
                    received_bots = true;
                }
                if payload["channel"] == "bot-task-list" && payload["type"] == "channel-error" {
                    assert_eq!(payload["generation"], 4);
                    missing_bot = true;
                }
                if payload["channel"] == "schedule-calendar" {
                    assert_eq!(payload["type"], "channel-open");
                    assert_eq!(payload["generation"], 6);
                    calendar_open = true;
                }
                if payload["channel"] == "workspace-schedule-list"
                    && payload["type"] == "channel-error"
                {
                    assert_eq!(payload["generation"], 5);
                    missing_schedule_bot = true;
                }
            }
        })
        .await
        .expect("both Watch channels open and the Bot list arrives");
        assert_eq!(
            open_watches,
            HashSet::from(["first".to_string(), "second".to_string()])
        );

        drop(body);
        tokio::task::yield_now().await;
        let gone = app
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(&control_uri)
                    .header(header::HOST, "localhost:5178")
                    .header("origin", "http://localhost:5178")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "controlRevision": 3,
                            "taskList": null,
                            "taskDetail": null,
                            "watches": [],
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(gone.status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn a_live_connection_is_logged_with_its_id_and_browser() {
        let connection_id = Uuid::new_v4();
        let user_agent = "Mozilla/5.0 (Linux; Android 10; K) Chrome/154.0.0.0 Mobile";
        let mut headers = HeaderMap::new();
        headers.insert(header::USER_AGENT, HeaderValue::from_static(user_agent));

        assert_eq!(
            arrival_log_line(connection_id, &headers),
            format!("live connection {connection_id} from {user_agent}")
        );
    }

    #[tokio::test]
    async fn live_control_rejects_cross_origin_and_legacy_stream_routes_are_absent() {
        let root = tempfile::tempdir().unwrap();
        let app = router(RootedFs::new(root.path()).unwrap()).unwrap();
        let forbidden = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/live/00000000-0000-0000-0000-000000000000/subscriptions")
                    .header(header::HOST, "localhost:5178")
                    .header("origin", "http://elsewhere.test")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "controlRevision": 1,
                            "taskList": null,
                            "taskDetail": null,
                            "watches": [],
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);

        for uri in ["/api/watch?path=", "/api/tasks/unknown/stream"] {
            let response = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::NOT_FOUND, "{uri}");
        }
        let legacy_list = app
            .oneshot(
                Request::builder()
                    .uri("/api/tasks/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(legacy_list.status(), StatusCode::NOT_FOUND);
        assert_ne!(
            legacy_list.headers().get(header::CONTENT_TYPE),
            Some(&HeaderValue::from_static(
                "text/event-stream; charset=utf-8"
            ))
        );
    }

    #[test]
    fn validates_same_origin_control_hosts() {
        assert!(same_origin_host("http://localhost:5178", "localhost:5178"));
        assert!(same_origin_host("https://Example.test", "example.test"));
        assert!(!same_origin_host("https://elsewhere.test", "example.test"));
    }

    #[test]
    fn validates_ordering_and_channel_identity() {
        let valid = SubscriptionSnapshot {
            control_revision: 4,
            task_list: Some(ChannelSubscription { generation: 2 }),
            bot_list: None,
            workspace_board: Some(WorkspaceSubscription {
                generation: 6,
                workspace_id: Uuid::now_v7().to_string(),
            }),
            workspace_schedule_list: Some(WorkspaceSubscription {
                generation: 6,
                workspace_id: Uuid::now_v7().to_string(),
            }),
            schedule_calendar: Some(ChannelSubscription { generation: 8 }),
            voice_chat: None,
            bot_task_list: Some(BotDetailSubscription {
                generation: 5,
                bot_id: Uuid::now_v7().to_string(),
            }),
            task_detail: Some(TaskDetailSubscription {
                generation: 7,
                task_id: "thread-a".to_string(),
            }),
            watches: vec![
                WatchSubscription {
                    subscription_id: "review".to_string(),
                    generation: 9,
                    path: "workspace".to_string(),
                },
                WatchSubscription {
                    subscription_id: "files".to_string(),
                    generation: 3,
                    path: "other".to_string(),
                },
            ],
        };
        valid
            .validate()
            .expect("complete subscription state is valid");

        let mut invalid = valid.clone();
        invalid.bot_task_list.as_mut().unwrap().bot_id = "bad-id".into();
        assert!(invalid.validate().is_err());

        invalid = valid.clone();
        invalid.bot_task_list.as_mut().unwrap().generation = 0;
        assert!(invalid.validate().is_err());

        invalid = valid.clone();
        invalid.workspace_board.as_mut().unwrap().generation = 0;
        assert!(invalid.validate().is_err());

        invalid = valid.clone();
        invalid.workspace_schedule_list.as_mut().unwrap().generation = 0;
        assert!(invalid.validate().is_err());

        invalid = valid.clone();
        invalid.schedule_calendar.as_mut().unwrap().generation = 0;
        assert!(invalid.validate().is_err());

        invalid = valid.clone();
        invalid.workspace_board.as_mut().unwrap().workspace_id = "bad-id".into();
        assert!(invalid.validate().is_err());

        invalid = valid.clone();
        invalid
            .workspace_schedule_list
            .as_mut()
            .unwrap()
            .workspace_id = "bad-id".into();
        assert!(invalid.validate().is_err());

        invalid = valid.clone();
        invalid.task_detail.as_mut().unwrap().task_id.clear();
        assert!(invalid.validate().is_err());

        invalid = valid.clone();
        invalid.control_revision = 0;
        assert!(invalid.validate().is_err());

        let mut zero_generation = valid.clone();
        zero_generation.task_list.as_mut().unwrap().generation = 0;
        assert!(zero_generation.validate().is_err());
        zero_generation = valid.clone();
        zero_generation.task_detail.as_mut().unwrap().generation = 0;
        assert!(zero_generation.validate().is_err());
        zero_generation = valid.clone();
        zero_generation.watches[0].generation = 0;
        assert!(zero_generation.validate().is_err());

        let duplicate_watch = SubscriptionSnapshot {
            control_revision: 5,
            task_list: None,
            bot_list: None,
            bot_task_list: None,
            workspace_board: None,
            workspace_schedule_list: None,
            schedule_calendar: None,
            voice_chat: None,
            task_detail: None,
            watches: vec![
                WatchSubscription {
                    subscription_id: "same".to_string(),
                    generation: 1,
                    path: "first".to_string(),
                },
                WatchSubscription {
                    subscription_id: "same".to_string(),
                    generation: 2,
                    path: "second".to_string(),
                },
            ],
        };
        assert!(duplicate_watch.validate().is_err());

        let noncanonical = SubscriptionSnapshot {
            control_revision: 6,
            task_list: None,
            bot_list: None,
            workspace_board: None,
            workspace_schedule_list: None,
            schedule_calendar: None,
            voice_chat: None,
            bot_task_list: Some(BotDetailSubscription {
                generation: 5,
                bot_id: Uuid::now_v7().to_string(),
            }),
            task_detail: Some(TaskDetailSubscription {
                generation: 1,
                task_id: " thread-a".to_string(),
            }),
            watches: vec![WatchSubscription {
                subscription_id: "watch".to_string(),
                generation: 1,
                path: String::new(),
            }],
        };
        assert!(noncanonical.validate().is_err());

        let mut noncanonical_watch = valid.clone();
        noncanonical_watch.watches[0].subscription_id = " watch".to_string();
        assert!(noncanonical_watch.validate().is_err());

        let too_many_watches = SubscriptionSnapshot {
            control_revision: 7,
            task_list: None,
            bot_list: None,
            bot_task_list: None,
            workspace_board: None,
            workspace_schedule_list: None,
            schedule_calendar: None,
            voice_chat: None,
            task_detail: None,
            watches: (0..=MAX_WATCH_SUBSCRIPTIONS)
                .map(|index| WatchSubscription {
                    subscription_id: format!("watch-{index}"),
                    generation: 1,
                    path: String::new(),
                })
                .collect(),
        };
        assert!(too_many_watches.validate().is_err());
    }

    #[tokio::test]
    async fn a_task_list_that_ends_is_reported_to_the_browser_as_a_channel_error() {
        let (messages, mut frames) = mpsc::channel(4);

        forward_list(
            &messages,
            4,
            "task-list",
            "Task list updates stopped.",
            stream::iter([json!({ "type": "task-list-refresh" })]),
        )
        .await;

        let mut next = || {
            let frame = frames.try_recv().expect("a forwarded frame");
            String::from_utf8(frame.to_vec()).unwrap()
        };

        assert_eq!(
            next(),
            "event: live-update\ndata: {\"channel\":\"task-list\",\"generation\":4,\"type\":\"task-list-refresh\"}\n\n"
        );
        assert_eq!(
            next(),
            "event: live-update\ndata: {\"channel\":\"task-list\",\"generation\":4,\"type\":\"channel-error\",\"payload\":{\"message\":\"Task list updates stopped.\"}}\n\n"
        );
    }

    #[tokio::test]
    async fn a_task_detail_refused_after_it_opened_tells_the_browser_why() {
        let (messages, mut frames) = mpsc::channel(4);

        forward_task_detail(
            &messages,
            6,
            stream::iter([
                Ok(json!({ "type": "task-event" })),
                Err(ApiError::Conflict {
                    code: "task_archived",
                    message: "task is archived".to_string(),
                }),
                Ok(json!({ "type": "task-event" })),
            ]),
        )
        .await;

        let mut next = || {
            let frame = frames.try_recv().expect("a forwarded frame");
            String::from_utf8(frame.to_vec()).unwrap()
        };

        assert_eq!(
            next(),
            "event: live-update\ndata: {\"channel\":\"task-detail\",\"generation\":6,\"type\":\"task-event\"}\n\n"
        );
        assert_eq!(
            next(),
            "event: live-update\ndata: {\"channel\":\"task-detail\",\"generation\":6,\"type\":\"channel-error\",\"payload\":{\"code\":\"task_archived\",\"message\":\"task is archived\"}}\n\n"
        );
        assert!(frames.try_recv().is_err(), "nothing follows the refusal");
    }

    #[tokio::test]
    async fn a_task_detail_that_ends_without_a_refusal_carries_no_code() {
        let (messages, mut frames) = mpsc::channel(4);

        forward_task_detail(
            &messages,
            6,
            stream::iter(Vec::<Result<serde_json::Value, ApiError>>::new()),
        )
        .await;

        let frame = frames.try_recv().expect("the end is reported");
        assert_eq!(
            String::from_utf8(frame.to_vec()).unwrap(),
            "event: live-update\ndata: {\"channel\":\"task-detail\",\"generation\":6,\"type\":\"channel-error\",\"payload\":{\"message\":\"Task Detail stream ended.\"}}\n\n"
        );
    }

    #[test]
    fn frames_carry_channel_and_watch_subscription_identity() {
        let task = channel_event_frame(
            "task-list",
            None,
            4,
            &json!({ "type": "task-list-refresh" }),
        );
        assert_eq!(task.0.len(), 1);
        assert_eq!(
            std::str::from_utf8(&task.0[0]).unwrap(),
            "event: live-update\ndata: {\"channel\":\"task-list\",\"generation\":4,\"type\":\"task-list-refresh\"}\n\n"
        );
        let watch = channel_event_frame(
            "watch",
            Some("files"),
            7,
            &json!({ "type": "change", "payload": { "revision": 2 } }),
        );
        let watch = std::str::from_utf8(&watch.0[0]).unwrap();
        assert!(watch.contains("\"subscriptionId\":\"files\""));
        assert!(watch.contains("\"generation\":7"));
    }

    #[test]
    fn a_message_that_fits_one_part_goes_out_whole() {
        let envelope = |text: &str| {
            json_text(&ChannelEnvelope {
                channel: "task-detail",
                subscription_id: None,
                generation: 3,
                event: &json!({ "type": "task-sync", "payload": text }),
            })
        };

        let overhead = envelope("").len();
        let text = "a".repeat(MESSAGE_PART_BYTES - overhead);
        assert_eq!(envelope(&text).len(), MESSAGE_PART_BYTES);

        let frame = channel_event_frame(
            "task-detail",
            None,
            3,
            &json!({ "type": "task-sync", "payload": text }),
        );

        assert_eq!(frame.0.len(), 1);
        assert!(frame.0[0].starts_with(b"event: live-update\ndata: "));
    }

    #[tokio::test]
    async fn a_larger_message_goes_out_in_parts_that_join_back_into_it() {
        // Three-byte characters make some cuts fall inside a character.
        let text = "가나다 conversation ".repeat(6_000);
        let event = json!({ "type": "task-sync", "payload": { "text": text } });
        let message = json_text(&ChannelEnvelope {
            channel: "watch",
            subscription_id: Some("files"),
            generation: 9,
            event: &event,
        });
        assert!(message.len() > 3 * MESSAGE_PART_BYTES);
        let (messages, mut sent) = mpsc::channel(64);

        send_frame(
            &messages,
            channel_event_frame("watch", Some("files"), 9, &event),
        )
        .await
        .expect("every part is queued");

        let mut parts = Vec::new();
        while let Ok(part) = sent.try_recv() {
            parts.push(String::from_utf8(part.to_vec()).expect("each part is UTF-8"));
        }
        let count = parts.len();
        assert!(count > 3);
        let mut joined = String::new();
        for (index, part) in parts.iter().enumerate() {
            let data = part
                .strip_prefix("event: live-update-part\ndata: ")
                .and_then(|part| part.strip_suffix("\n\n"))
                .expect("a live-update-part event");
            let (header, piece) = data
                .split_once("\ndata: ")
                .expect("a header line and a piece line");
            assert!(!piece.contains('\n'));
            assert!(piece.len() <= MESSAGE_PART_BYTES);
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(header).unwrap(),
                json!({
                    "channel": "watch",
                    "subscriptionId": "files",
                    "generation": 9,
                    "index": index,
                    "count": count,
                })
            );
            joined.push_str(piece);
        }
        assert_eq!(joined, message);
    }

    #[test]
    fn pieces_end_on_character_boundaries() {
        assert_eq!(split_at_char_boundaries("가나다", 5), ["가", "나", "다"]);
        assert_eq!(split_at_char_boundaries("abcdef", 4), ["abcd", "ef"]);
        assert_eq!(split_at_char_boundaries("abcd", 4), ["abcd"]);
    }

    fn router(fs: RootedFs) -> anyhow::Result<Router> {
        let (router, auth) = local_router(fs)?;
        let cookie = auth.test_cookie();

        Ok(router.layer(map_request(move |mut req: Request<Body>| {
            let cookie = cookie.clone();

            async move {
                let headers = req.headers_mut();
                headers.insert("cookie", cookie);
                headers.insert("x-caffold", "1".parse().unwrap());

                headers
                    .entry("host")
                    .or_insert("localhost:5178".parse().unwrap());
                headers
                    .entry("origin")
                    .or_insert("http://localhost:5178".parse().unwrap());

                req
            }
        })))
    }
}
