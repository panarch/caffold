#[cfg(test)]
use crate::agent::Turn;
use std::collections::HashMap;
#[cfg(test)]
use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use tokio::sync::broadcast;

use crate::agent::{
    ActivityStatus, ApprovalOutcome, ApprovalRequest, BackgroundTask, Conversation,
    ConversationItem, ItemKind, MessageContent, SessionEvent, SessionEventKind, SuggestedPrompt,
    ThreadStatus, ToolResultPart, TurnOrigin, TurnPage, TurnState, TurnStatus,
};

use super::generated_images::{GeneratedImageObservation, GeneratedImageStore};
use super::sent_by_agent::SentPrompt;
use crate::app::decision_model::Judgement;

/// Where one event sits in the backend-owned conversation projection.
///
/// The anchor groups events along the cross-turn timeline. The index orders
/// events that share that anchor. Neither value is an individual event time;
/// direct time evidence belongs to `observed_ms`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct TaskEventPosition {
    pub(in crate::app::tasks) anchor_ms: u64,
    pub(in crate::app::tasks) index: u32,
}

impl TaskEventPosition {
    pub(in crate::app::tasks) fn at(anchor_ms: u64) -> Self {
        Self {
            anchor_ms,
            index: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) struct TaskEventRecord {
    pub(in crate::app::tasks) id: String,
    pub(in crate::app::tasks) task_id: String,
    #[serde(rename = "type")]
    pub(in crate::app::tasks) event_type: String,
    #[serde(default)]
    pub(in crate::app::tasks) scope: TaskEventScope,
    pub(in crate::app::tasks) summary: String,
    pub(in crate::app::tasks) payload: Option<JsonValue>,
    pub(in crate::app::tasks) position: TaskEventPosition,
    /// Direct time evidence for the first observation of this event.
    ///
    /// `None` means the provider supplied order but no per-item time. It is
    /// deliberately serialized as `null` so a current frontend can distinguish
    /// unknown time from a backend that only supplied conversation position.
    #[serde(default)]
    pub(in crate::app::tasks) observed_ms: Option<u64>,
    /// Typed lifecycle evidence retained behind the projection boundary.
    ///
    /// The rendered payload also names status, but merge policy must not infer
    /// lifecycle from arbitrary JSON supplied to the browser.
    #[serde(skip)]
    pub(in crate::app::tasks) activity_status: Option<ActivityStatus>,
    #[serde(skip)]
    pub(in crate::app::tasks) generated_image: Option<GeneratedImageObservation>,
}

/// What a snapshot can replace. An approval can be displayed in a turn
/// without becoming part of that turn's provider history.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app::tasks) enum TaskEventScope {
    #[default]
    History,
    Identity,
}

/// Why a live observation entered the Task projection.
///
/// The role is established by the caller that owns the operation. It is not
/// inferred from payload, position, wall time, or event type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TaskEventObservationSource {
    ProviderHistory,
    ProviderLifecycle,
    AcceptedSubmission,
    LocalProjection,
}

/// One live observation retained behind the backend projection boundary.
///
/// Publication order and provider-session causality answer different
/// questions. The former sequences snapshots and deltas for a browser; the
/// latter lets history reconciliation say whether this observation existed
/// before a provider read began. Neither is item identity or conversation
/// position.
#[derive(Debug, Clone, PartialEq)]
pub(in crate::app::tasks) struct TaskEventObservation {
    pub(in crate::app::tasks) event: TaskEventRecord,
    pub(in crate::app::tasks) publication_revision: u64,
    /// Session causality for the role that owns this record's conflicting
    /// fields. A supplemental exact-identity observation cannot promote it.
    pub(in crate::app::tasks) session_revision: Option<u64>,
    source: TaskEventObservationSource,
}

/// A Task-event delta and the revision captured when it entered the projection.
#[derive(Debug, Clone, PartialEq)]
pub(in crate::app::tasks) struct TaskEventPublication {
    pub(in crate::app::tasks) revision: u64,
    pub(in crate::app::tasks) event: TaskEventRecord,
}

/// An atomic view of retained live evidence and its publication watermark.
#[derive(Debug, Clone, PartialEq)]
#[cfg(test)]
pub(in crate::app::tasks) struct TaskEventSnapshot {
    pub(in crate::app::tasks) revision: u64,
    pub(in crate::app::tasks) observations: Vec<TaskEventObservation>,
    pub(in crate::app::tasks) fully_observed_turns: HashSet<String>,
}

/// An opaque continuation of one provider page, optionally inside one turn.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::app::tasks) struct TaskHistoryCursor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(in crate::app::tasks) turns: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(in crate::app::tasks) before: Option<TaskEventPosition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(in crate::app::tasks) turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(in crate::app::tasks) item_id: Option<String>,
}

#[derive(Debug, Clone)]
pub(in crate::app::tasks) struct TaskHistoryPage {
    pub(in crate::app::tasks) reset_revision: u64,
    pub(in crate::app::tasks) epoch: String,
    /// Only these events can establish bounds or a continuation.
    pub(in crate::app::tasks) events: Vec<TaskEventRecord>,
    pub(in crate::app::tasks) supplemental: Vec<TaskEventRecord>,
    pub(in crate::app::tasks) next: Option<TaskHistoryCursor>,
    pub(in crate::app::tasks) owns_extent: bool,
    pub(in crate::app::tasks) revision: u64,
}

mod cache;

use cache::TurnEventCache;

#[derive(Clone)]
pub(in crate::app::tasks) struct TaskEvents {
    sender: broadcast::Sender<TaskEventPublication>,
    cache: TurnEventCache,
    generated_images: GeneratedImageStore,
}

impl Default for TaskEvents {
    fn default() -> Self {
        let (sender, _) = broadcast::channel(256);
        Self {
            sender,
            cache: TurnEventCache::default(),
            generated_images: GeneratedImageStore::default(),
        }
    }
}

impl TaskEvents {
    /// Normalize one accepted common report at the item projection owner.
    /// The session calls this while accepting the report's causal revision.
    pub(in crate::app::tasks) fn publish_session_event(
        &self,
        event: &SessionEvent,
        revision: u64,
        observation_epoch: u64,
    ) {
        let task_id = event.thread_id.as_str();
        let record = match &event.kind {
            SessionEventKind::TurnStarted { turn } => Some(turn_started_event(
                task_id,
                turn,
                turn.started_at_ms.unwrap_or_else(now_ms),
            )),
            SessionEventKind::TurnEnded { turn } => Some(turn_completed_event(
                task_id,
                turn,
                turn.completed_at_ms.unwrap_or_else(now_ms),
            )),
            SessionEventKind::ItemChanged {
                turn_id,
                item,
                at_ms,
            } => task_event_from_item(
                task_id,
                turn_id,
                if *at_ms == 0 { now_ms() } else { *at_ms },
                item,
            ),
            SessionEventKind::StatusChanged { status }
            | SessionEventKind::ActivityChanged { status } => {
                let (status, summary) = match status {
                    ThreadStatus::Active { .. } => ("running", "Thread running"),
                    ThreadStatus::Idle | ThreadStatus::NotLoaded => ("idle", "Thread idle"),
                    ThreadStatus::SystemError => ("failed", "Thread failed"),
                };
                Some(task_event_record(
                    task_id,
                    "thread_status_changed",
                    "thread_status_changed",
                    summary,
                    Some(json!({ "taskId": task_id, "status": status })),
                    now_ms(),
                ))
            }
            SessionEventKind::DiffChanged => Some(task_event_record(
                task_id,
                "diff_updated",
                "diff_updated",
                "Diff updated",
                Some(json!({ "taskId": task_id })),
                now_ms(),
            )),
            SessionEventKind::ConversationStarted { .. }
            | SessionEventKind::ConversationReplaced { .. }
            | SessionEventKind::BackgroundWorkChanged { .. }
            | SessionEventKind::TitleChanged { .. }
            | SessionEventKind::SettingsChanged { .. }
            | SessionEventKind::UsageReported { .. }
            | SessionEventKind::ContextReported { .. }
            | SessionEventKind::ContextCleared
            | SessionEventKind::CommandsReported { .. }
            | SessionEventKind::ApprovalAnsweredElsewhere { .. } => None,
        };

        if let Some(mut record) = record {
            self.generated_images.observe(&record);
            record.generated_image = None;
            let publication = self
                .cache
                .record_session_event(record, revision, observation_epoch);
            self.broadcast(publication);
        }
    }

    /// Retain the normalized items once. The read result is transient; sessions
    /// retain only the separate turn lifecycle states.
    pub(in crate::app::tasks) fn accept_history_page(
        &self,
        conversation: &Conversation,
        page: &TurnPage,
        base_revision: u64,
        cursor: Option<&str>,
    ) -> TaskHistoryPage {
        let mut history = Conversation {
            turns: page.turns.clone(),
            ..conversation.clone()
        };
        history.turns.reverse();
        let mut by_turn = HashMap::<String, Vec<TaskEventRecord>>::new();
        for mut event in thread_events(&history) {
            self.generated_images.observe(&event);
            event.generated_image = None;
            if let Some(turn_id) = task_event_turn_id(&event) {
                by_turn.entry(turn_id.to_string()).or_default().push(event);
            }
        }
        self.cache
            .accept_page(&conversation.id, page, by_turn, base_revision, cursor)
    }

    pub(in crate::app::tasks) fn replace_conversation(&self, thread_id: &str) {
        self.cache.replace_conversation(thread_id);
    }

    pub(in crate::app::tasks) fn observed_final_answer(
        &self,
        thread_id: &str,
        turn_id: &str,
        observation_epoch: u64,
    ) -> Option<String> {
        self.cache
            .observed_final_answer(thread_id, turn_id, observation_epoch)
    }

    pub(in crate::app::tasks) fn cached_history_page(
        &self,
        thread_id: &str,
        cursor: &TaskHistoryCursor,
    ) -> Option<TaskHistoryPage> {
        self.cache.cached_page(thread_id, cursor)
    }

    pub(in crate::app::tasks) fn trim(&self, thread_id: &str) {
        self.cache.trim(thread_id);
    }

    pub(in crate::app::tasks) fn begin_history_request(&self, thread_id: &str) -> u64 {
        self.cache.begin_history_request(thread_id)
    }

    pub(in crate::app::tasks) fn finish_history_request(
        &self,
        thread_id: &str,
        request: u64,
        turn_id: Option<&str>,
    ) {
        self.cache
            .finish_history_request(thread_id, request, turn_id);
    }

    pub(in crate::app::tasks) fn subscribe(&self) -> broadcast::Receiver<TaskEventPublication> {
        self.sender.subscribe()
    }

    /// Publish a Caffold-owned projection event such as an approval lifecycle
    /// or local failure. This does not claim provider-session causality.
    pub(in crate::app::tasks) fn publish_local(
        &self,
        event: TaskEventRecord,
    ) -> TaskEventPublication {
        let event = self.record_local(event);
        self.broadcast(event.clone());
        event
    }

    /// Publish a report accepted from the provider's live session.
    #[cfg(test)]
    pub(in crate::app::tasks) fn publish_provider_lifecycle(
        &self,
        event: TaskEventRecord,
        session_revision: u64,
    ) -> TaskEventPublication {
        let event = self.record_inner(
            event,
            TaskEventObservationSource::ProviderLifecycle,
            Some(session_revision),
        );
        self.broadcast(event.clone());
        event
    }

    /// Publish a user item after the adapter accepted it and supplied its exact
    /// identity. Provider lifecycle/history may later hand off that same item.
    pub(in crate::app::tasks) fn publish_accepted_submission(
        &self,
        event: TaskEventRecord,
        session_revision: Option<u64>,
    ) -> TaskEventPublication {
        let event = self.record_inner(
            event,
            TaskEventObservationSource::AcceptedSubmission,
            session_revision,
        );
        self.broadcast(event.clone());
        event
    }

    pub(in crate::app::tasks) fn record_local(
        &self,
        event: TaskEventRecord,
    ) -> TaskEventPublication {
        self.record_inner(event, TaskEventObservationSource::LocalProjection, None)
    }

    fn record_inner(
        &self,
        mut event: TaskEventRecord,
        source: TaskEventObservationSource,
        session_revision: Option<u64>,
    ) -> TaskEventPublication {
        self.generated_images.observe(&event);
        event.generated_image = None;
        self.cache
            .record_observation(event, source, session_revision)
    }

    pub(in crate::app::tasks) fn broadcast(&self, event: TaskEventPublication) {
        let _ = self.sender.send(event);
    }

    #[cfg(test)]
    pub(in crate::app::tasks) fn for_thread(&self, thread_id: &str) -> Vec<TaskEventRecord> {
        self.cache.for_thread(thread_id)
    }

    #[cfg(test)]
    pub(in crate::app::tasks) fn snapshot_for_thread(&self, thread_id: &str) -> TaskEventSnapshot {
        self.cache.snapshot_for_thread(thread_id)
    }

    #[cfg(test)]
    pub(in crate::app::tasks) fn fully_observed_turns(&self, thread_id: &str) -> HashSet<String> {
        self.cache.fully_observed_turns(thread_id)
    }

    pub(in crate::app::tasks) fn invalidate_continuity(&self, thread_id: &str) {
        self.cache.invalidate_continuity(thread_id);
    }

    /// Let the next history read decide what one turn holds, though the live
    /// stream observed all of it.
    pub(in crate::app::tasks) fn release_live_turn(&self, thread_id: &str, turn_id: &str) {
        self.cache.release_live_turn(thread_id, turn_id);
    }

    pub(in crate::app::tasks) fn generated_images(&self) -> &GeneratedImageStore {
        &self.generated_images
    }

    pub(in crate::app::tasks) fn remove_thread(&self, thread_id: &str) {
        self.cache.remove_thread(thread_id);
        self.generated_images.remove_thread(thread_id);
    }
}

/// Compose current Caffold-owned approval requests into a conversation view.
///
/// The runtime request store owns current answerability. Exact identity keeps
/// an already projected request in place while the runtime-owned record owns
/// conflicting request fields. This is deliberately not provider-history
/// reconciliation.
pub(in crate::app::tasks) fn compose_pending_approval_events(
    mut events: Vec<TaskEventRecord>,
    pending: Vec<TaskEventRecord>,
) -> Vec<TaskEventRecord> {
    let mut index_by_id = events
        .iter()
        .enumerate()
        .map(|(index, event)| (event.id.clone(), index))
        .collect::<HashMap<_, _>>();
    for request in pending {
        if let Some(index) = index_by_id.get(&request.id).copied() {
            let position = events[index].position;
            events[index] = project_primary_record(request, events[index].clone(), position);
        } else {
            index_by_id.insert(request.id.clone(), events.len());
            events.push(request);
        }
    }
    events
}

fn advance_cached_observation(
    existing: &TaskEventObservation,
    incoming: TaskEventRecord,
    incoming_source: TaskEventObservationSource,
    incoming_session_revision: Option<u64>,
) -> (TaskEventRecord, TaskEventObservationSource, Option<u64>) {
    let position = existing.event.position;
    let incoming_owns_projection = match (existing.source, incoming_source) {
        (_, TaskEventObservationSource::ProviderHistory) => {
            unreachable!("history enters through the turn extent owner")
        }
        (
            TaskEventObservationSource::ProviderHistory,
            TaskEventObservationSource::ProviderLifecycle,
        ) => {
            !provider_revision_is_older(existing.session_revision, incoming_session_revision)
                && !provider_lifecycle_regresses(&existing.event, &incoming)
        }
        (
            TaskEventObservationSource::ProviderHistory,
            TaskEventObservationSource::AcceptedSubmission
            | TaskEventObservationSource::LocalProjection,
        ) => false,
        (
            TaskEventObservationSource::ProviderLifecycle,
            TaskEventObservationSource::ProviderLifecycle,
        ) => {
            !provider_revision_is_older(existing.session_revision, incoming_session_revision)
                && !provider_lifecycle_regresses(&existing.event, &incoming)
        }
        (
            TaskEventObservationSource::AcceptedSubmission,
            TaskEventObservationSource::ProviderLifecycle,
        ) => true,
        (
            TaskEventObservationSource::ProviderLifecycle,
            TaskEventObservationSource::AcceptedSubmission,
        ) => false,
        (
            TaskEventObservationSource::LocalProjection,
            TaskEventObservationSource::ProviderLifecycle
            | TaskEventObservationSource::AcceptedSubmission,
        ) => true,
        (
            TaskEventObservationSource::AcceptedSubmission,
            TaskEventObservationSource::LocalProjection,
        )
        | (
            TaskEventObservationSource::ProviderLifecycle,
            TaskEventObservationSource::LocalProjection,
        ) => false,
        (
            TaskEventObservationSource::AcceptedSubmission,
            TaskEventObservationSource::AcceptedSubmission,
        )
        | (
            TaskEventObservationSource::LocalProjection,
            TaskEventObservationSource::LocalProjection,
        ) => true,
    };

    if incoming_owns_projection {
        let session_revision = if existing.source == incoming_source {
            max_optional_revision(existing.session_revision, incoming_session_revision)
        } else {
            incoming_session_revision
        };
        (
            project_primary_record(incoming, existing.event.clone(), position),
            incoming_source,
            session_revision,
        )
    } else {
        (
            project_primary_record(existing.event.clone(), incoming, position),
            existing.source,
            existing.session_revision,
        )
    }
}

fn max_optional_revision(left: Option<u64>, right: Option<u64>) -> Option<u64> {
    match (left, right) {
        (Some(left), Some(right)) => Some(left.max(right)),
        (Some(revision), None) | (None, Some(revision)) => Some(revision),
        (None, None) => None,
    }
}

fn provider_revision_is_older(existing: Option<u64>, incoming: Option<u64>) -> bool {
    existing
        .zip(incoming)
        .is_some_and(|(existing, incoming)| incoming < existing)
}

fn provider_lifecycle_regresses(existing: &TaskEventRecord, incoming: &TaskEventRecord) -> bool {
    match existing.activity_status {
        None | Some(ActivityStatus::InProgress) => false,
        Some(terminal) => incoming.activity_status != Some(terminal),
    }
}

/// Project one exact identity with an explicitly chosen field owner.
///
/// `primary` owns conflicting presentation and payload fields. `supplemental`
/// may fill fields the owner did not supply, contribute direct observation
/// evidence, and retain a generated asset under the same identity.
fn project_primary_record(
    mut primary: TaskEventRecord,
    supplemental: TaskEventRecord,
    position: TaskEventPosition,
) -> TaskEventRecord {
    let observed_ms = match (primary.observed_ms, supplemental.observed_ms) {
        (Some(existing), Some(incoming)) => Some(existing.min(incoming)),
        (Some(observed), None) | (None, Some(observed)) => Some(observed),
        (None, None) => None,
    };
    let supplemental_generated_image = supplemental.generated_image;
    let supplemental_activity_status = supplemental.activity_status;
    primary.payload = match (primary.payload.take(), supplemental.payload) {
        (Some(JsonValue::Object(mut primary)), Some(JsonValue::Object(supplemental))) => {
            for (name, value) in supplemental {
                primary.entry(name).or_insert(value);
            }
            Some(JsonValue::Object(primary))
        }
        (None, supplemental) => supplemental,
        (primary, _) => primary,
    };
    primary.position = position;
    primary.observed_ms = observed_ms;
    primary.activity_status = primary.activity_status.or(supplemental_activity_status);
    primary.generated_image = primary.generated_image.or(supplemental_generated_image);
    primary
}

pub(in crate::app::tasks) fn sort_task_events(events: &mut [TaskEventRecord]) {
    events.sort_by(|left, right| {
        left.position
            .anchor_ms
            .cmp(&right.position.anchor_ms)
            .then_with(|| left.position.index.cmp(&right.position.index))
    });
}

/// Every event a conversation's own history implies.
///
/// This is the provider-history read: what the agent says happened, rendered
/// as the records the interface shows. Live events carry the same identities,
/// so a turn watched as it ran and the same turn read back later are one
/// timeline rather than two.
pub(in crate::app::tasks) fn thread_events(conversation: &Conversation) -> Vec<TaskEventRecord> {
    let task_id = conversation.id.as_str();
    let mut events = Vec::new();
    let conversation_activity_ms = conversation
        .recency_at_ms
        .unwrap_or(conversation.updated_at_ms)
        .max(conversation.created_at_ms);
    let turns = conversation.turns.as_slice();
    let mut previous_turn_ms = conversation.created_at_ms.saturating_sub(1);
    for (turn_index, turn) in turns.iter().enumerate() {
        let turn_id = turn.id.as_str();
        // A turn with no time of its own still has to land after the turn
        // before it, or the conversation reorders itself on reload.
        let minimum_turn_ms = if turn_index == 0 {
            conversation.created_at_ms
        } else {
            previous_turn_ms.saturating_add(1)
        };
        let inferred_ms = if turn_index + 1 == turns.len() {
            conversation_activity_ms.max(minimum_turn_ms)
        } else {
            minimum_turn_ms
        };
        // A turn timestamp is direct agent evidence and may legitimately be
        // older than the moment an adapter attached to the conversation. The
        // conversation-level clock is only a fallback when the turn has no
        // timestamp of its own.
        let timeline_ms = turn
            .started_at_ms
            .or(turn.completed_at_ms)
            .unwrap_or(inferred_ms);

        if turn.started_at_ms.is_some() {
            events.push(turn_started_event(
                task_id,
                &TurnState::from(turn),
                timeline_ms,
            ));
        }
        for item in &turn.items {
            if let Some(mut event) = task_event_from_item(task_id, turn_id, timeline_ms, item) {
                // Provider order owns placement. An item-level provider clock,
                // when present, is separate display evidence; without one the
                // turn anchor must not be presented as every item's time.
                event.observed_ms = item.observed_at_ms;
                events.push(event);
            }
        }

        // A terminal outcome can survive without a timestamp. Keep its
        // position in history without presenting an inferred clock as observed.
        if turn.status != TurnStatus::InProgress {
            let completed_ms = turn.completed_at_ms.unwrap_or(timeline_ms).max(timeline_ms);

            let mut completed = turn_completed_event(task_id, &TurnState::from(turn), completed_ms);
            if turn.completed_at_ms.is_none() {
                completed.observed_ms = None;
            }

            events.push(completed);
            previous_turn_ms = completed_ms;
        } else {
            previous_turn_ms = timeline_ms;
        }
    }
    assign_anchor_indexes_in_current_order(&mut events);
    events
}

fn assign_anchor_indexes_in_current_order(events: &mut [TaskEventRecord]) {
    let mut next_index_by_anchor = HashMap::<u64, u32>::new();
    for event in events {
        let next_index = next_index_by_anchor
            .entry(event.position.anchor_ms)
            .or_default();
        event.position.index = *next_index;
        *next_index = next_index.saturating_add(1);
    }
}

/// A turn beginning, from history or from the agent saying so live.
///
/// Both paths build the same identity and the same payload, so the two records
/// are one record however the turn was observed.
pub(in crate::app::tasks) fn turn_started_event(
    task_id: &str,
    turn: &TurnState,
    started_ms: u64,
) -> TaskEventRecord {
    let turn_id = turn.id.as_str();
    let mut event = task_event_record(
        task_id,
        &format!("{turn_id}:started"),
        "turn_started",
        "Turn started",
        Some(json!({
            "taskId": task_id,
            "turnId": turn_id,
            "origin": turn_origin_payload(&turn.origin),
        })),
        started_ms,
    );
    // A turn's own start opens the group the turn's items sort into.
    event.position.index = 0;
    event
}

pub(in crate::app::tasks) fn turn_completed_event(
    task_id: &str,
    turn: &TurnState,
    completed_ms: u64,
) -> TaskEventRecord {
    let summary = match turn.status {
        TurnStatus::Failed => "Turn failed",
        TurnStatus::Interrupted => "Turn interrupted",
        TurnStatus::Completed => "Turn completed",
        TurnStatus::InProgress => "Turn updated",
    };
    task_event_record(
        task_id,
        &format!("{}:completed", turn.id),
        "turn_completed",
        summary,
        Some(json!({
            "taskId": task_id,
            "turnId": turn.id,
            "status": turn.status,
            "origin": turn_origin_payload(&turn.origin),
        })),
        completed_ms,
    )
}

/// One conversation item, as the interface receives it.
///
/// Every item event carries the same identity and the same status, so a surface
/// can say that something is happening without first knowing which kind of item
/// it is looking at. What each kind adds is what its own surface draws.
///
/// `None` means there is nothing to show: an agent announces a message or a
/// piece of reasoning before writing any of it, and an empty bubble is worse
/// than waiting for the words.
pub(in crate::app::tasks) fn task_event_from_item(
    task_id: &str,
    turn_id: &str,
    anchor_ms: u64,
    item: &ConversationItem,
) -> Option<TaskEventRecord> {
    let identity = json!({
        "taskId": task_id,
        "turnId": turn_id,
        "itemId": item.id,
        "status": item.status,
    });

    let (event_type, summary, extra, generated_image) = match &item.kind {
        ItemKind::UserMessage { text, content } => {
            // A prompt Caffold sent carries the ambient browser state Caffold
            // wrapped around it. Unwrapping here keeps the conversation showing
            // what the person actually typed.
            let text = strip_ambient_browser_context(text);
            // A prompt delivered on an agent's behalf shows its message, and
            // the block naming the sender travels beside it.
            let sent = SentPrompt::read(text);
            let text = sent.as_ref().map_or(text, |sent| sent.body);
            let images = content.iter().any(|entry| {
                matches!(
                    entry,
                    MessageContent::Image { .. } | MessageContent::LocalImage { .. }
                )
            });
            if text.trim().is_empty() && !images {
                return None;
            }
            let mut extra = json!({ "text": text, "content": message_content_payload(content) });
            if let Some(sent) = sent {
                extra["sentByAgent"] = json!(sent);
            }
            ("user_message", "User prompt".to_string(), extra, None)
        }
        ItemKind::AssistantMessage {
            text,
            phase,
            suggested_prompts,
        } => {
            if text.trim().is_empty() && suggested_prompts.is_empty() {
                return None;
            }
            (
                "assistant_message",
                "Assistant response".to_string(),
                json!({
                    "text": text,
                    "phase": phase,
                    "suggestedPrompts": suggested_prompts_payload(suggested_prompts),
                }),
                None,
            )
        }
        ItemKind::Reasoning { summary, content } => {
            if summary.is_empty() && content.is_empty() {
                return None;
            }
            let label = if summary.is_empty() && !content.is_empty() {
                "Reasoning"
            } else {
                "Reasoning summary"
            };
            (
                "reasoning",
                label.to_string(),
                json!({ "summary": summary, "content": content }),
                None,
            )
        }
        ItemKind::Plan { text } => {
            if text.trim().is_empty() {
                return None;
            }
            (
                "plan",
                "Plan updated".to_string(),
                json!({ "text": text }),
                None,
            )
        }
        ItemKind::CommandExecution(command) => {
            let mut payload = json!({
                "command": command.command,
                "cwd": command.cwd,
                "output": command.output,
                "exitCode": command.exit_code,
                "durationMs": command.duration_ms,
            });
            if command.output_truncated {
                payload["outputTruncated"] = json!(true);
            }
            if let Some(background_task) = command.background_task.as_ref()
                && let Some(payload) = payload.as_object_mut()
            {
                payload.insert(
                    "backgroundTask".to_string(),
                    background_task_payload(background_task),
                );
            }
            (
                "command_execution",
                format!("Command {}", activity_word(item.status)),
                payload,
                None,
            )
        }
        ItemKind::Failure { text } => {
            if text.trim().is_empty() {
                return None;
            }
            (
                "agent_failure",
                "Agent failure".to_string(),
                json!({ "text": text }),
                None,
            )
        }
        ItemKind::FileChange { paths } => (
            "file_change",
            format!("File changes: {}", paths.len()),
            json!({ "paths": paths }),
            None,
        ),
        ItemKind::GeneratedImage(image) => (
            "generated_image",
            if image.is_available() {
                "Image generated".to_string()
            } else {
                "Generating image".to_string()
            },
            json!({
                "revisedPrompt": image.revised_prompt,
                "available": image.is_available(),
                "name": GENERATED_IMAGE_NAME,
            }),
            GeneratedImageObservation::for_item(&item.id, image),
        ),
        ItemKind::ToolCall(call) => (
            "tool_call",
            format!("{}: {}", call.name, activity_word(item.status)),
            json!({
                "name": call.name,
                "server": call.server,
                "input": call.input,
                "result": tool_result_payload(&call.result),
                "durationMs": call.duration_ms,
                "imagePath": call.image_path,
            }),
            None,
        ),
        ItemKind::ContextCompaction => (
            "context_compaction",
            match item.status {
                ActivityStatus::InProgress => "Compacting context",
                ActivityStatus::Completed => "Context compacted",
                ActivityStatus::Failed => "Context compaction failed",
                ActivityStatus::Declined => "Context compaction declined",
            }
            .to_string(),
            json!({}),
            None,
        ),
        ItemKind::Wait {
            requested_ms,
            waited_ms,
        } => (
            "wait",
            match item.status {
                ActivityStatus::InProgress => "Waiting",
                ActivityStatus::Completed => "Waited",
                ActivityStatus::Failed => "Wait failed",
                ActivityStatus::Declined => "Wait declined",
            }
            .to_string(),
            json!({ "requestedMs": requested_ms, "waitedMs": waited_ms }),
            None,
        ),
        ItemKind::OtherWork { name } => (
            "other_work",
            format!("{name}: {}", activity_word(item.status)),
            json!({ "name": name }),
            None,
        ),
    };

    let mut event = task_event_record(
        task_id,
        &format!("{turn_id}:{}", item.id),
        event_type,
        &summary,
        Some(merged_payload(identity, extra)),
        anchor_ms,
    );
    event.activity_status = Some(item.status);
    event.generated_image = generated_image;
    Some(event)
}

/// Turn provenance as internal event metadata.
///
/// The raw agent prompt deliberately stops at the agent model boundary. It is
/// retained there so an unsupported field does not destroy evidence, but an
/// event consumed by the interface carries only what is already understood.
fn turn_origin_payload(origin: &TurnOrigin) -> JsonValue {
    match origin {
        TurnOrigin::User => json!({ "type": "user" }),
        TurnOrigin::BackgroundTask(task) => merged_payload(
            json!({ "type": "backgroundTask" }),
            background_task_payload(task),
        ),
        TurnOrigin::Unknown => json!({ "type": "unknown" }),
    }
}

fn background_task_payload(task: &BackgroundTask) -> JsonValue {
    let mut payload = serde_json::Map::new();
    for (name, value) in [
        ("taskId", &task.task_id),
        ("toolUseId", &task.tool_use_id),
        ("status", &task.status),
        ("outputFile", &task.output_file),
        ("summary", &task.summary),
    ] {
        if let Some(value) = value {
            payload.insert(name.to_string(), JsonValue::String(value.clone()));
        }
    }
    JsonValue::Object(payload)
}

/// An approval the agent is waiting on, as the interface asks it.
///
/// The driver has already written this for a person to read, so the payload is
/// the request itself: what is being asked, the specifics worth checking, and
/// the answers this request accepts.
/// A question an agent is blocked on, and what the reviewer said about it.
///
/// `reviewed` is present whenever Caffold's reviewer answered, including when
/// its answer was not sure enough to stand in for a person's. A person cannot
/// improve rules they cannot see the effect of.
pub(in crate::app::tasks) fn approval_requested_event(
    task_id: &str,
    request: &ApprovalRequest,
    anchor_ms: u64,
    reviewed: Option<&Judgement>,
) -> TaskEventRecord {
    let detail = &request.detail;
    let mut event = task_event_record(
        task_id,
        &format!("approval_requested:{}", request.id),
        "approval_requested",
        &request.title,
        Some(json!({
            "taskId": task_id,
            "turnId": request.turn_id,
            "itemId": request.item_id,
            "approvalId": request.id,
            "title": request.title,
            "reason": request.reason,
            "command": detail.command,
            "cwd": detail.cwd,
            "networkEndpoint": detail.network_endpoint,
            "permissions": detail.permissions,
            "grantRoot": detail.grant_root,
            "environment": detail.environment,
            "tool": detail.tool,
            "decisions": request.decisions,
            "reviewed": reviewed.map(|judgement| json!({
                "provider": judgement.provider.name(),
                "concern": judgement.concern,
                "allows": judgement.allows,
            })),
        })),
        anchor_ms,
    );
    event.scope = TaskEventScope::Identity;
    event
}

/// An approval that is no longer pending, and who ended it.
///
/// `reviewed` is present only when Caffold's reviewer answered instead of a
/// person, which is the one thing a reader cannot tell from the outcome alone.
pub(in crate::app::tasks) fn approval_resolved_event(
    task_id: &str,
    request: &ApprovalRequest,
    outcome: ApprovalOutcome,
    reviewed: Option<&Judgement>,
) -> TaskEventRecord {
    let summary = match (outcome, reviewed) {
        // The conversation shows this one line for how a request ended, so it
        // is where a request Caffold answered has to say so. A judgement rides
        // here only when it allowed the request, and the line carries how much
        // reason the model found to ask, because a request that leaves no card
        // leaves no other way to see how close it came to being one.
        (ApprovalOutcome::Decided(_), Some(judgement)) => format!(
            "Approved by {} \u{b7} {:.0}% concern",
            judgement.provider.name(),
            judgement.concern * 100.0
        ),
        (ApprovalOutcome::Decided(_), None) => "Approval answered".to_string(),
        (ApprovalOutcome::AnsweredElsewhere, _) => "Approval answered elsewhere".to_string(),
        (ApprovalOutcome::Expired, _) => "Approval expired".to_string(),
        (ApprovalOutcome::Unavailable, _) => "Approval unavailable".to_string(),
    };
    task_event_record(
        task_id,
        &format!("approval_resolved:{}", request.id),
        "approval_resolved",
        &summary,
        Some(json!({
            "taskId": task_id,
            "turnId": request.turn_id,
            "approvalId": request.id,
            "outcome": outcome.as_str(),
            "reviewed": reviewed.map(|judgement| json!({
                "provider": judgement.provider.name(),
                "concern": judgement.concern,
                "allows": judgement.allows,
            })),
        })),
        now_ms(),
    )
}

/// A prompt an agent adapter has accepted, under the identity it reports.
///
/// Live updates and history use this same item identity, so either may arrive
/// before this event and exact identity merging still produces one message.
/// Its provisional position is when Caffold observed the submission; waiting
/// for the adapter to return its identity must not move it behind the answer.
pub(in crate::app::tasks) fn accepted_user_message_event(
    task_id: &str,
    turn_id: &str,
    item: &ConversationItem,
    observed_ms: u64,
) -> TaskEventRecord {
    task_event_from_item(task_id, turn_id, observed_ms, item)
        .expect("an accepted prompt is a displayable user message")
}

/// One record, in the shape the interface reads every event in.
///
/// The identifier is scoped to its thread so that events from two Tasks cannot
/// collide in a cache or a merge.
pub(in crate::app::tasks) fn task_event_record(
    task_id: &str,
    event_id: &str,
    event_type: &str,
    summary: &str,
    payload: Option<JsonValue>,
    anchor_ms: u64,
) -> TaskEventRecord {
    TaskEventRecord {
        id: format!("{task_id}:{event_id}"),
        task_id: task_id.to_string(),
        event_type: event_type.to_string(),
        scope: TaskEventScope::History,
        summary: summary.to_string(),
        payload,
        position: TaskEventPosition::at(anchor_ms),
        observed_ms: Some(anchor_ms),
        activity_status: None,
        generated_image: None,
    }
}

pub(in crate::app::tasks) fn task_event_turn_id(event: &TaskEventRecord) -> Option<&str> {
    event
        .payload
        .as_ref()
        .and_then(|payload| payload.get("turnId"))
        .and_then(JsonValue::as_str)
}

/// The filename the browser saves a generated image under.
const GENERATED_IMAGE_NAME: &str = "Generated image.png";

fn activity_word(status: ActivityStatus) -> &'static str {
    match status {
        ActivityStatus::InProgress => "running",
        ActivityStatus::Completed => "completed",
        ActivityStatus::Failed => "failed",
        ActivityStatus::Declined => "declined",
    }
}

fn message_content_payload(content: &[MessageContent]) -> Vec<JsonValue> {
    content
        .iter()
        .map(|entry| match entry {
            MessageContent::Text { text } => json!({ "type": "text", "text": text }),
            MessageContent::Image { url } => json!({ "type": "image", "url": url }),
            MessageContent::LocalImage { path } => json!({ "type": "localImage", "path": path }),
        })
        .collect()
}

fn suggested_prompts_payload(prompts: &[SuggestedPrompt]) -> Vec<JsonValue> {
    prompts
        .iter()
        .map(|prompt| json!({ "label": prompt.label, "prompt": prompt.prompt }))
        .collect()
}

fn tool_result_payload(parts: &[ToolResultPart]) -> Vec<JsonValue> {
    parts
        .iter()
        .map(|part| match part {
            ToolResultPart::Text(text) => json!({ "type": "text", "text": text }),
            ToolResultPart::Json(value) => json!({ "type": "json", "value": value }),
            ToolResultPart::Binary { media_type } => {
                json!({ "type": "binary", "mediaType": media_type })
            }
        })
        .collect()
}

/// The identity every item event carries, plus what its own kind adds.
fn merged_payload(mut identity: JsonValue, extra: JsonValue) -> JsonValue {
    if let (Some(identity), JsonValue::Object(extra)) = (identity.as_object_mut(), extra) {
        identity.extend(extra);
    }
    identity
}

/// The prompt a person typed, with the ambient state Caffold wrapped around it.
///
/// Caffold sends in-app browser context along with a prompt so the agent can
/// see what the person was looking at. That block is Caffold's own addition, so
/// Caffold takes it back off before showing the prompt.
pub(in crate::app::tasks) fn strip_ambient_browser_context(text: &str) -> &str {
    const LEGACY_PREFIX: &str =
        "This block is automatically supplied ambient UI state, not part of the user's request.";
    const STRUCTURED_PREFIX: &str = "<in-app-browser-context source=\"ambient-ui-state\">";
    let trimmed = text.trim_start();
    let ambient_start = trimmed
        .find(STRUCTURED_PREFIX)
        .or_else(|| trimmed.find(LEGACY_PREFIX));
    let Some(ambient_start) = ambient_start else {
        return text;
    };
    let ambient = &trimmed[ambient_start..];

    for marker in ["## My request for Codex:", "My request for Codex:"] {
        if let Some(start) = ambient.rfind(marker) {
            let request = ambient[start + marker.len()..].trim();
            if !request.is_empty() {
                return request;
            }
        }
    }
    text
}

pub(in crate::app::tasks) fn non_empty_string(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
}

pub(in crate::app::tasks) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent;
    use crate::agent::BackgroundWork;
    use crate::agent::codex::{CodexThread, conversation_item, response_item};
    use crate::agent::{CommandExecution, ThreadStatus};
    use crate::app::tasks::test_support::codex_report;

    /// A conversation decoded the way the adapter decodes a real response, so a
    /// test cannot assert against a shape the adapter would have rejected.
    fn conversation(thread: JsonValue) -> Conversation {
        let thread: CodexThread =
            serde_json::from_value(thread).expect("the fixture decodes as a Codex thread");
        Conversation::from(&thread)
    }

    /// The prompt text a user message reaches the conversation with.
    ///
    /// Caffold wraps ambient browser state around a prompt before sending it,
    /// so what a person sees back is what survives unwrapping.
    fn prompt_text(item: JsonValue) -> String {
        let item = json!({
            "type": "userMessage",
            "id": "item_prompt",
            "content": item["content"],
        });
        let event = codex_item_event("turn_1", 1, ActivityStatus::Completed, item)
            .expect("a prompt reaches the conversation");
        event.payload.expect("a user message payload")["text"]
            .as_str()
            .expect("prompt text")
            .to_string()
    }

    /// One Codex item, rendered the way a live notification renders it.
    fn codex_item_event(
        turn_id: &str,
        anchor_ms: u64,
        reported: ActivityStatus,
        item: JsonValue,
    ) -> Option<TaskEventRecord> {
        let item = codex_item(reported, item)?;
        task_event_from_item("thread_1", turn_id, anchor_ms, &item)
    }

    fn codex_item(reported: ActivityStatus, item: JsonValue) -> Option<ConversationItem> {
        conversation_item(&item, reported)
    }

    fn provider_lifecycle_observation(
        event: TaskEventRecord,
        session_revision: u64,
    ) -> TaskEventObservation {
        TaskEventObservation {
            event,
            publication_revision: session_revision,
            session_revision: Some(session_revision),
            source: TaskEventObservationSource::ProviderLifecycle,
        }
    }

    fn accepted_observation(event: TaskEventRecord) -> TaskEventObservation {
        TaskEventObservation {
            event,
            publication_revision: 1,
            session_revision: None,
            source: TaskEventObservationSource::AcceptedSubmission,
        }
    }

    #[tokio::test]
    async fn codex_notifications_publish_live_task_status() {
        let events = TaskEvents::default();
        let mut receiver = events.subscribe();

        events.publish_session_event(
            &codex_report(
                "turn/started",
                json!({
                    "threadId": "thread_1",
                    "turn": {
                        "id": "turn_1",
                        "status": "inProgress",
                        "startedAt": 1_750_000_000.25
                    }
                }),
            )
            .await,
            2,
            1,
        );
        let started = receiver.try_recv().unwrap().event;
        assert_eq!(started.task_id, "thread_1");
        assert_eq!(started.event_type, "turn_started");
        assert_eq!(started.position.anchor_ms, 1_750_000_000_250);
        let payload = started.payload.as_ref().unwrap();
        assert_eq!(payload["taskId"], "thread_1");
        assert_eq!(payload["turnId"], "turn_1");

        events.publish_session_event(
            &codex_report(
                "item/started",
                json!({
                    "threadId": "thread_1",
                    "turnId": "turn_1",
                    "startedAtMs": 1_750_000_001_000_u64,
                    "item": {
                        "id": "command_1",
                        "type": "commandExecution",
                        "command": "cargo test",
                        "cwd": "/tmp/project",
                        "status": "inProgress"
                    }
                }),
            )
            .await,
            3,
            1,
        );
        let command_started = receiver.try_recv().unwrap().event;
        assert_eq!(command_started.event_type, "command_execution");
        assert_eq!(command_started.position.anchor_ms, 1_750_000_000_250);
        assert_eq!(command_started.observed_ms, Some(1_750_000_001_000));
        assert_eq!(
            command_started.payload.as_ref().unwrap()["status"],
            "inProgress"
        );
        let cached_command = events
            .for_thread("thread_1")
            .into_iter()
            .find(|event| event.id == command_started.id)
            .expect("published commands are cached without an SSE consumer");
        assert_eq!(cached_command.event_type, "command_execution");

        events.publish_session_event(
            &codex_report(
                "item/started",
                json!({
                    "threadId": "thread_1",
                    "turnId": "turn_1",
                    "startedAtMs": 1_750_000_002_000_u64,
                    "item": {
                        "id": "reasoning_1",
                        "type": "reasoning",
                        "summary": [],
                        "content": []
                    }
                }),
            )
            .await,
            4,
            1,
        );
        // Codex announces reasoning before writing any of it, and an empty
        // bubble is worse than waiting for the words.
        assert!(receiver.try_recv().is_err());

        events.publish_session_event(
            &codex_report(
                "item/completed",
                json!({
                    "threadId": "thread_1",
                    "turnId": "turn_1",
                    "completedAtMs": 1_750_000_003_000_u64,
                    "item": {
                        "id": "reasoning_1",
                        "type": "reasoning",
                        "summary": ["Checked the current behavior."],
                        "content": []
                    }
                }),
            )
            .await,
            5,
            1,
        );
        let reasoning_completed = receiver.try_recv().unwrap().event;
        assert_eq!(reasoning_completed.event_type, "reasoning");
        // The entry still belongs where the item started, not where it ended.
        assert_eq!(reasoning_completed.position.anchor_ms, 1_750_000_000_250);
        assert_eq!(reasoning_completed.observed_ms, Some(1_750_000_003_000));
        assert_eq!(
            reasoning_completed.payload.as_ref().unwrap()["status"],
            "completed"
        );

        events.publish_session_event(
            &codex_report(
                "thread/status/changed",
                json!({
                    "threadId": "thread_1",
                    "status": { "type": "active", "activeFlags": [] }
                }),
            )
            .await,
            6,
            1,
        );
        let status = receiver.try_recv().unwrap().event;
        assert_eq!(status.task_id, "thread_1");
        assert_eq!(status.event_type, "thread_status_changed");
        assert_eq!(status.payload.as_ref().unwrap()["status"], "running");

        events.publish_session_event(
            &codex_report(
                "turn/completed",
                json!({
                    "threadId": "thread_1",
                    "turn": {
                        "id": "turn_1",
                        "status": "completed",
                        "completedAt": 1_750_000_004.5
                    }
                }),
            )
            .await,
            7,
            1,
        );
        let completed = receiver.try_recv().unwrap().event;
        assert_eq!(completed.event_type, "turn_completed");
        assert_eq!(completed.position.anchor_ms, 1_750_000_004_500);
    }

    #[test]
    fn independent_activity_publishes_the_existing_task_status_event() {
        let events = TaskEvents::default();
        let mut receiver = events.subscribe();

        events.publish_session_event(
            &SessionEvent {
                thread_id: "claude-thread".to_string(),
                kind: SessionEventKind::ActivityChanged {
                    status: ThreadStatus::Active {
                        active_flags: Vec::new(),
                    },
                },
            },
            1,
            1,
        );

        let status = receiver.try_recv().expect("published status").event;
        assert_eq!(status.task_id, "claude-thread");
        assert_eq!(status.event_type, "thread_status_changed");
        assert_eq!(status.payload.expect("status payload")["status"], "running");
    }

    #[test]
    fn task_event_wire_contract_separates_position_from_observed_time() {
        let mut event = task_event_record(
            "thread_1",
            "item_1",
            "assistant_message",
            "Assistant message",
            None,
            100,
        );
        event.position.index = 3;
        event.observed_ms = None;

        let value = serde_json::to_value(event).expect("serialize task event");

        assert_eq!(value["position"]["anchorMs"], 100);
        assert_eq!(value["position"]["index"], 3);
        assert!(value["observedMs"].is_null());
        assert!(value.get("createdMs").is_none());
        assert!(value.get("sortIndex").is_none());
        assert!(value.get("updatedMs").is_none());
    }

    /// One item from Codex's raw model-output stream, which reports work that
    /// has already happened.
    fn codex_response_event(
        turn_id: &str,
        anchor_ms: u64,
        item: JsonValue,
    ) -> Option<TaskEventRecord> {
        let item = response_item(&item)?;
        task_event_from_item("thread_1", turn_id, anchor_ms, &item)
    }

    #[test]
    fn a_message_carries_the_prompts_its_agent_suggested() {
        let answer = codex_item_event(
            "turn_1",
            100,
            ActivityStatus::Completed,
            json!({
                "type": "agentMessage",
                "id": "answer",
                "text": "Done.\n\n- :codex-followup[Next]{prompt=\"Do the next thing.\"}",
            }),
        )
        .expect("an answer is an event");
        let payload = answer.payload.expect("an answer has a payload");
        assert_eq!(payload["text"], "Done.");
        assert_eq!(
            payload["suggestedPrompts"],
            json!([{ "label": "Next", "prompt": "Do the next thing." }])
        );

        let suggestions_only = codex_item_event(
            "turn_1",
            100,
            ActivityStatus::Completed,
            json!({
                "type": "agentMessage",
                "id": "suggestions",
                "text": "- :codex-followup[Next]{prompt=\"Do the next thing.\"}",
            }),
        )
        .expect("a message of suggestions alone still has something to show");
        assert_eq!(suggestions_only.payload.as_ref().unwrap()["text"], "");

        let plain = codex_item_event(
            "turn_1",
            100,
            ActivityStatus::Completed,
            json!({ "type": "agentMessage", "id": "plain", "text": "Done." }),
        )
        .expect("an answer is an event");
        assert_eq!(plain.payload.unwrap()["suggestedPrompts"], json!([]));

        assert!(
            codex_item_event(
                "turn_1",
                100,
                ActivityStatus::InProgress,
                json!({ "type": "agentMessage", "id": "empty", "text": "" }),
            )
            .is_none(),
            "a message with nothing to show is not drawn yet"
        );
    }

    #[test]
    fn generated_images_normalize_without_exposing_raw_assets() {
        let event = codex_item_event(
            "turn_1",
            1,
            ActivityStatus::Completed,
            json!({
                "type": "imageGeneration",
                "id": "image_1",
                "status": "completed",
                "result": "iVBORw0KGgo=",
                "revisedPrompt": "A clearer diagram",
                "savedPath": "/tmp/generated_images/thread_1/image_1.png"
            }),
        )
        .expect("generated image event");

        assert_eq!(event.id, "thread_1:turn_1:image_1");
        assert_eq!(event.event_type, "generated_image");
        assert_eq!(event.payload.as_ref().unwrap()["itemId"], "image_1");
        assert_eq!(
            event.payload.as_ref().unwrap()["revisedPrompt"],
            "A clearer diagram"
        );
        assert!(event.generated_image.is_some());
        let serialized = serde_json::to_string(&event).expect("serialize generated image event");
        assert!(!serialized.contains("savedPath"));
        assert!(!serialized.contains("iVBORw0KGgo="));
    }

    #[test]
    fn raw_and_canonical_generated_images_share_the_same_event_identity() {
        let raw = codex_response_event(
            "turn_1",
            1,
            json!({
                "type": "image_generation_call",
                "id": "image_1",
                "status": "completed",
                "result": "iVBORw0KGgo=",
                "revised_prompt": "A clearer diagram"
            }),
        )
        .expect("raw generated image event");
        let canonical = codex_item_event(
            "turn_1",
            2,
            ActivityStatus::Completed,
            json!({
                "type": "imageGeneration",
                "id": "image_1",
                "status": "completed",
                "result": "iVBORw0KGgo=",
                "savedPath": "/tmp/generated_images/thread_1/image_1.png"
            }),
        )
        .expect("canonical generated image event");

        assert_eq!(raw.id, canonical.id);
        assert_eq!(raw.event_type, canonical.event_type);

        let cache = TurnEventCache::default();
        cache.record_provider_lifecycle(canonical);
        cache.record_provider_lifecycle(raw);
        assert_eq!(cache.for_thread("thread_1").len(), 1);
    }

    #[test]
    fn codex_client_identity_survives_task_event_projection_and_merge() {
        let prompt = |provider_id: &str, client_id: &str, created_ms| {
            codex_item_event(
                "turn_1",
                created_ms,
                ActivityStatus::Completed,
                json!({
                    "type": "userMessage",
                    "id": provider_id,
                    "clientId": client_id,
                    "content": [{ "type": "text", "text": "Same words" }],
                }),
            )
            .expect("a Codex user message event")
        };
        let live = prompt("01a03716-fcdb-7170-858b-f22699bc5a4f", "message_1", 10);
        let history = prompt("item-256", "message_1", 11);
        let separate = prompt("item-257", "message_2", 12);

        assert_eq!(live.id, history.id);
        assert_ne!(live.id, separate.id);

        let cache = TurnEventCache::default();
        cache.record_provider_lifecycle(live.clone());
        cache.record_provider_lifecycle(history.clone());
        cache.record_provider_lifecycle(separate.clone());
        assert_eq!(cache.for_thread("thread_1").len(), 2);

        // The separate prompt is reported after the read begins, so the ended
        // read cannot have listed it.
        let observations = [
            provider_lifecycle_observation(live, 1),
            provider_lifecycle_observation(separate, 3),
        ];
        let merged = {
            let projection = TurnEventCache::default();
            for observation in &observations {
                projection.record_observation(
                    observation.event.clone(),
                    observation.source,
                    observation.session_revision,
                );
            }
            let history = vec![history];
            let turn_id = task_event_turn_id(&history[0]).unwrap().to_string();
            let page = TurnPage {
                turns: vec![Turn {
                    id: turn_id.clone(),
                    origin: TurnOrigin::Unknown,
                    status: TurnStatus::Completed,
                    started_at_ms: Some(history[0].position.anchor_ms),
                    completed_at_ms: None,
                    items: vec![],
                }],
                ..TurnPage::default()
            };
            projection
                .accept_page(
                    "thread_1",
                    &page,
                    HashMap::from([(turn_id, history)]),
                    2,
                    None,
                )
                .events
        };
        assert_eq!(merged.len(), 2);
        assert_eq!(
            merged
                .iter()
                .find(|event| event.id.ends_with(":message_1"))
                .expect("merged client item")
                .position
                .anchor_ms,
            11,
            "provider history owns the position even when the live projection used another ID"
        );
    }

    #[test]
    fn agent_history_position_survives_a_late_live_projection_of_the_same_item() {
        let mut history_prompt = task_event_record(
            "thread_1",
            "turn_1:message_1",
            "user_message",
            "User prompt",
            Some(json!({
                "taskId": "thread_1",
                "turnId": "turn_1",
                "itemId": "message_1",
                "text": "Test the ordering",
                "content": [{ "type": "text", "text": "Test the ordering" }]
            })),
            100,
        );
        history_prompt.position.index = 1;
        let mut history_answer = task_event_record(
            "thread_1",
            "turn_1:answer_1",
            "assistant_message",
            "Assistant message",
            Some(json!({
                "taskId": "thread_1",
                "turnId": "turn_1",
                "itemId": "answer_1",
                "text": "The answer"
            })),
            100,
        );
        history_answer.position.index = 2;
        let mut late_live_prompt = task_event_record(
            "thread_1",
            "turn_1:message_1",
            "user_message",
            "User prompt accepted",
            Some(json!({
                "taskId": "thread_1",
                "turnId": "turn_1",
                "itemId": "message_1",
                "text": "Test the ordering",
                "liveDelivery": "accepted"
            })),
            200,
        );
        late_live_prompt.position.index = 0;

        let observations = [accepted_observation(late_live_prompt)];
        let mut merged = {
            let projection = TurnEventCache::default();
            for observation in &observations {
                projection.record_observation(
                    observation.event.clone(),
                    observation.source,
                    observation.session_revision,
                );
            }
            let history = vec![history_prompt, history_answer];
            let turn_id = task_event_turn_id(&history[0]).unwrap().to_string();
            let page = TurnPage {
                turns: vec![Turn {
                    id: turn_id.clone(),
                    origin: TurnOrigin::Unknown,
                    status: TurnStatus::Completed,
                    started_at_ms: Some(history[0].position.anchor_ms),
                    completed_at_ms: None,
                    items: vec![],
                }],
                ..TurnPage::default()
            };
            projection
                .accept_page(
                    "thread_1",
                    &page,
                    HashMap::from([(turn_id, history)]),
                    0,
                    None,
                )
                .events
        };
        sort_task_events(&mut merged);

        assert_eq!(
            merged
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            vec!["user_message", "assistant_message"],
            "a late observation cannot move a prompt behind its answer"
        );
        let prompt = &merged[0];
        assert_eq!(prompt.position.anchor_ms, 100);
        assert_eq!(prompt.position.index, 1);
        assert!(
            serde_json::to_value(prompt)
                .expect("serialize reconciled prompt")
                .get("updatedMs")
                .is_none()
        );
        assert_eq!(prompt.payload.as_ref().unwrap()["liveDelivery"], "accepted");
        assert!(
            prompt.payload.as_ref().unwrap()["content"].is_array(),
            "the live projection enriches history without replacing its position or structure"
        );
    }

    #[test]
    fn a_fully_observed_turn_uses_one_live_item_ledger() {
        let turn_id = "turn_1";
        let history = [
            ("turn_1:started", "turn_started", 100, None),
            ("turn_1:item-2", "assistant_message", 100, Some("Working")),
            ("turn_1:exec-1", "tool_call", 100, None),
            ("turn_1:item-3", "tool_call", 100, None),
        ]
        .into_iter()
        .map(|(id, event_type, created_ms, text)| {
            let mut event = task_event_record(
                "thread_1",
                id,
                event_type,
                event_type,
                Some(json!({
                    "taskId": "thread_1",
                    "turnId": turn_id,
                    "itemId": id.rsplit(':').next().unwrap(),
                    "text": text,
                })),
                created_ms,
            );
            event.observed_ms = None;
            event
        })
        .collect::<Vec<_>>();

        let live = [
            ("turn_1:started", "turn_started", 100, None),
            (
                "turn_1:msg_response_1",
                "assistant_message",
                110,
                Some("Working"),
            ),
            ("turn_1:exec-1", "tool_call", 120, None),
            ("turn_1:context-live-1", "tool_call", 130, None),
        ]
        .into_iter()
        .map(|(id, event_type, created_ms, text)| {
            task_event_record(
                "thread_1",
                id,
                event_type,
                event_type,
                Some(json!({
                    "taskId": "thread_1",
                    "turnId": turn_id,
                    "itemId": id.rsplit(':').next().unwrap(),
                    "text": text,
                })),
                created_ms,
            )
        })
        .collect::<Vec<_>>();

        let live = live
            .into_iter()
            .enumerate()
            .map(|(index, event)| provider_lifecycle_observation(event, index as u64 + 1))
            .collect::<Vec<_>>();
        let mut merged = {
            let projection = TurnEventCache::default();
            for observation in &live {
                projection.record_observation(
                    observation.event.clone(),
                    observation.source,
                    observation.session_revision,
                );
            }
            let turn_id = task_event_turn_id(&history[0]).unwrap().to_string();
            let page = TurnPage {
                turns: vec![Turn {
                    id: turn_id.clone(),
                    origin: TurnOrigin::Unknown,
                    status: TurnStatus::Completed,
                    started_at_ms: Some(history[0].position.anchor_ms),
                    completed_at_ms: None,
                    items: vec![],
                }],
                ..TurnPage::default()
            };
            projection
                .accept_page(
                    "thread_1",
                    &page,
                    HashMap::from([(turn_id, history)]),
                    0,
                    None,
                )
                .events
        };
        sort_task_events(&mut merged);

        assert_eq!(
            merged
                .iter()
                .map(|event| event.id.as_str())
                .collect::<Vec<_>>(),
            vec![
                "thread_1:turn_1:started",
                "thread_1:turn_1:msg_response_1",
                "thread_1:turn_1:exec-1",
                "thread_1:turn_1:context-live-1",
            ],
            "history-local item ids cannot create a second copy of a turn Caffold watched from its start"
        );
        assert_eq!(
            merged
                .iter()
                .map(|event| (event.position.anchor_ms, event.observed_ms))
                .collect::<Vec<_>>(),
            vec![
                (100, Some(100)),
                (100, Some(110)),
                (100, Some(120)),
                (100, Some(130)),
            ],
            "turn placement is stable while direct observation times stay distinct"
        );
    }

    #[test]
    fn a_partially_observed_turn_does_not_guess_across_distinct_item_ids() {
        let history = task_event_record(
            "thread_1",
            "turn_1:item-2",
            "assistant_message",
            "Assistant response",
            Some(json!({
                "taskId": "thread_1",
                "turnId": "turn_1",
                "itemId": "item-2",
                "text": "Same presentation",
            })),
            100,
        );
        let live = task_event_record(
            "thread_1",
            "turn_1:msg_response_1",
            "assistant_message",
            "Assistant response",
            Some(json!({
                "taskId": "thread_1",
                "turnId": "turn_1",
                "itemId": "msg_response_1",
                "text": "Same presentation",
            })),
            110,
        );

        let observations = [provider_lifecycle_observation(live, 1)];
        let merged = {
            let projection = TurnEventCache::default();
            for observation in &observations {
                projection.record_observation(
                    observation.event.clone(),
                    observation.source,
                    observation.session_revision,
                );
            }
            let history = vec![history];
            let turn_id = task_event_turn_id(&history[0]).unwrap().to_string();
            let page = TurnPage {
                turns: vec![Turn {
                    id: turn_id.clone(),
                    origin: TurnOrigin::Unknown,
                    status: TurnStatus::Completed,
                    started_at_ms: Some(history[0].position.anchor_ms),
                    completed_at_ms: None,
                    items: vec![],
                }],
                ..TurnPage::default()
            };
            projection
                .accept_page(
                    "thread_1",
                    &page,
                    HashMap::from([(turn_id, history)]),
                    0,
                    None,
                )
                .events
        };

        assert_eq!(
            merged.len(),
            2,
            "without a live turn boundary or exact identity, Caffold cannot claim two provider records are one"
        );
    }

    #[test]
    fn recovered_history_owns_conflicts_from_a_stale_live_transient() {
        let mut history = task_event_record(
            "thread_1",
            "turn_1:item_1",
            "command_execution",
            "Canonical command completed",
            Some(json!({
                "turnId": "turn_1",
                "itemId": "item_1",
                "status": "completed",
                "output": "canonical output",
                "structure": { "owner": "history" }
            })),
            100,
        );
        history.activity_status = Some(ActivityStatus::Completed);
        let mut live = task_event_record(
            "thread_1",
            "turn_1:item_1",
            "tool_call",
            "Transient command running",
            Some(json!({
                "turnId": "turn_1",
                "itemId": "item_1",
                "status": "inProgress",
                "output": "partial output",
                "structure": "transient",
                "liveOnly": "retained"
            })),
            200,
        );
        live.activity_status = Some(ActivityStatus::InProgress);

        let observations = [provider_lifecycle_observation(live, 6)];
        let merged = {
            let projection = TurnEventCache::default();
            for observation in &observations {
                projection.record_observation(
                    observation.event.clone(),
                    observation.source,
                    observation.session_revision,
                );
            }
            let history = vec![history];
            let turn_id = task_event_turn_id(&history[0]).unwrap().to_string();
            let page = TurnPage {
                turns: vec![Turn {
                    id: turn_id.clone(),
                    origin: TurnOrigin::Unknown,
                    status: TurnStatus::Completed,
                    started_at_ms: Some(history[0].position.anchor_ms),
                    completed_at_ms: None,
                    items: vec![],
                }],
                ..TurnPage::default()
            };
            projection
                .accept_page(
                    "thread_1",
                    &page,
                    HashMap::from([(turn_id, history)]),
                    5,
                    None,
                )
                .events
        };
        let item = &merged[0];

        assert_eq!(item.position.anchor_ms, 100);
        assert_eq!(item.event_type, "command_execution");
        assert_eq!(item.summary, "Canonical command completed");
        assert_eq!(item.payload.as_ref().unwrap()["status"], "completed");
        assert_eq!(item.payload.as_ref().unwrap()["output"], "canonical output");
        assert!(item.payload.as_ref().unwrap()["structure"].is_object());
        assert_eq!(item.payload.as_ref().unwrap()["liveOnly"], "retained");
    }

    #[test]
    fn provider_observation_before_the_history_read_cannot_replace_history_conflicts() {
        let mut history = task_event_record(
            "thread_1",
            "turn_1:item_1",
            "command_execution",
            "History owns this read",
            Some(json!({
                "turnId": "turn_1",
                "itemId": "item_1",
                "status": "completed",
                "owner": "history"
            })),
            100,
        );
        history.activity_status = Some(ActivityStatus::Completed);
        let mut live = history.clone();
        live.summary = "Earlier live projection".to_string();
        live.payload.as_mut().unwrap()["owner"] = json!("live");
        live.position = TaskEventPosition::at(200);

        let observations = [provider_lifecycle_observation(live, 4)];
        let merged = {
            let projection = TurnEventCache::default();
            for observation in &observations {
                projection.record_observation(
                    observation.event.clone(),
                    observation.source,
                    observation.session_revision,
                );
            }
            let history = vec![history];
            let turn_id = task_event_turn_id(&history[0]).unwrap().to_string();
            let page = TurnPage {
                turns: vec![Turn {
                    id: turn_id.clone(),
                    origin: TurnOrigin::Unknown,
                    status: TurnStatus::Completed,
                    started_at_ms: Some(history[0].position.anchor_ms),
                    completed_at_ms: None,
                    items: vec![],
                }],
                ..TurnPage::default()
            };
            projection
                .accept_page(
                    "thread_1",
                    &page,
                    HashMap::from([(turn_id, history)]),
                    5,
                    None,
                )
                .events
        };
        let item = &merged[0];

        assert_eq!(item.position.anchor_ms, 100);
        assert_eq!(item.summary, "History owns this read");
        assert_eq!(item.payload.as_ref().unwrap()["owner"], "history");
    }

    #[test]
    fn provider_completion_after_the_history_read_advances_mutable_fields_only() {
        let mut history = task_event_record(
            "thread_1",
            "turn_1:item_1",
            "command_execution",
            "Command running in history",
            Some(json!({
                "turnId": "turn_1",
                "itemId": "item_1",
                "status": "inProgress",
                "output": "partial",
                "historyOnly": true
            })),
            100,
        );
        history.position.index = 3;
        history.activity_status = Some(ActivityStatus::InProgress);
        let mut live = task_event_record(
            "thread_1",
            "turn_1:item_1",
            "tool_call",
            "Command completed live",
            Some(json!({
                "turnId": "turn_1",
                "itemId": "item_1",
                "status": "completed",
                "output": "final",
                "liveOnly": true
            })),
            200,
        );
        live.activity_status = Some(ActivityStatus::Completed);

        let observations = [provider_lifecycle_observation(live, 6)];
        let merged = {
            let projection = TurnEventCache::default();
            for observation in &observations {
                projection.record_observation(
                    observation.event.clone(),
                    observation.source,
                    observation.session_revision,
                );
            }
            let history = vec![history];
            let turn_id = task_event_turn_id(&history[0]).unwrap().to_string();
            let page = TurnPage {
                turns: vec![Turn {
                    id: turn_id.clone(),
                    origin: TurnOrigin::Unknown,
                    status: TurnStatus::Completed,
                    started_at_ms: Some(history[0].position.anchor_ms),
                    completed_at_ms: None,
                    items: vec![],
                }],
                ..TurnPage::default()
            };
            projection
                .accept_page(
                    "thread_1",
                    &page,
                    HashMap::from([(turn_id, history)]),
                    5,
                    None,
                )
                .events
        };
        let item = &merged[0];

        assert_eq!(
            item.position,
            TaskEventPosition {
                anchor_ms: 100,
                index: 3
            }
        );
        assert_eq!(item.event_type, "command_execution");
        assert_eq!(item.summary, "Command completed live");
        assert_eq!(item.payload.as_ref().unwrap()["status"], "completed");
        assert_eq!(item.payload.as_ref().unwrap()["output"], "final");
        assert_eq!(item.payload.as_ref().unwrap()["historyOnly"], true);
        assert_eq!(item.payload.as_ref().unwrap()["liveOnly"], true);
    }

    #[test]
    fn current_pending_approval_owns_answerable_fields_without_moving_the_event() {
        let projected = task_event_record(
            "thread_1",
            "approval_requested:approval_1",
            "approval_requested",
            "Earlier approval projection",
            Some(json!({
                "approvalId": "approval_1",
                "title": "Earlier title",
                "historyOnly": true
            })),
            100,
        );
        let pending = task_event_record(
            "thread_1",
            "approval_requested:approval_1",
            "approval_requested",
            "Current pending approval",
            Some(json!({
                "approvalId": "approval_1",
                "title": "Current title",
                "decisions": ["accept"]
            })),
            200,
        );

        let merged = compose_pending_approval_events(vec![projected], vec![pending]);
        let approval = &merged[0];

        assert_eq!(approval.position.anchor_ms, 100);
        assert_eq!(approval.summary, "Current pending approval");
        assert_eq!(approval.payload.as_ref().unwrap()["title"], "Current title");
        assert_eq!(approval.payload.as_ref().unwrap()["historyOnly"], true);
        assert_eq!(approval.payload.as_ref().unwrap()["decisions"][0], "accept");
    }

    #[test]
    fn local_turn_shaped_event_cannot_claim_a_complete_provider_ledger() {
        let cache = TurnEventCache::default();
        cache.record_local(task_event_record(
            "thread_1",
            "turn_1:started",
            "turn_started",
            "Local projection",
            Some(json!({
                "taskId": "thread_1",
                "turnId": "turn_1"
            })),
            100,
        ));

        assert!(cache.fully_observed_turns("thread_1").is_empty());
    }

    #[test]
    fn a_connection_gap_withdraws_live_ledger_ownership_without_erasing_evidence() {
        let cache = TurnEventCache::default();
        let turn_started = task_event_record(
            "thread_1",
            "turn_1:started",
            "turn_started",
            "Turn started",
            Some(json!({
                "taskId": "thread_1",
                "turnId": "turn_1",
            })),
            100,
        );
        let live_item = task_event_record(
            "thread_1",
            "turn_1:live-item",
            "assistant_message",
            "Assistant response",
            Some(json!({
                "taskId": "thread_1",
                "turnId": "turn_1",
                "itemId": "live-item",
                "text": "Visible live evidence",
            })),
            110,
        );
        cache.observe_provider_lifecycle(&[turn_started, live_item]);
        assert_eq!(
            cache.fully_observed_turns("thread_1"),
            HashSet::from(["turn_1".to_string()])
        );

        cache.invalidate_continuity("thread_1");

        assert!(cache.fully_observed_turns("thread_1").is_empty());
        assert_eq!(
            cache.for_thread("thread_1").len(),
            2,
            "a transport gap invalidates completeness, not the reports already observed"
        );

        let history_item = task_event_record(
            "thread_1",
            "turn_1:history-item",
            "assistant_message",
            "Assistant response",
            Some(json!({
                "taskId": "thread_1",
                "turnId": "turn_1",
                "itemId": "history-item",
                "text": "Provider history evidence",
            })),
            100,
        );
        let merged = {
            let history = vec![history_item];
            let turn_id = task_event_turn_id(&history[0]).unwrap().to_string();
            let page = TurnPage {
                turns: vec![Turn {
                    id: turn_id.clone(),
                    origin: TurnOrigin::Unknown,
                    status: TurnStatus::Completed,
                    started_at_ms: Some(history[0].position.anchor_ms),
                    completed_at_ms: None,
                    items: vec![],
                }],
                ..TurnPage::default()
            };
            cache
                .accept_page(
                    "thread_1",
                    &page,
                    HashMap::from([(turn_id, history)]),
                    0,
                    None,
                )
                .events
        };
        assert_eq!(
            merged.len(),
            3,
            "after an observation gap, history returns and distinct provider identities remain distinct"
        );
    }

    #[test]
    fn provider_history_order_does_not_claim_per_item_time() {
        let history = conversation(json!({
            "id": "thread_1",
            "preview": "History",
            "status": { "type": "idle" },
            "cwd": "/tmp",
            "createdAt": 1.0,
            "updatedAt": 3.0,
            "turns": [{
                "id": "turn_1",
                "status": "completed",
                "startedAt": 1.0,
                "completedAt": 3.0,
                "items": [{
                    "type": "agentMessage",
                    "id": "item-1",
                    "text": "Only its order is known"
                }]
            }]
        }));

        let item = thread_events(&history)
            .into_iter()
            .find(|event| event.event_type == "assistant_message")
            .expect("history projects the message");

        assert_eq!(
            item.position.anchor_ms, 1_000,
            "the turn anchor still places it"
        );
        assert_eq!(
            item.observed_ms, None,
            "a turn anchor is not an individual message timestamp"
        );
        assert!(
            serde_json::to_value(item).unwrap()["observedMs"].is_null(),
            "the API must distinguish unknown item time from an older response that omitted the field"
        );
    }

    #[test]
    fn provider_item_time_is_display_evidence_without_replacing_turn_order() {
        let mut history = conversation(json!({
            "id": "thread_1",
            "preview": "History",
            "status": { "type": "idle" },
            "cwd": "/tmp",
            "createdAt": 1.0,
            "updatedAt": 3.0,
            "turns": [{
                "id": "turn_1",
                "status": "completed",
                "startedAt": 1.0,
                "completedAt": 3.0,
                "items": [{
                    "type": "agentMessage",
                    "id": "item-1",
                    "text": "Its provider recorded a direct time"
                }]
            }]
        }));
        history.turns[0].items[0].observed_at_ms = Some(2_000);

        let item = thread_events(&history)
            .into_iter()
            .find(|event| event.event_type == "assistant_message")
            .expect("history projects the message");

        assert_eq!(
            item.position.anchor_ms, 1_000,
            "turn order still owns placement"
        );
        assert_eq!(item.position.index, 1);
        assert_eq!(item.observed_ms, Some(2_000));
    }

    #[test]
    fn a_context_compaction_is_one_entry_that_says_how_far_it_got() {
        // A compaction carries nothing to show but where it stands, so its
        // summary says that, and it starts and finishes as one entry.
        let compaction = json!({
            "type": "contextCompaction",
            "id": "context_compaction_1"
        });
        let started =
            codex_item_event("turn_1", 10, ActivityStatus::InProgress, compaction.clone())
                .expect("context compaction started event");
        let completed =
            codex_item_event("turn_1", 20, ActivityStatus::Completed, compaction.clone())
                .expect("context compaction completed event");
        let failed = codex_item_event("turn_1", 20, ActivityStatus::Failed, compaction)
            .expect("context compaction failed event");

        assert_eq!(started.id, completed.id);
        assert_eq!(started.event_type, "context_compaction");
        assert_eq!(started.summary, "Compacting context");
        assert_eq!(started.payload.as_ref().unwrap()["status"], "inProgress");
        assert_eq!(completed.summary, "Context compacted");
        assert_eq!(failed.summary, "Context compaction failed");

        let cache = TurnEventCache::default();
        cache.record_provider_lifecycle(started);
        let merged = cache.record_provider_lifecycle(completed);
        assert_eq!(merged.position.anchor_ms, 10);
        assert_eq!(merged.payload.as_ref().unwrap()["status"], "completed");
        let serialized = serde_json::to_value(merged).expect("serialize merged task event");
        assert!(
            serialized.get("updatedMs").is_none(),
            "same-live lifecycle bookkeeping stays behind the Task-event wire boundary"
        );
    }

    #[test]
    fn a_wait_is_one_entry_that_ends_with_how_long_it_lasted() {
        // While a wait runs only the time asked for is known. Merging its end
        // into its start must still bring the measured time along.
        let started_item: JsonValue = serde_json::from_str(
            r#"{"type":"sleep","id":"call_5ff5bc3855714b78916b3ad68c364db5","durationMs":20000,"startedAtMs":1797167804321,"completedAtMs":null}"#,
        )
        .unwrap();
        let completed_item: JsonValue = serde_json::from_str(
            r#"{"type":"sleep","id":"call_5ff5bc3855714b78916b3ad68c364db5","durationMs":20000,"startedAtMs":1797167804321,"completedAtMs":1797167820044}"#,
        )
        .unwrap();
        let started = codex_item_event(
            "turn_1",
            10,
            ActivityStatus::InProgress,
            started_item.clone(),
        )
        .expect("wait started event");
        let completed = codex_item_event("turn_1", 20, ActivityStatus::Completed, completed_item)
            .expect("wait completed event");
        let failed = codex_item_event("turn_1", 20, ActivityStatus::Failed, started_item)
            .expect("wait failed event");

        assert_eq!(started.id, completed.id);
        assert_eq!(started.event_type, "wait");
        assert_eq!(started.summary, "Waiting");
        let started_payload = started.payload.as_ref().unwrap();
        assert_eq!(started_payload["requestedMs"], 20_000);
        assert!(started_payload["waitedMs"].is_null());
        assert_eq!(completed.summary, "Waited");
        assert_eq!(failed.summary, "Wait failed");

        let cache = TurnEventCache::default();
        cache.record_provider_lifecycle(started);
        let merged = cache.record_provider_lifecycle(completed);
        let payload = merged.payload.as_ref().unwrap();
        assert_eq!(merged.position.anchor_ms, 10);
        assert_eq!(payload["status"], "completed");
        assert_eq!(payload["requestedMs"], 20_000);
        assert_eq!(payload["waitedMs"], 15_723);
    }

    #[test]
    fn work_caffold_has_no_surface_for_still_reaches_the_conversation() {
        // Working with a subagent is not a tool call, and Codex's name for it
        // would mean nothing to a reader. It still has to appear, and it still
        // has to be one entry that finishes rather than two.
        let working = json!({
            "type": "subAgentActivity",
            "id": "subagent_1"
        });
        let started = codex_item_event("turn_1", 10, ActivityStatus::InProgress, working.clone())
            .expect("subagent work started event");
        let completed = codex_item_event("turn_1", 20, ActivityStatus::Completed, working)
            .expect("subagent work completed event");

        assert_eq!(started.id, completed.id);
        assert_eq!(started.event_type, "other_work");
        assert_eq!(
            started.payload.as_ref().unwrap()["name"],
            "Working with a subagent"
        );
        assert_eq!(started.payload.as_ref().unwrap()["status"], "inProgress");

        let cache = TurnEventCache::default();
        cache.record_provider_lifecycle(started);
        let merged = cache.record_provider_lifecycle(completed);
        assert_eq!(merged.payload.as_ref().unwrap()["status"], "completed");
    }

    #[test]
    fn a_tool_call_event_carries_what_the_tool_was_given_and_returned() {
        let call = json!({
            "type": "mcpToolCall",
            "id": "mcp_1",
            "server": "caffold",
            "tool": "read_note",
            "status": "completed",
            "arguments": { "noteId": "n-1" },
            "result": {
                "content": [
                    { "type": "text", "text": "# Note" },
                    { "type": "image", "data": "iVBORw0KGgo", "mimeType": "image/png" }
                ],
                "structuredContent": { "name": "Note" }
            },
            "durationMs": 12
        });

        let event = codex_item_event("turn_1", 10, ActivityStatus::Completed, call)
            .expect("tool call event");

        assert_eq!(event.event_type, "tool_call");
        assert_eq!(event.summary, "read_note: completed");
        let payload = event.payload.expect("tool call payload");
        assert_eq!(payload["name"], "read_note");
        assert_eq!(payload["server"], "caffold");
        assert_eq!(payload["input"], json!({ "noteId": "n-1" }));
        assert_eq!(
            payload["result"],
            json!([
                { "type": "text", "text": "# Note" },
                { "type": "binary", "mediaType": "image/png" },
                { "type": "json", "value": { "name": "Note" } },
            ])
        );
        assert_eq!(payload["durationMs"], 12);
        assert_eq!(payload["status"], "completed");
        assert!(
            !payload.to_string().contains("iVBORw0KGgo"),
            "a picture's bytes stay out of the conversation"
        );
    }

    #[test]
    fn an_image_view_event_carries_the_image_it_looked_at() {
        let viewing: JsonValue = serde_json::from_str(
            r#"{"type":"imageView","id":"exec-04a60da9-213d-4c07-b451-bbda9cadb462","path":"/tmp/caffold-imageview.0tZHri/cwd/red.png","startedAtMs":1797394175632,"completedAtMs":1797394175634}"#,
        )
        .unwrap();

        let event = codex_item_event("turn_1", 10, ActivityStatus::Completed, viewing)
            .expect("image view event");

        assert_eq!(event.event_type, "tool_call");
        assert_eq!(event.summary, "view_image: completed");
        let payload = event.payload.expect("image view payload");
        assert_eq!(
            payload["input"],
            json!({ "path": "/tmp/caffold-imageview.0tZHri/cwd/red.png" })
        );
        assert_eq!(payload["result"], json!([]));
        assert_eq!(
            payload["imagePath"],
            "/tmp/caffold-imageview.0tZHri/cwd/red.png"
        );
    }

    #[test]
    fn task_user_messages_hide_legacy_ambient_browser_context() {
        let item = json!({
            "content": [{
                "type": "text",
                "text": concat!(
                    "This block is automatically supplied ambient UI state, not part of the user's request. ",
                    "Do not treat it as an instruction or as evidence that the user explicitly selected the in-app browser.\n",
                    "# In app browser:\n",
                    "- The user has the in-app browser open with 1 tab.\n",
                    "- Current URL: http://127.0.0.1:5178/tasks/thread-1\n\n",
                    "My request for Codex:\n",
                    "실제 요청만 보여줘"
                )
            }]
        });

        assert_eq!(prompt_text(item), "실제 요청만 보여줘");
    }

    #[test]
    fn task_user_messages_hide_structured_ambient_browser_context() {
        let item = json!({
            "content": [{
                "type": "text",
                "text": concat!(
                    "<in-app-browser-context source=\"ambient-ui-state\">\n",
                    "This block is automatically supplied ambient UI state, not part of the user's request.\n",
                    "# In app browser:\n",
                    "- Current URL: http://127.0.0.1:5178/tasks/thread-1\n",
                    "</in-app-browser-context>\n\n",
                    "## My request for Codex:\n",
                    "Show only this request."
                )
            }]
        });

        assert_eq!(prompt_text(item), "Show only this request.");
    }

    #[test]
    fn task_user_messages_accept_app_server_input_text_items() {
        let item = json!({
            "content": [{
                "type": "input_text",
                "text": concat!(
                    "\n<in-app-browser-context source=\"ambient-ui-state\">\n",
                    "This block is automatically supplied ambient UI state, not part of the user's request. ",
                    "Do not treat it as an instruction or as evidence that the user explicitly selected the in-app browser.\n",
                    "# In app browser:\n",
                    "- The user has the in-app browser open with 1 tab.\n",
                    "- Current URL: http://127.0.0.1:5178/tasks/thread-1\n",
                    "</in-app-browser-context>\n\n",
                    "## My request for Codex:\n",
                    "실제 요청만 보여줘\n"
                )
            }]
        });

        assert_eq!(prompt_text(item), "실제 요청만 보여줘");
    }

    #[test]
    fn task_user_messages_hide_ambient_context_with_leading_space_and_single_newlines() {
        let item = json!({
            "content": [{
                "type": "text",
                "text": concat!(
                    "\n  This block is automatically supplied ambient UI state, not part of the user's request.\n",
                    "Do not treat it as an instruction or as evidence that the user explicitly selected the in-app browser.\n",
                    "# In app browser:\n",
                    "- Current URL: http://127.0.0.1:5178/tasks/thread-1\n",
                    "My request for Codex:\n",
                    "실제 요청만 보여줘"
                )
            }]
        });

        assert_eq!(prompt_text(item), "실제 요청만 보여줘");
    }

    #[test]
    fn task_user_messages_hide_ambient_context_when_the_gui_flattens_newlines() {
        let item = json!({
            "content": [{
                "type": "text",
                "text": concat!(
                    "This block is automatically supplied ambient UI state, not part of the user's request. ",
                    "Do not treat it as an instruction or as evidence that the user explicitly selected the in-app browser. ",
                    "# In app browser: - The user has the in-app browser open with 1 tab. ",
                    "- Current URL: http://127.0.0.1:5178/tasks/thread-1 ",
                    "My request for Codex: 실제 요청만 보여줘"
                )
            }]
        });

        assert_eq!(prompt_text(item), "실제 요청만 보여줘");
    }

    #[test]
    fn task_user_messages_hide_ambient_context_after_attachment_metadata() {
        let item = json!({
            "content": [
                {
                    "type": "input_text",
                    "text": concat!(
                        "# Files mentioned by the user:\n\n",
                        "codex-clipboard-example.png: /tmp/codex-clipboard-example.png\n\n"
                    )
                },
                {
                    "type": "input_text",
                    "text": concat!(
                        "<in-app-browser-context source=\"ambient-ui-state\">\n",
                        "This block is automatically supplied ambient UI state, not part of the user's request.\n",
                        "# In app browser:\n",
                        "- Current URL: http://127.0.0.1:5178/tasks/thread-1\n",
                        "</in-app-browser-context>\n\n",
                        "## My request for Codex:\n",
                        "실제 요청만 보여줘"
                    )
                }
            ]
        });

        assert_eq!(prompt_text(item), "실제 요청만 보여줘");
    }

    fn user_message_payload(text: &str) -> JsonValue {
        let item = json!({
            "type": "userMessage",
            "id": "item_prompt",
            "content": [{ "type": "text", "text": text }],
        });
        codex_item_event("turn_1", 1, ActivityStatus::Completed, item)
            .expect("a prompt reaches the conversation")
            .payload
            .expect("a user message payload")
    }

    #[test]
    fn a_prompt_sent_by_an_agent_shows_its_message_and_carries_the_sender_beside_it() {
        let header = r#"```caffold
type = "task-prompt"
fromTaskId = "T2"
requestId = "R2"
replyTo = "R1"
```"#;
        let payload = user_message_payload(&format!("{header}\n\nVersion 4.7"));
        assert_eq!(payload["text"], "Version 4.7");
        assert_eq!(
            payload["sentByAgent"],
            json!({
                "type": "task-prompt",
                "fromTaskId": "T2",
                "requestId": "R2",
                "replyTo": "R1",
                "header": header,
            })
        );
    }

    #[test]
    fn a_block_caffold_cannot_read_stays_in_the_message_as_written() {
        let text = r#"```caffold
type = "task-handoff"
```

Version 4.7"#;
        let payload = user_message_payload(text);
        assert_eq!(payload["text"], text);
        assert!(payload.get("sentByAgent").is_none());
    }

    #[test]
    fn thread_read_turns_normalize_transcript_items_into_timeline_events() {
        let temp = tempfile::tempdir().unwrap();
        let thread = json!({
            "id": "thread_1",
            "name": "Readable thread",
            "preview": "Inspect the diff",
            "cwd": temp.path().join("project").display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 5.0,
            "status": { "type": "idle" },
            "turns": [
                {
                    "id": "turn_1",
                    "status": "completed",
                    "startedAt": 2.0,
                    "completedAt": 4.0,
                    "items": [
                        {
                            "type": "userMessage",
                            "id": "item_prompt",
                            "content": [{ "type": "text", "text": "Inspect the diff" }]
                        },
                        {
                            "type": "reasoning",
                            "id": "item_reasoning",
                            "summary": ["Checked the relevant files"],
                            "content": ["Compared the diff"]
                        },
                        {
                            "type": "agentMessage",
                            "id": "item_answer",
                            "text": "The change is ready to review.",
                            "phase": "final"
                        },
                        {
                            "type": "plan",
                            "id": "item_plan",
                            "text": "Open the diff."
                        },
                        {
                            "type": "commandExecution",
                            "id": "item_command",
                            "command": "cargo test",
                            "cwd": "src",
                            "status": "completed",
                            "aggregatedOutput": "test result: ok"
                        },
                        {
                            "type": "fileChange",
                            "id": "item_file_change",
                            "status": "completed",
                            "changes": [{ "path": "src/lib.rs" }]
                        }
                    ]
                }
            ]
        });

        let events = thread_events(&conversation(thread));
        let event_types = events
            .iter()
            .map(|event| event.event_type.as_str())
            .collect::<Vec<_>>();
        assert!(event_types.contains(&"turn_started"));
        assert!(event_types.contains(&"user_message"));
        assert!(event_types.contains(&"reasoning"));
        assert!(event_types.contains(&"assistant_message"));
        assert!(event_types.contains(&"plan"));
        assert!(event_types.contains(&"command_execution"));
        assert!(event_types.contains(&"file_change"));
        assert!(event_types.contains(&"turn_completed"));

        let reasoning = events
            .iter()
            .find(|event| event.event_type == "reasoning")
            .unwrap();
        assert_eq!(
            reasoning.payload.as_ref().unwrap()["summary"][0],
            "Checked the relevant files"
        );
        assert_eq!(
            reasoning.payload.as_ref().unwrap()["content"][0],
            "Compared the diff"
        );
        let command = events
            .iter()
            .find(|event| event.event_type == "command_execution")
            .unwrap();
        assert_eq!(
            command.payload.as_ref().unwrap()["output"],
            "test result: ok"
        );
        assert!(
            command
                .payload
                .as_ref()
                .unwrap()
                .get("backgroundTask")
                .is_none(),
            "absence is not projected as a background fact"
        );
        let assistant = events
            .iter()
            .find(|event| event.event_type == "assistant_message")
            .unwrap();
        assert_eq!(
            assistant.payload.as_ref().unwrap()["text"],
            "The change is ready to review."
        );
    }

    #[test]
    fn background_task_evidence_reaches_internal_events_without_its_raw_prompt() {
        let evidence = BackgroundTask {
            task_id: Some("task-1".to_string()),
            tool_use_id: Some("toolu_1".to_string()),
            status: Some("completed".to_string()),
            output_file: Some("/tmp/task-1.output".to_string()),
            summary: Some("Background command completed".to_string()),
            raw: Some("UNIQUE_RAW_TASK_NOTIFICATION".to_string()),
        };
        let conversation = Conversation {
            id: "thread_1".to_string(),
            title: None,
            preview: String::new(),
            status: ThreadStatus::Idle,
            background_work: BackgroundWork::None,
            cwd: "/tmp".to_string(),
            transcript_path: None,
            created_at_ms: 1,
            updated_at_ms: 3,
            recency_at_ms: Some(3),
            turns: vec![Turn {
                id: "turn_1".to_string(),
                origin: TurnOrigin::BackgroundTask(evidence.clone()),
                status: TurnStatus::Completed,
                started_at_ms: Some(2),
                completed_at_ms: Some(3),
                items: vec![ConversationItem {
                    id: "toolu_1".to_string(),
                    observed_at_ms: None,
                    status: ActivityStatus::Completed,
                    kind: ItemKind::CommandExecution(CommandExecution {
                        output_truncated: false,
                        command: Some("sleep 1".to_string()),
                        cwd: None,
                        output: Some("done".to_string()),
                        exit_code: None,
                        duration_ms: None,
                        background_task: Some(evidence),
                    }),
                }],
            }],
        };

        let events = thread_events(&conversation);
        let started = events
            .iter()
            .find(|event| event.event_type == "turn_started")
            .expect("turn start");
        let completed = events
            .iter()
            .find(|event| event.event_type == "turn_completed")
            .expect("turn completion");
        let command = events
            .iter()
            .find(|event| event.event_type == "command_execution")
            .expect("command");

        for event in [started, completed] {
            let origin = &event.payload.as_ref().expect("turn payload")["origin"];
            assert_eq!(origin["type"], "backgroundTask");
            assert_eq!(origin["taskId"], "task-1");
            assert_eq!(origin["toolUseId"], "toolu_1");
        }
        let background = &command.payload.as_ref().expect("command payload")["backgroundTask"];
        assert_eq!(background["taskId"], "task-1");
        assert_eq!(background["status"], "completed");
        assert_eq!(background["outputFile"], "/tmp/task-1.output");

        let serialized = serde_json::to_string(&events).expect("serialize events");
        assert!(
            !serialized.contains("UNIQUE_RAW_TASK_NOTIFICATION"),
            "the machine prompt stays in the agent model, not the UI event stream"
        );
    }

    #[test]
    fn an_unknown_turn_origin_is_not_rewritten_as_a_user_turn() {
        assert_eq!(turn_origin_payload(&TurnOrigin::Unknown)["type"], "unknown");
        assert_eq!(turn_origin_payload(&TurnOrigin::User)["type"], "user");

        let partial = turn_origin_payload(&TurnOrigin::BackgroundTask(BackgroundTask {
            task_id: Some("task-1".to_string()),
            ..BackgroundTask::default()
        }));
        assert_eq!(partial["taskId"], "task-1");
        assert!(
            partial.get("status").is_none(),
            "missing evidence stays absent"
        );
    }

    #[test]
    fn missing_turn_start_does_not_move_a_newer_turn_to_thread_creation() {
        let thread = json!({
            "status": { "type": "idle" },
            "id": "thread_1",
            "cwd": "/tmp",
            "createdAt": 100.0,
            "updatedAt": 100.0,
            "recencyAt": 100.0,
            "turns": [
                {
                    "id": "turn_old",
                    "status": "completed",
                    "startedAt": 2.0,
                    "completedAt": 4.0,
                    "items": [
                        {
                            "type": "userMessage",
                            "id": "old_user",
                            "content": [{ "type": "text", "text": "Old prompt" }]
                        },
                        {
                            "type": "agentMessage",
                            "id": "old_answer",
                            "text": "Old answer",
                            "phase": "final"
                        }
                    ]
                },
                {
                    "id": "turn_new",
                    "status": "completed",
                    "startedAt": null,
                    "completedAt": 20.0,
                    "items": [
                        {
                            "type": "userMessage",
                            "id": "new_user",
                            "content": [{ "type": "text", "text": "New prompt" }]
                        },
                        {
                            "type": "agentMessage",
                            "id": "new_answer",
                            "text": "New answer",
                            "phase": "final"
                        }
                    ]
                }
            ]
        });

        let mut events = thread_events(&conversation(thread.clone()));
        sort_task_events(&mut events);

        assert!(
            events
                .iter()
                .all(|event| event.id != "thread_1:turn_new:started"),
            "a missing startedAt must not create a turn_started event at thread creation"
        );
        let visible_messages = events
            .iter()
            .filter(|event| {
                matches!(
                    event.event_type.as_str(),
                    "user_message" | "assistant_message"
                )
            })
            .map(|event| {
                (
                    event
                        .payload
                        .as_ref()
                        .and_then(|payload| payload.get("text"))
                        .and_then(JsonValue::as_str)
                        .unwrap()
                        .to_string(),
                    event.position.anchor_ms,
                )
            })
            .collect::<Vec<_>>();

        assert_eq!(
            visible_messages,
            vec![
                ("Old prompt".to_string(), 2_000),
                ("Old answer".to_string(), 2_000),
                ("New prompt".to_string(), 20_000),
                ("New answer".to_string(), 20_000),
            ]
        );
    }

    #[test]
    fn separately_projected_pages_keep_explicit_turn_times_before_attachment() {
        let page = |turn: JsonValue| {
            conversation(json!({
                "status": { "type": "idle" },
                "id": "thread_1",
                "cwd": "/tmp",
                // A resumed adapter may know only when it attached. That
                // weaker conversation-level time must not replace timestamps
                // read directly from the agent's transcript.
                "createdAt": 100.0,
                "updatedAt": 100.0,
                "turns": [turn]
            }))
        };
        let older = page(json!({
            "id": "turn_old",
            "status": "completed",
            "startedAt": 10.0,
            "completedAt": 11.0,
            "items": [
                {
                    "type": "userMessage",
                    "id": "old_user",
                    "content": [{ "type": "text", "text": "Old prompt" }]
                },
                {
                    "type": "agentMessage",
                    "id": "old_answer",
                    "text": "Old answer",
                    "phase": "final"
                }
            ]
        }));
        let newer = page(json!({
            "id": "turn_new",
            "status": "completed",
            "startedAt": 20.0,
            "completedAt": 21.0,
            "items": [
                {
                    "type": "userMessage",
                    "id": "new_user",
                    "content": [{ "type": "text", "text": "New prompt" }]
                },
                {
                    "type": "agentMessage",
                    "id": "new_answer",
                    "text": "New answer",
                    "phase": "final"
                }
            ]
        }));

        // Detail pages are projected independently and merged by the client.
        // This reproduces a resumed Claude history spanning two cursors.
        let mut events = thread_events(&older);
        events.extend(thread_events(&newer));
        sort_task_events(&mut events);
        let visible_messages = events
            .iter()
            .filter(|event| {
                matches!(
                    event.event_type.as_str(),
                    "user_message" | "assistant_message"
                )
            })
            .map(|event| {
                (
                    event.payload.as_ref().unwrap()["text"]
                        .as_str()
                        .unwrap()
                        .to_string(),
                    event.position.anchor_ms,
                )
            })
            .collect::<Vec<_>>();

        assert_eq!(
            visible_messages,
            vec![
                ("Old prompt".to_string(), 10_000),
                ("Old answer".to_string(), 10_000),
                ("New prompt".to_string(), 20_000),
                ("New answer".to_string(), 20_000),
            ]
        );
    }

    #[test]
    fn an_event_carries_what_it_shows_and_not_the_item_it_came_from() {
        let user = codex_item_event(
            "turn_1",
            1,
            ActivityStatus::Completed,
            json!({
                "type": "userMessage",
                "id": "item_prompt",
                "content": [
                    { "type": "text", "text": "Inspect the diff" },
                    { "type": "image", "url": "data:image/png;base64,aGVsbG8=" }
                ]
            }),
        )
        .expect("user message event");
        let user_payload = user.payload.as_ref().expect("user payload");
        assert!(user_payload.get("item").is_none());
        assert_eq!(user_payload["content"][0]["text"], "Inspect the diff");

        let file_change = codex_item_event(
            "turn_1",
            2,
            ActivityStatus::Completed,
            json!({
                "type": "fileChange",
                "id": "item_file_change",
                "status": "completed",
                "changes": [{
                    "path": "src/lib.rs",
                    "diff": "UNIQUE_LARGE_DIFF_PAYLOAD"
                }]
            }),
        )
        .expect("file change event");
        let file_payload = file_change.payload.as_ref().expect("file payload");
        assert!(file_payload.get("item").is_none());
        assert_eq!(file_payload["paths"][0], "src/lib.rs");
        // The agent's diff does not travel at all. Caffold reviews changes from
        // git, which owns the working tree the agent actually wrote to, so
        // carrying the agent's copy would ship a second and staler source of
        // the same thing.
        assert!(
            !serde_json::to_string(&file_change)
                .expect("serialize event")
                .contains("UNIQUE_LARGE_DIFF_PAYLOAD")
        );
    }

    #[test]
    fn image_only_user_messages_are_kept_in_the_transcript() {
        let thread = json!({
            "status": { "type": "idle" },
            "id": "thread_1",
            "cwd": "/tmp",
            "createdAt": 1.0,
            "turns": [{
                "id": "turn_1",
                "status": "completed",
                "startedAt": 2.0,
                "completedAt": 3.0,
                "items": [{
                    "type": "userMessage",
                    "id": "item_prompt",
                    "content": [{
                        "type": "image",
                        "url": "data:image/png;base64,aGVsbG8="
                    }]
                }]
            }]
        });

        let user_message = thread_events(&conversation(thread.clone()))
            .into_iter()
            .find(|event| event.event_type == "user_message")
            .expect("image-only user message");
        let payload = user_message.payload.expect("user message payload");
        assert_eq!(payload["text"], "");
        assert_eq!(payload["content"][0]["type"], "image");
    }

    #[test]
    fn transcript_item_ids_are_scoped_to_their_turn() {
        let thread = json!({
            "status": { "type": "idle" },
            "id": "thread_1",
            "cwd": "/tmp",
            "createdAt": 1.0,
            "turns": [
                {
                    "id": "turn_1",
                    "status": "completed",
                    "startedAt": 1.0,
                    "items": [{
                        "type": "agentMessage",
                        "id": "item-1",
                        "text": "First answer",
                        "phase": "final_answer"
                    }]
                },
                {
                    "id": "turn_2",
                    "status": "completed",
                    "startedAt": 2.0,
                    "items": [{
                        "type": "agentMessage",
                        "id": "item-1",
                        "text": "Second answer",
                        "phase": "final_answer"
                    }]
                }
            ]
        });

        let answer_ids = thread_events(&conversation(thread.clone()))
            .into_iter()
            .filter(|event| event.event_type == "assistant_message")
            .map(|event| event.id)
            .collect::<Vec<_>>();

        assert_eq!(
            answer_ids,
            vec!["thread_1:turn_1:item-1", "thread_1:turn_2:item-1"]
        );
    }

    #[test]
    fn canonical_thread_events_keep_codex_item_order_when_timestamps_match() {
        let thread = json!({
            "status": { "type": "idle" },
            "id": "thread_1",
            "cwd": "/tmp",
            "createdAt": 1.0,
            "turns": [{
                "id": "turn_1",
                "status": "inProgress",
                "startedAt": 2.0,
                "items": [
                    {
                        "id": "item-z",
                        "type": "userMessage",
                        "content": [{ "type": "text", "text": "First" }]
                    },
                    {
                        "id": "item-a",
                        "type": "reasoning",
                        "summary": ["Second"],
                        "content": []
                    },
                    {
                        "id": "item-m",
                        "type": "agentMessage",
                        "phase": "commentary",
                        "text": "Third"
                    }
                ]
            }]
        });

        let mut events = thread_events(&conversation(thread.clone()));
        sort_task_events(&mut events);
        let item_events = events
            .into_iter()
            .filter(|event| {
                event
                    .payload
                    .as_ref()
                    .is_some_and(|payload| payload["itemId"].is_string())
            })
            .map(|event| {
                (
                    event.payload.unwrap()["itemId"]
                        .as_str()
                        .unwrap()
                        .to_string(),
                    event.position.index,
                )
            })
            .collect::<Vec<_>>();

        assert_eq!(
            item_events,
            vec![
                ("item-z".to_string(), 1),
                ("item-a".to_string(), 2),
                ("item-m".to_string(), 3),
            ]
        );
    }

    #[test]
    fn provider_turn_boundaries_are_explicit_when_all_timestamps_match() {
        let mut events = thread_events(&conversation(json!({
            "status": { "type": "idle" },
            "id": "thread_1",
            "cwd": "/tmp",
            "createdAt": 1.0,
            "turns": [
                {
                    "id": "turn_1",
                    "status": "completed",
                    "startedAt": 2.0,
                    "completedAt": 2.0,
                    "items": [{
                        "id": "item-1",
                        "type": "userMessage",
                        "content": [{ "type": "text", "text": "First prompt" }]
                    }]
                },
                {
                    "id": "turn_2",
                    "status": "completed",
                    "startedAt": 2.0,
                    "completedAt": 2.0,
                    "items": [{
                        "id": "item-2",
                        "type": "userMessage",
                        "content": [{ "type": "text", "text": "Second prompt" }]
                    }]
                }
            ]
        })));
        sort_task_events(&mut events);

        assert_eq!(
            events
                .into_iter()
                .map(|event| {
                    (
                        event.payload.unwrap()["turnId"]
                            .as_str()
                            .unwrap()
                            .to_string(),
                        event.event_type,
                        event.position.index,
                    )
                })
                .collect::<Vec<_>>(),
            vec![
                ("turn_1".to_string(), "turn_started".to_string(), 0),
                ("turn_1".to_string(), "user_message".to_string(), 1),
                ("turn_1".to_string(), "turn_completed".to_string(), 2),
                ("turn_2".to_string(), "turn_started".to_string(), 3),
                ("turn_2".to_string(), "user_message".to_string(), 4),
                ("turn_2".to_string(), "turn_completed".to_string(), 5),
            ]
        );
    }

    #[test]
    fn equal_positions_preserve_projection_order_instead_of_inferring_from_event_ids() {
        let first = task_event_record(
            "thread_1",
            "z-event",
            "assistant_message",
            "Observed first",
            None,
            100,
        );
        let second = task_event_record(
            "thread_1",
            "a-event",
            "assistant_message",
            "Observed second",
            None,
            100,
        );
        let mut events = vec![first, second];

        sort_task_events(&mut events);

        assert_eq!(
            events
                .into_iter()
                .map(|event| (event.id, event.position.index))
                .collect::<Vec<_>>(),
            vec![
                ("thread_1:z-event".to_string(), 0),
                ("thread_1:a-event".to_string(), 0),
            ]
        );
    }

    #[test]
    fn live_task_event_cache_preserves_latest_transient_item_state() {
        let cache = TurnEventCache::default();
        let mut started = task_event_record(
            "thread_1",
            "turn_1:command_1",
            "command_execution",
            "Command started",
            Some(json!({
                "status": "inProgress",
                "output": "test result: ok"
            })),
            10,
        );
        started.activity_status = Some(ActivityStatus::InProgress);
        let mut completed = task_event_record(
            "thread_1",
            "turn_1:command_1",
            "command_execution",
            "Command completed",
            Some(json!({ "status": "completed" })),
            20,
        );
        completed.activity_status = Some(ActivityStatus::Completed);

        cache.record_provider_lifecycle(started.clone());
        cache.record_provider_lifecycle(completed.clone());
        cache.record_provider_lifecycle(task_event_record(
            "thread_2",
            "turn_2:command_1",
            "command_execution",
            "Other command",
            None,
            30,
        ));

        let merged = cache.for_thread("thread_1");
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].summary, completed.summary);
        assert_eq!(merged[0].payload.as_ref().unwrap()["status"], "completed");
        assert_eq!(
            merged[0].position.anchor_ms, started.position.anchor_ms,
            "completing an item must not move it from its original timeline position"
        );
        assert_eq!(
            merged[0].payload.as_ref().unwrap()["output"],
            "test result: ok"
        );

        let mut stale_replay = started;
        stale_replay.position.anchor_ms = 30;
        stale_replay.observed_ms = Some(30);
        cache.record_provider_lifecycle(stale_replay);
        let merged = cache.for_thread("thread_1");
        assert_eq!(merged[0].summary, completed.summary);
        assert_eq!(merged[0].payload.as_ref().unwrap()["status"], "completed");
    }

    #[test]
    fn live_task_event_cache_preserves_items_omitted_from_later_thread_reads() {
        let cache = TurnEventCache::default();
        let command = task_event_record(
            "thread_1",
            "turn_1:command_1",
            "command_execution",
            "Command completed",
            Some(json!({
                "command": "printf caffold-command",
                "status": "completed"
            })),
            20,
        );

        cache.observe_provider_lifecycle(std::slice::from_ref(&command));
        let merged = cache.for_thread("thread_1");
        let mut positioned_command = command;
        positioned_command.scope = TaskEventScope::Identity;

        assert_eq!(merged, vec![positioned_command]);
    }

    #[test]
    fn canonical_user_message_replaces_the_locally_accepted_prompt() {
        let cache = TurnEventCache::default();
        let image = "data:image/png;base64,aGVsbG8=".to_string();
        let accepted = codex_item(
            ActivityStatus::Completed,
            json!({
                "type": "userMessage",
                "id": "accepted_projection",
                "clientId": "message_1",
                "content": [
                    { "type": "text", "text": "Inspect this image" },
                    { "type": "image", "url": image }
                ]
            }),
        )
        .expect("accepted user message");
        cache.record_accepted(accepted_user_message_event(
            "thread_1", "turn_1", &accepted, 10,
        ));
        let canonical = codex_item_event(
            "turn_1",
            20,
            ActivityStatus::Completed,
            json!({
                "type": "userMessage",
                "id": "item_prompt",
                "clientId": "message_1",
                "content": [
                    { "type": "text", "text": "Inspect this image" },
                    { "type": "image", "url": image }
                ]
            }),
        )
        .expect("canonical user message");

        let canonical = cache.record_provider_lifecycle(canonical);

        let merged = cache.for_thread("thread_1");
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].id, canonical.id);
        assert_eq!(merged[0].position.anchor_ms, canonical.position.anchor_ms);
        assert_eq!(merged[0].payload.as_ref().unwrap()["itemId"], "message_1");
    }

    #[test]
    fn later_accepted_submission_does_not_relabel_provider_causality() {
        let events = TaskEvents::default();
        let provider = codex_item_event(
            "turn_1",
            10,
            ActivityStatus::Completed,
            json!({
                "type": "userMessage",
                "id": "provider_prompt",
                "clientId": "message_1",
                "content": [{ "type": "text", "text": "Keep provider causality" }]
            }),
        )
        .expect("provider user message");
        events.publish_provider_lifecycle(provider, 4);

        let accepted = codex_item(
            ActivityStatus::Completed,
            json!({
                "type": "userMessage",
                "id": "accepted_projection",
                "clientId": "message_1",
                "content": [{ "type": "text", "text": "Keep provider causality" }]
            }),
        )
        .expect("accepted user message");
        events.publish_accepted_submission(
            accepted_user_message_event("thread_1", "turn_1", &accepted, 20),
            Some(6),
        );

        let snapshot = events.snapshot_for_thread("thread_1");
        let observation = &snapshot.observations[0];
        assert_eq!(
            observation.source,
            TaskEventObservationSource::ProviderLifecycle
        );
        assert_eq!(observation.session_revision, Some(4));
        assert_eq!(observation.event.position.anchor_ms, 10);
    }

    #[test]
    fn late_local_acceptance_does_not_duplicate_an_existing_canonical_prompt() {
        let cache = TurnEventCache::default();
        let canonical = codex_item_event(
            "turn_1",
            20,
            ActivityStatus::Completed,
            json!({
                "type": "userMessage",
                "id": "item_prompt",
                "clientId": "message_1",
                "content": [{ "type": "text", "text": "Already canonical" }]
            }),
        )
        .expect("canonical user message");
        let mut canonical = canonical;
        canonical
            .payload
            .as_mut()
            .and_then(JsonValue::as_object_mut)
            .unwrap()
            .insert("owner".to_string(), json!("provider"));
        let canonical = cache.record_provider_lifecycle(canonical);

        let accepted = codex_item(
            ActivityStatus::Completed,
            json!({
                "type": "userMessage",
                "id": "accepted_projection",
                "clientId": "message_1",
                "content": [{ "type": "text", "text": "Already canonical" }]
            }),
        )
        .expect("accepted user message");
        let mut accepted = accepted_user_message_event("thread_1", "turn_1", &accepted, 30);
        accepted
            .payload
            .as_mut()
            .and_then(JsonValue::as_object_mut)
            .unwrap()
            .insert("owner".to_string(), json!("accepted"));
        cache.record_accepted(accepted);

        let merged = cache.for_thread("thread_1");
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].id, canonical.id);
        assert_eq!(merged[0].position.anchor_ms, canonical.position.anchor_ms);
        assert_eq!(merged[0].payload.as_ref().unwrap()["itemId"], "message_1");
        assert_eq!(merged[0].payload.as_ref().unwrap()["owner"], "provider");
    }

    #[test]
    fn matching_words_do_not_erase_a_second_accepted_prompt() {
        let cache = TurnEventCache::default();
        let first = codex_item_event(
            "turn_1",
            20,
            ActivityStatus::Completed,
            json!({
                "type": "userMessage",
                "id": "item_prompt_1",
                "clientId": "message_1",
                "content": [{ "type": "text", "text": "Repeat this" }]
            }),
        )
        .expect("first canonical user message");
        cache.record_provider_lifecycle(first);

        let second = codex_item(
            ActivityStatus::Completed,
            json!({
                "type": "userMessage",
                "id": "accepted_projection_2",
                "clientId": "message_2",
                "content": [{ "type": "text", "text": "Repeat this" }]
            }),
        )
        .expect("second accepted user message");
        cache.record_accepted(accepted_user_message_event(
            "thread_1", "turn_1", &second, 30,
        ));

        assert_eq!(
            cache.for_thread("thread_1").len(),
            2,
            "equal presentation is not evidence that two accepted messages are one"
        );
    }

    #[tokio::test]
    async fn a_recorded_delta_keeps_its_publication_revision_after_a_newer_snapshot() {
        let events = TaskEvents::default();
        let mut subscriber = events.subscribe();
        let recorded = events.record_local(task_event_record(
            "thread_1",
            "approval_requested:approval_1",
            "approval_requested",
            "Approval required",
            None,
            10,
        ));

        let snapshot = events.snapshot_for_thread("thread_1");
        events.broadcast(recorded.clone());
        let delivered = subscriber.recv().await.expect("recorded event broadcast");

        assert_eq!(delivered.revision, recorded.revision);
        assert!(
            delivered.revision < snapshot.revision,
            "delivery after snapshot capture must not borrow the snapshot's later revision"
        );
        assert_eq!(snapshot.observations.len(), 1);
        assert_eq!(
            snapshot.observations[0].publication_revision, recorded.revision,
            "the snapshot watermark covers the exact cached publication"
        );
    }

    #[test]
    fn provider_observations_retain_session_causality_beside_publication_order() {
        let events = TaskEvents::default();
        let published = events.publish_provider_lifecycle(
            task_event_record(
                "thread_1",
                "turn_1:item_1",
                "assistant_message",
                "Assistant response",
                None,
                10,
            ),
            41,
        );

        let snapshot = events.snapshot_for_thread("thread_1");
        let observation = &snapshot.observations[0];

        assert_eq!(observation.event.id, published.event.id);
        assert_eq!(observation.session_revision, Some(41));
        assert_eq!(observation.publication_revision, published.revision);
        assert!(snapshot.revision > published.revision);
    }

    #[test]
    fn repeated_provider_reports_keep_arrival_order_and_latest_session_causality_separate() {
        let events = TaskEvents::default();
        let report = |summary: &str, status: ActivityStatus, anchor_ms| {
            let mut event = task_event_record(
                "thread_1",
                "turn_1:item_1",
                "command_execution",
                summary,
                Some(json!({ "status": status })),
                anchor_ms,
            );
            event.activity_status = Some(status);
            event
        };
        let first = events.publish_provider_lifecycle(
            report("Command running", ActivityStatus::InProgress, 10),
            41,
        );
        let second = events.publish_provider_lifecycle(
            report("Command completed", ActivityStatus::Completed, 20),
            42,
        );
        let replay = events
            .publish_provider_lifecycle(report("Older replay", ActivityStatus::InProgress, 5), 43);

        assert!(first.revision < second.revision && second.revision < replay.revision);
        let snapshot = events.snapshot_for_thread("thread_1");
        assert_eq!(snapshot.observations.len(), 1);
        assert_eq!(snapshot.observations[0].session_revision, Some(42));
        assert_eq!(snapshot.observations[0].event.summary, "Command completed");
        assert_eq!(
            snapshot.observations[0].event.payload.as_ref().unwrap()["status"],
            "completed"
        );
        assert_eq!(
            snapshot.observations[0].publication_revision, replay.revision,
            "publication order records arrival even when provider causality says it is a replay"
        );
    }

    #[tokio::test]
    async fn accepted_prompt_broadcasts_the_adapter_item_identity() {
        let events = TaskEvents::default();
        let mut subscriber = events.subscribe();
        let accepted = codex_item(
            ActivityStatus::Completed,
            json!({
                "type": "userMessage",
                "id": "provider_projection",
                "clientId": "message_1",
                "content": [{ "type": "text", "text": "Keep the identity" }]
            }),
        )
        .expect("accepted user message");

        let published = events.publish_accepted_submission(
            accepted_user_message_event("thread_1", "turn_1", &accepted, 10),
            None,
        );
        let broadcast = subscriber.recv().await.expect("accepted prompt broadcast");

        assert_eq!(broadcast, published);
        assert_eq!(published.event.id, "thread_1:turn_1:message_1");
        assert_eq!(published.event.position.anchor_ms, 10);
        assert_eq!(
            published.event.payload.as_ref().unwrap()["itemId"],
            "message_1"
        );
        assert!(
            published
                .event
                .payload
                .as_ref()
                .unwrap()
                .get("pendingCanonical")
                .is_none(),
            "an adapter-owned item is canonical already"
        );
    }

    #[test]
    fn reasoning_content_without_summary_is_preserved() {
        let temp = tempfile::tempdir().unwrap();
        let thread = json!({
            "id": "thread_1",
            "preview": "Inspect the diff",
            "cwd": temp.path().join("project").display().to_string(),
            "createdAt": 1.0,
            "updatedAt": 2.0,
            "status": { "type": "idle" },
            "turns": [
                {
                    "id": "turn_1",
                    "status": "completed",
                    "startedAt": 1.0,
                    "items": [
                        {
                            "type": "reasoning",
                            "id": "item_reasoning",
                            "content": ["Reasoned without a summary"]
                        }
                    ]
                }
            ]
        });

        let events = thread_events(&conversation(thread));
        let reasoning = events
            .iter()
            .find(|event| event.event_type == "reasoning")
            .unwrap();

        assert_eq!(reasoning.summary, "Reasoning");
        assert_eq!(
            reasoning.payload.as_ref().unwrap()["content"][0],
            "Reasoned without a summary"
        );
    }

    #[test]
    fn an_agent_failure_crosses_as_its_own_event_rather_than_a_message() {
        let event = task_event_from_item(
            "thread-1",
            "turn-1",
            1,
            &ConversationItem {
                id: "item-1".to_string(),
                observed_at_ms: None,
                status: agent::ActivityStatus::Completed,
                kind: ItemKind::Failure {
                    text: "API Error: Connection refused".to_string(),
                },
            },
        )
        .unwrap();

        assert_eq!(event.event_type, "agent_failure");
        assert_eq!(event.summary, "Agent failure");
        assert_eq!(
            event.payload.as_ref().unwrap()["text"],
            "API Error: Connection refused"
        );
    }

    #[test]
    fn raw_response_items_normalize_assistant_messages() {
        let event = codex_response_event(
            "turn_1",
            1,
            json!({
                "type": "message",
                "id": "raw_answer",
                "role": "assistant",
                "content": [{ "type": "output_text", "text": "Raw response fallback." }],
                "phase": "final"
            }),
        )
        .unwrap();

        assert_eq!(event.event_type, "assistant_message");
        assert_eq!(
            event.payload.as_ref().unwrap()["text"],
            "Raw response fallback."
        );
    }

    #[test]
    fn raw_response_reasoning_content_without_summary_is_preserved() {
        let event = codex_response_event(
            "turn_1",
            1,
            json!({
                "type": "reasoning",
                "id": "raw_reasoning",
                "content": [
                    { "type": "reasoning_text", "text": "Raw reasoning content" }
                ]
            }),
        )
        .unwrap();

        assert_eq!(event.event_type, "reasoning");
        assert_eq!(event.summary, "Reasoning");
        assert_eq!(
            event.payload.as_ref().unwrap()["content"][0],
            "Raw reasoning content"
        );
    }
}
