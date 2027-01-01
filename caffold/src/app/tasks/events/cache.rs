//! Ephemeral conversation retention removes whole turns. Partial observations
//! remain partial until the provider supplies a complete history baseline.
//!
//! The latest turn, the newest turns that fill a current-page answer, and one
//! historical continuation are protected. The item budget only removes other
//! completed turns; it never asks the provider to fill unused capacity.
//! Publication order survives ordinary eviction.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

#[cfg(test)]
use super::TaskEventSnapshot;
use crate::agent::{ActivityStatus, Turn, TurnPage, TurnStatus};
#[cfg(test)]
use std::collections::HashSet;
use uuid::Uuid;

use super::super::detail::TASK_DETAIL_EVENT_LIMIT;
use super::{
    TaskEventObservation, TaskEventObservationSource, TaskEventPosition, TaskEventPublication,
    TaskEventRecord, TaskEventScope, TaskHistoryCursor, TaskHistoryPage,
    advance_cached_observation, project_primary_record, provider_lifecycle_regresses,
    sort_task_events, task_event_turn_id,
};

pub(super) const RETAINED_ITEM_LIMIT: usize = 300;

#[derive(Default)]
struct ThreadEvents {
    reset_revision: u64,
    epoch: Option<Uuid>,
    turns: HashMap<String, CachedTurn>,
    supplemental: Vec<TaskEventObservation>,
    latest: Option<String>,
    latest_revision: u64,
    historical: Option<String>,
    access: u64,
    revision: u64,
    history_request: u64,
    pages: HashMap<Option<String>, PageTurns>,
}

struct PageTurns {
    ids: Vec<String>,
    next: Option<String>,
    base_revision: u64,
}

struct CachedTurn {
    events: Vec<TaskEventObservation>,
    anchor_ms: u64,
    complete_live: bool,
    mixed_sources: bool,
    terminal: bool,
    history_revision: Option<u64>,
    final_answer: Option<FinalAnswerObservation>,
    access: u64,
}

struct FinalAnswerObservation {
    epoch: u64,
    text: String,
}

#[derive(Clone)]
pub(super) struct TurnEventCache {
    epoch: Uuid,
    state: Arc<Mutex<HashMap<String, ThreadEvents>>>,
}

impl Default for TurnEventCache {
    fn default() -> Self {
        Self {
            epoch: Uuid::new_v4(),
            state: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

impl TurnEventCache {
    pub(super) fn replace_conversation(&self, thread_id: &str) {
        let mut state = self.state.lock().expect("conversation cache lock");
        let thread = state.entry(thread_id.into()).or_default();
        let revision = thread.revision.saturating_add(1);
        *thread = ThreadEvents {
            revision,
            reset_revision: revision,
            epoch: Some(Uuid::new_v4()),
            history_request: thread.history_request.saturating_add(1),
            ..ThreadEvents::default()
        };
    }

    pub(super) fn record_observation(
        &self,
        event: TaskEventRecord,
        source: TaskEventObservationSource,
        session_revision: Option<u64>,
    ) -> TaskEventPublication {
        self.record(event, source, session_revision, None)
    }

    pub(super) fn record_session_event(
        &self,
        event: TaskEventRecord,
        revision: u64,
        observation_epoch: u64,
    ) -> TaskEventPublication {
        self.record(
            event,
            TaskEventObservationSource::ProviderLifecycle,
            Some(revision),
            Some(observation_epoch),
        )
    }

    fn record(
        &self,
        mut event: TaskEventRecord,
        source: TaskEventObservationSource,
        session_revision: Option<u64>,
        observation_epoch: Option<u64>,
    ) -> TaskEventPublication {
        let mut state = self.state.lock().expect("conversation cache lock");
        let thread = state.entry(event.task_id.clone()).or_default();
        thread.revision = thread.revision.saturating_add(1);
        thread.access = thread.access.saturating_add(1);
        let revision = thread.revision;
        let turn_id = task_event_turn_id(&event).map(str::to_string);
        if turn_id.is_none() || source == TaskEventObservationSource::LocalProjection {
            event.scope = TaskEventScope::Identity;
        }

        let events = if let Some(turn_id) = turn_id {
            let turn = thread
                .turns
                .entry(turn_id.clone())
                .or_insert_with(|| CachedTurn::new(event.position.anchor_ms, thread.access));
            turn.access = thread.access;
            if source == TaskEventObservationSource::ProviderLifecycle {
                match event.event_type.as_str() {
                    "turn_started" => {
                        turn.complete_live = true;
                        if !turn.terminal {
                            thread.latest = Some(turn_id.clone());
                            thread.latest_revision =
                                session_revision.unwrap_or(thread.latest_revision);
                            let page = thread.pages.entry(None).or_insert_with(|| PageTurns {
                                ids: Vec::new(),
                                next: None,
                                base_revision: 0,
                            });
                            if !page.ids.contains(&turn_id) {
                                page.ids.insert(0, turn_id.clone());
                            }
                        }
                    }
                    "turn_completed" => {
                        turn.terminal = true;
                        turn.final_answer = None;
                    }
                    "assistant_message" => {
                        if let Some(epoch) = observation_epoch
                            && event.activity_status == Some(ActivityStatus::Completed)
                            && let Some(payload) = event.payload.as_ref()
                            && payload["phase"] == "final"
                            && let Some(text) = payload["text"].as_str()
                        {
                            turn.final_answer = Some(FinalAnswerObservation {
                                epoch,
                                text: text.to_owned(),
                            });
                        }
                    }
                    _ => {}
                }
            }

            if thread.latest.is_none() && source != TaskEventObservationSource::LocalProjection {
                thread.latest = Some(turn_id.clone());
                let page = thread.pages.entry(None).or_insert_with(|| PageTurns {
                    ids: Vec::new(),
                    next: None,
                    base_revision: 0,
                });
                if !page.ids.contains(&turn_id) {
                    page.ids.insert(0, turn_id);
                }
            }

            if event.event_type != "turn_completed" {
                event.position.anchor_ms = turn.anchor_ms;
                event.position.index = if event.event_type == "turn_started" {
                    0
                } else {
                    turn.events
                        .iter()
                        .filter(|entry| entry.event.position.anchor_ms == turn.anchor_ms)
                        .map(|entry| entry.event.position.index)
                        .max()
                        .unwrap_or(0)
                        .saturating_add(1)
                };
            }
            &mut turn.events
        } else {
            &mut thread.supplemental
        };

        if let Some(existing) = events.iter_mut().find(|entry| entry.event.id == event.id) {
            let (merged, source, session_revision) =
                advance_cached_observation(existing, event, source, session_revision);
            existing.event = merged;
            existing.source = source;
            existing.session_revision = session_revision;
            existing.publication_revision = revision;
            event = existing.event.clone();
        } else {
            events.push(TaskEventObservation {
                event: event.clone(),
                publication_revision: revision,
                session_revision,
                source,
            });
        }
        thread.evict();
        TaskEventPublication { revision, event }
    }

    /// A notice uses the final answer received on this observation before
    /// history reconciliation can supply or change any of its fields.
    pub(super) fn observed_final_answer(
        &self,
        thread_id: &str,
        turn_id: &str,
        observation_epoch: u64,
    ) -> Option<String> {
        let state = self.state.lock().expect("conversation cache lock");
        let turn = state.get(thread_id)?.turns.get(turn_id)?;
        let answer = turn.final_answer.as_ref()?;
        (answer.epoch == observation_epoch).then(|| answer.text.clone())
    }

    /// Accept one read under the same lock used by live publication. Callers
    /// capture the response and continuation before trimming its retained copy.
    pub(super) fn accept_page(
        &self,
        thread_id: &str,
        page: &TurnPage,
        mut by_turn: HashMap<String, Vec<TaskEventRecord>>,
        base_revision: u64,
        cursor: Option<&str>,
    ) -> TaskHistoryPage {
        let mut state = self.state.lock().expect("conversation cache lock");
        let thread = state.entry(thread_id.to_string()).or_default();
        let mut events = Vec::new();
        for (index, turn) in page.turns.iter().enumerate() {
            events.extend(thread.accept_history(
                turn,
                by_turn.remove(&turn.id).unwrap_or_default(),
                base_revision,
                cursor.is_none() && index == 0,
            ));
        }
        thread.remember_page(cursor, page, base_revision);

        let next = page.next_cursor.as_ref().map(|cursor| TaskHistoryCursor {
            turns: Some(cursor.clone()),
            ..TaskHistoryCursor::default()
        });
        let owns_extent = (cursor.is_some()
            || !thread.turns.values().any(|turn| turn.mixed_sources))
            && page
                .turns
                .iter()
                .all(|turn| !thread.turns[&turn.id].mixed_sources);
        thread.publish_page(self.epoch, events, next, owns_extent)
    }

    #[cfg(test)]
    pub(super) fn accept_history(
        &self,
        thread_id: &str,
        turn: &Turn,
        incoming: Vec<TaskEventRecord>,
        base_revision: u64,
        latest: bool,
    ) -> Vec<TaskEventRecord> {
        self.state
            .lock()
            .unwrap()
            .entry(thread_id.to_string())
            .or_default()
            .accept_history(turn, incoming, base_revision, latest)
    }

    pub(super) fn begin_history_request(&self, thread_id: &str) -> u64 {
        let mut state = self.state.lock().expect("conversation cache lock");
        let thread = state.entry(thread_id.to_string()).or_default();
        thread.history_request = thread.history_request.saturating_add(1);
        thread.history_request
    }

    /// A missing turn stops this window. Its continuation reloads that exact
    /// provider page; retained neighbors do not authorize skipping the gap.
    pub(super) fn cached_page(
        &self,
        thread_id: &str,
        cursor: &TaskHistoryCursor,
    ) -> Option<TaskHistoryPage> {
        let mut state = self.state.lock().expect("conversation cache lock");
        let thread = state.get_mut(thread_id)?;
        let current = cursor == &TaskHistoryCursor::default();
        let mut events = Vec::new();
        if current {
            events.extend(thread.supplemental.iter().map(|entry| entry.event.clone()));
        }

        let Some(page) = thread.pages.get(&cursor.turns) else {
            if !current {
                return None;
            }
            for turn in thread.turns.values() {
                events.extend(turn.events.iter().map(|entry| entry.event.clone()));
            }
            return Some(thread.publish_page(self.epoch, events, None, false));
        };

        let start = match cursor.turn_id.as_ref() {
            Some(id) => page.ids.iter().position(|candidate| candidate == id)?,
            None => 0,
        };
        // A latest snapshot can cover records outside this provider page. An
        // empty read after a gap does not prove that retained evidence vanished.
        let mut owns_extent = !current || !thread.turns.values().any(|turn| turn.mixed_sources);
        let mut next = page.next.as_ref().map(|cursor| TaskHistoryCursor {
            turns: Some(cursor.clone()),
            ..TaskHistoryCursor::default()
        });
        for (offset, id) in page.ids[start..].iter().enumerate() {
            let Some(turn) = thread.turns.get_mut(id) else {
                if offset == 0 {
                    return None;
                }
                next = Some(TaskHistoryCursor {
                    turns: cursor.turns.clone(),
                    turn_id: Some(id.clone()),
                    before: None,
                    item_id: None,
                });
                break;
            };
            thread.access = thread.access.saturating_add(1);
            turn.access = thread.access;
            owns_extent &=
                !turn.mixed_sources && (turn.complete_live || turn.history_revision.is_some());
            events.extend(turn.events.iter().map(|entry| entry.event.clone()));
        }
        Some(thread.publish_page(self.epoch, events, next, owns_extent))
    }

    pub(super) fn finish_history_request(
        &self,
        thread_id: &str,
        request: u64,
        turn_id: Option<&str>,
    ) {
        let mut state = self.state.lock().expect("conversation cache lock");
        if let Some(thread) = state.get_mut(thread_id) {
            if thread.history_request == request {
                thread.historical = turn_id.map(str::to_string);
            }
            thread.evict();
        }
    }

    pub(super) fn trim(&self, thread_id: &str) {
        if let Some(thread) = self
            .state
            .lock()
            .expect("conversation cache lock")
            .get_mut(thread_id)
        {
            thread.evict();
        }
    }

    #[cfg(test)]
    pub(super) fn snapshot_for_thread(&self, thread_id: &str) -> TaskEventSnapshot {
        let mut state = self.state.lock().expect("conversation cache lock");
        let thread = state.entry(thread_id.to_string()).or_default();
        thread.revision = thread.revision.saturating_add(1);
        TaskEventSnapshot {
            revision: thread.revision,
            observations: thread
                .turns
                .values()
                .flat_map(|turn| turn.events.iter())
                .chain(thread.supplemental.iter())
                .cloned()
                .collect(),
            fully_observed_turns: thread
                .turns
                .iter()
                .filter(|(_, turn)| turn.complete_live)
                .map(|(id, _)| id.clone())
                .collect(),
        }
    }

    /// Stop treating one turn as fully observed live, so the next history read
    /// decides what it holds.
    pub(super) fn release_live_turn(&self, thread_id: &str, turn_id: &str) {
        let mut state = self.state.lock().expect("conversation cache lock");
        if let Some(turn) = state
            .get_mut(thread_id)
            .and_then(|thread| thread.turns.get_mut(turn_id))
        {
            turn.complete_live = false;
        }
    }

    pub(super) fn invalidate_continuity(&self, thread_id: &str) {
        let mut state = self.state.lock().expect("conversation cache lock");
        if let Some(thread) = state.get_mut(thread_id) {
            for turn in thread.turns.values_mut() {
                turn.complete_live = false;
                turn.final_answer = None;
                turn.history_revision = None;
                turn.mixed_sources = true;
            }
            thread.latest = None;
            thread.latest_revision = 0;
            thread.historical = None;
            thread.pages.clear();
            thread.history_request = thread.history_request.saturating_add(1);
            thread.revision = thread.revision.saturating_add(1);
        }
    }

    pub(super) fn remove_thread(&self, thread_id: &str) {
        self.state
            .lock()
            .expect("conversation cache lock")
            .remove(thread_id);
    }

    #[cfg(test)]
    pub(super) fn for_thread(&self, thread_id: &str) -> Vec<TaskEventRecord> {
        let mut events = self
            .snapshot_for_thread(thread_id)
            .observations
            .into_iter()
            .map(|entry| entry.event)
            .collect::<Vec<_>>();
        sort_task_events(&mut events);
        events
    }

    #[cfg(test)]
    pub(super) fn fully_observed_turns(&self, thread_id: &str) -> HashSet<String> {
        self.snapshot_for_thread(thread_id).fully_observed_turns
    }

    #[cfg(test)]
    pub(super) fn observe_provider_lifecycle(&self, events: &[TaskEventRecord]) {
        for event in events {
            self.record_provider_lifecycle(event.clone());
        }
    }

    #[cfg(test)]
    pub(super) fn record_provider_lifecycle(&self, event: TaskEventRecord) -> TaskEventRecord {
        self.record_observation(event, TaskEventObservationSource::ProviderLifecycle, None)
            .event
    }

    #[cfg(test)]
    pub(super) fn record_accepted(&self, event: TaskEventRecord) -> TaskEventRecord {
        self.record_observation(event, TaskEventObservationSource::AcceptedSubmission, None)
            .event
    }

    #[cfg(test)]
    pub(super) fn record_local(&self, event: TaskEventRecord) -> TaskEventRecord {
        self.record_observation(event, TaskEventObservationSource::LocalProjection, None)
            .event
    }
}

impl CachedTurn {
    fn new(anchor_ms: u64, access: u64) -> Self {
        Self {
            events: Vec::new(),
            anchor_ms,
            complete_live: false,
            mixed_sources: false,
            terminal: false,
            history_revision: None,
            final_answer: None,
            access,
        }
    }

    fn item_count(&self) -> usize {
        self.events
            .iter()
            .filter(|entry| {
                !matches!(
                    entry.event.event_type.as_str(),
                    "turn_started" | "turn_completed"
                ) && entry.source != TaskEventObservationSource::LocalProjection
            })
            .count()
    }
}

impl ThreadEvents {
    fn accept_history(
        &mut self,
        turn: &Turn,
        incoming: Vec<TaskEventRecord>,
        base_revision: u64,
        latest: bool,
    ) -> Vec<TaskEventRecord> {
        self.access = self.access.saturating_add(1);
        let anchor = turn
            .started_at_ms
            .or(turn.completed_at_ms)
            .or_else(|| incoming.first().map(|event| event.position.anchor_ms))
            .unwrap_or(0);
        let cached = self
            .turns
            .entry(turn.id.clone())
            .or_insert_with(|| CachedTurn::new(anchor, self.access));
        cached.access = self.access;
        if latest && self.latest_revision <= base_revision {
            self.latest = Some(turn.id.clone());
            self.latest_revision = base_revision;
        }

        if cached
            .history_revision
            .is_none_or(|revision| revision <= base_revision)
        {
            cached.terminal |= turn.status != TurnStatus::InProgress;
            if !cached.complete_live {
                let renumbered = cached.history_revision.is_none();
                if renumbered {
                    cached.anchor_ms = anchor;
                }
                let mut previous = std::mem::take(&mut cached.events);
                let mut retained = Vec::<TaskEventObservation>::new();
                for mut event in incoming {
                    if event.event_type != "turn_completed" {
                        event.position.anchor_ms = cached.anchor_ms;
                    }
                    let mut source = TaskEventObservationSource::ProviderHistory;
                    let mut session_revision = Some(base_revision);
                    let prior = previous.iter().find(|entry| entry.event.id == event.id);
                    if let Some(prior) = prior {
                        let live_is_newer = prior.source
                            == TaskEventObservationSource::ProviderLifecycle
                            && prior
                                .session_revision
                                .is_some_and(|revision| revision > base_revision)
                            && !provider_lifecycle_regresses(&event, &prior.event);
                        let position = if cached.history_revision.is_some() {
                            prior.event.position
                        } else {
                            event.position
                        };
                        event = if live_is_newer {
                            source = prior.source;
                            session_revision = prior.session_revision;
                            let kind = event.event_type.clone();
                            let mut merged =
                                project_primary_record(prior.event.clone(), event, position);
                            merged.event_type = kind;
                            merged
                        } else {
                            project_primary_record(event, prior.event.clone(), position)
                        };
                    }

                    let observation = TaskEventObservation {
                        event,
                        publication_revision: self.revision,
                        session_revision,
                        source,
                    };
                    if let Some(existing) = retained
                        .iter_mut()
                        .find(|entry| entry.event.id == observation.event.id)
                    {
                        *existing = observation;
                    } else {
                        retained.push(observation);
                    }
                }

                let listed = retained.len();
                // A read owns its own history IDs. An unmatched live or
                // accepted ID may name an item the read lists differently, so
                // while the read lists the turn as running, that report stays
                // and leaves membership unresolved. A read that lists the turn
                // as ended replaces every such report accepted before it began.
                // A Caffold-owned projection is never listed and always stays.
                let listed_as_ended = turn.status != TurnStatus::InProgress;
                let mut unresolved = false;

                // A first read numbers the turn in the provider's order, while
                // what was reported before it was numbered as it arrived. What
                // stays moves into the read's numbering in the order observed,
                // so a record seen before anything the read lists goes right
                // before the first listed record seen after it.
                let mut followed = None;
                if renumbered {
                    previous.sort_by_key(|entry| {
                        (entry.event.position.anchor_ms, entry.event.position.index)
                    });
                    followed = previous
                        .iter()
                        .find_map(|entry| {
                            retained[..listed]
                                .iter()
                                .find(|record| record.event.id == entry.event.id)
                                .and_then(|record| numbered_index(&record.event))
                        })
                        .map(|index| index.saturating_sub(1));
                }
                for mut observation in previous {
                    if let Some(entry) = retained
                        .iter()
                        .find(|entry| entry.event.id == observation.event.id)
                    {
                        followed = followed.max(numbered_index(&entry.event));
                        continue;
                    }
                    if observation.source == TaskEventObservationSource::ProviderHistory {
                        continue;
                    }
                    if observation.source != TaskEventObservationSource::LocalProjection {
                        if listed_as_ended
                            && observation
                                .session_revision
                                .is_some_and(|revision| revision <= base_revision)
                        {
                            continue;
                        }
                        unresolved = true;
                    }

                    if renumbered
                        && let Some(index) =
                            renumbered_index(&retained[..listed], &observation.event, followed)
                    {
                        observation.event.position = TaskEventPosition {
                            anchor_ms: cached.anchor_ms,
                            index,
                        };
                        followed = followed.max(Some(index));
                    }
                    retained.push(observation);
                }
                cached.mixed_sources = unresolved;
                cached.events = retained;
            }
            cached.history_revision = Some(base_revision);
        }

        let mut events = cached
            .events
            .iter()
            .map(|entry| entry.event.clone())
            .collect::<Vec<_>>();
        sort_task_events(&mut events);
        events
    }

    /// Publish the page and its independent updates at the same watermark.
    /// Turn-linked local records retain their place beside their tool call.
    fn publish_page(
        &mut self,
        epoch: Uuid,
        mut events: Vec<TaskEventRecord>,
        next: Option<TaskHistoryCursor>,
        owns_extent: bool,
    ) -> TaskHistoryPage {
        let supplemental = events
            .extract_if(.., |event| event.scope == TaskEventScope::Identity)
            .collect::<Vec<_>>();
        sort_task_events(&mut events);
        self.revision = self.revision.saturating_add(1);
        TaskHistoryPage {
            reset_revision: self.reset_revision,
            epoch: self.epoch.unwrap_or(epoch).to_string(),
            events,
            supplemental,
            next,
            revision: self.revision,
            owns_extent,
        }
    }

    fn remember_page(&mut self, cursor: Option<&str>, page: &TurnPage, base_revision: u64) {
        let key = cursor.map(str::to_string);
        if self
            .pages
            .get(&key)
            .is_some_and(|previous| previous.base_revision > base_revision)
        {
            return;
        }

        let mut ids = page
            .turns
            .iter()
            .map(|turn| turn.id.clone())
            .collect::<Vec<_>>();
        if cursor.is_none()
            && let Some(previous) = self.pages.get(&None)
        {
            // A prompt can be live before the provider's log includes it.
            // Keep that leading journal even when the read began after it.
            let mut newer = previous
                .ids
                .iter()
                .take_while(|id| {
                    self.latest_revision > base_revision
                        || self.turns.get(*id).is_some_and(|turn| {
                            turn.complete_live && turn.history_revision.is_none()
                        })
                })
                .filter(|id| !ids.contains(id))
                .cloned()
                .collect::<Vec<_>>();
            if self.latest_revision <= base_revision
                && let Some(latest) = newer.first()
            {
                self.latest = Some(latest.clone());
            }
            newer.append(&mut ids);
            ids = newer;
        }
        self.pages.insert(
            key,
            PageTurns {
                ids,
                next: page.next_cursor.clone(),
                base_revision,
            },
        );
    }

    fn evict(&mut self) {
        let latest_window = self.latest_window_turns();
        let protected = |id: &str| {
            self.latest.as_deref() == Some(id)
                || self.historical.as_deref() == Some(id)
                || latest_window.contains(&id)
        };

        let mut count = self
            .turns
            .values()
            .map(CachedTurn::item_count)
            .sum::<usize>();
        let mut candidates = self
            .turns
            .iter()
            .filter(|(id, turn)| turn.terminal && !protected(id))
            .map(|(id, turn)| (turn.access, id.clone(), turn.item_count()))
            .collect::<Vec<_>>();
        candidates.sort();
        for (_, id, items) in candidates {
            if count > RETAINED_ITEM_LIMIT || items == 0 {
                self.turns.remove(&id);
                if items == 0 {
                    for page in self.pages.values_mut() {
                        page.ids.retain(|candidate| candidate != &id);
                    }
                }
                count -= items;
            }
        }

        self.pages.retain(|cursor, page| {
            cursor.is_none() || page.ids.iter().any(|id| self.turns.contains_key(id))
        });
    }

    /// The newest retained turns with items, through the one that completes a
    /// current-page answer's event limit.
    fn latest_window_turns(&self) -> Vec<&str> {
        let mut turns = Vec::new();
        let mut events = 0;
        let ids = self
            .pages
            .get(&None)
            .map(|page| page.ids.as_slice())
            .unwrap_or_default();
        for id in ids {
            let Some(turn) = self.turns.get(id).filter(|turn| turn.item_count() > 0) else {
                continue;
            };
            turns.push(id.as_str());
            events += turn
                .events
                .iter()
                .filter(|entry| entry.event.scope == TaskEventScope::History)
                .count();
            if events >= TASK_DETAIL_EVENT_LIMIT {
                break;
            }
        }
        turns
    }
}

/// Where a record a turn's first read does not list goes in that read's
/// numbering: right after the listed item it names, such as the tool call an
/// approval asks about; otherwise at `followed`, which keeps the order it was
/// observed in; otherwise after everything listed. It shares that place's
/// index, and equal indexes keep listed records first and the rest in the
/// order observed.
///
/// A turn's completion keeps its own place and is not renumbered.
fn renumbered_index(
    listed: &[TaskEventObservation],
    event: &TaskEventRecord,
    followed: Option<u32>,
) -> Option<u32> {
    numbered_index(event)?;
    let after_named = item_id(event).and_then(|named| {
        listed
            .iter()
            .filter(|entry| item_id(&entry.event) == Some(named))
            .filter_map(|entry| numbered_index(&entry.event))
            .max()
    });
    let after_listed = || {
        listed
            .iter()
            .filter_map(|entry| numbered_index(&entry.event))
            .max()
    };
    Some(
        after_named
            .or(followed)
            .or_else(after_listed)
            .unwrap_or_default(),
    )
}

/// A record's index within its turn's numbering, which a turn's completion,
/// placed at its own time, is not part of.
fn numbered_index(event: &TaskEventRecord) -> Option<u32> {
    (event.event_type != "turn_completed").then_some(event.position.index)
}

fn item_id(event: &TaskEventRecord) -> Option<&str> {
    event.payload.as_ref()?.get("itemId")?.as_str()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{
        ApprovalDecision, ApprovalDetail, ApprovalOutcome, ApprovalRequest, TurnOrigin, TurnState,
    };
    use crate::app::tasks::events::{
        TaskEvents, approval_requested_event, approval_resolved_event, task_event_record,
        turn_completed_event, turn_started_event,
    };
    use serde_json::json;

    fn item(turn_id: &str, id: &str, at: u64) -> TaskEventRecord {
        task_event_record(
            "thread",
            &format!("{turn_id}:{id}"),
            "agent_message",
            id,
            Some(json!({"turnId": turn_id, "itemId": id, "text": id})),
            at,
        )
    }

    fn start(id: &str, at: u64) -> TaskEventRecord {
        turn_started_event(
            "thread",
            &TurnState {
                id: id.into(),
                origin: TurnOrigin::Unknown,
                status: TurnStatus::InProgress,
                started_at_ms: Some(at),
                completed_at_ms: None,
            },
            at,
        )
    }

    fn history(id: &str, at: u64) -> Turn {
        Turn {
            id: id.into(),
            origin: TurnOrigin::Unknown,
            status: TurnStatus::Completed,
            started_at_ms: Some(at),
            completed_at_ms: Some(at + 1),
            items: vec![],
        }
    }

    #[test]
    fn a_gap_removes_the_final_answers_authority_for_a_notification() {
        let cache = TurnEventCache::default();
        let mut message = task_event_record(
            "thread",
            "current:answer",
            "assistant_message",
            "Assistant response",
            Some(json!({"turnId": "current", "phase": "final", "text": "The checks passed."})),
            101,
        );
        message.activity_status = Some(ActivityStatus::Completed);
        cache.record_session_event(message, 2, 1);
        assert_eq!(
            cache
                .observed_final_answer("thread", "current", 1)
                .as_deref(),
            Some("The checks passed.")
        );
        assert_eq!(cache.observed_final_answer("thread", "current", 2), None);

        cache.invalidate_continuity("thread");

        assert_eq!(cache.observed_final_answer("thread", "current", 1), None);
        assert!(
            cache
                .for_thread("thread")
                .iter()
                .any(|event| event.id == "thread:current:answer")
        );
    }

    #[test]
    fn a_history_read_does_not_supply_or_replace_a_live_final_answer() {
        let cache = TurnEventCache::default();
        let running = Turn {
            status: TurnStatus::InProgress,
            completed_at_ms: None,
            ..history("current", 100)
        };
        let mut history_answer = task_event_record(
            "thread",
            "current:answer",
            "assistant_message",
            "Assistant response",
            Some(json!({"turnId": "current", "phase": "final", "text": "Text from history"})),
            100,
        );
        history_answer.activity_status = Some(ActivityStatus::Completed);
        cache.accept_history("thread", &running, vec![history_answer.clone()], 1, true);
        assert_eq!(cache.observed_final_answer("thread", "current", 1), None);

        let mut live_answer = history_answer.clone();
        live_answer.payload.as_mut().unwrap()["text"] = json!("Text from the live event");
        cache.record_session_event(live_answer, 2, 1);
        cache.accept_history("thread", &running, vec![history_answer], 2, true);

        assert_eq!(
            cache
                .observed_final_answer("thread", "current", 1)
                .as_deref(),
            Some("Text from the live event")
        );
        assert!(cache.fully_observed_turns("thread").is_empty());
    }

    #[test]
    fn continuous_long_turn_keeps_every_item_and_its_position_through_history() {
        let cache = TurnEventCache::default();
        cache.record_observation(
            start("long", 100),
            TaskEventObservationSource::ProviderLifecycle,
            Some(1),
        );
        let mut positions = Vec::new();
        for i in 0..600 {
            positions.push(
                cache
                    .record_observation(
                        item("long", &i.to_string(), 101 + i),
                        TaskEventObservationSource::ProviderLifecycle,
                        Some(i + 2),
                    )
                    .event
                    .position,
            );
        }

        let read = cache.accept_history(
            "thread",
            &history("long", 100),
            vec![item("long", "item-1", 100)],
            700,
            true,
        );
        assert_eq!(read.len(), 601);
        assert_eq!(
            read[1..].iter().map(|e| e.position).collect::<Vec<_>>(),
            positions
        );
        assert!(!read.iter().any(|e| e.id == "thread:long:item-1"));
    }

    #[test]
    fn a_late_initial_read_cannot_reprotect_an_older_turn() {
        let cache = TurnEventCache::default();
        cache.record_observation(
            start("new", 500),
            TaskEventObservationSource::ProviderLifecycle,
            Some(10),
        );
        cache.accept_history(
            "thread",
            &history("old", 100),
            vec![item("old", "a", 100)],
            5,
            true,
        );
        assert_eq!(
            cache.state.lock().unwrap()["thread"].latest.as_deref(),
            Some("new")
        );
    }

    #[test]
    fn partial_attachment_keeps_unmatched_live_evidence_without_guessing_ids() {
        let cache = TurnEventCache::default();
        cache.record_observation(
            item("partial", "native", 500),
            TaskEventObservationSource::ProviderLifecycle,
            Some(1),
        );
        let running = Turn {
            status: TurnStatus::InProgress,
            completed_at_ms: None,
            ..history("partial", 100)
        };
        let events = cache.accept_history(
            "thread",
            &running,
            vec![item("partial", "item-1", 100)],
            5,
            true,
        );
        assert_eq!(events.len(), 2);
        assert!(events.iter().any(|e| e.id == "thread:partial:native"));
        assert!(events.iter().any(|e| e.id == "thread:partial:item-1"));
    }

    #[test]
    fn an_empty_read_after_a_gap_cannot_erase_retained_evidence() {
        let cache = TurnEventCache::default();
        cache.record_observation(
            item("partial", "native", 500),
            TaskEventObservationSource::ProviderLifecycle,
            Some(1),
        );
        cache.invalidate_continuity("thread");
        let empty = TurnPage {
            turns: vec![],
            next_cursor: None,
            backwards_cursor: None,
        };
        let accepted = cache.accept_page("thread", &empty, HashMap::new(), 2, None);
        assert!(!accepted.owns_extent);
        let read = cache
            .cached_page("thread", &TaskHistoryCursor::default())
            .unwrap();
        assert!(!read.owns_extent);
        assert_eq!(cache.for_thread("thread").len(), 1);

        let fresh = cache.accept_page("new-thread", &empty, HashMap::new(), 0, None);
        assert!(fresh.owns_extent);
    }

    #[test]
    fn latest_turns_of_more_than_128_tasks_are_independently_retained() {
        let events = TaskEvents::default();
        for i in 0..140 {
            let mut event = start("turn", 100);
            event.task_id = format!("thread-{i}");
            events.publish_provider_lifecycle(event, 1);
        }
        for i in 0..140 {
            assert_eq!(events.for_thread(&format!("thread-{i}")).len(), 1);
        }
    }

    #[test]
    fn item_budget_evicts_whole_turns_while_two_large_protected_turns_survive() {
        let cache = TurnEventCache::default();
        for (id, count, latest) in [
            ("latest", 800, true),
            ("past", 700, false),
            ("other", 20, false),
        ] {
            let records = (0..count).map(|i| item(id, &i.to_string(), 100)).collect();
            cache.accept_history("thread", &history(id, 100), records, 1, latest);
        }

        let request = cache.begin_history_request("thread");
        cache.finish_history_request("thread", request, Some("past"));
        let state = cache.state.lock().unwrap();
        let thread = &state["thread"];
        assert_eq!(thread.turns.len(), 2);
        assert_eq!(thread.turns["latest"].item_count(), 800);
        assert_eq!(thread.turns["past"].item_count(), 700);
        assert!(!thread.turns.contains_key("other"));
    }

    #[test]
    fn an_approval_does_not_displace_the_turn_that_completes_the_latest_window() {
        let cache = TurnEventCache::default();
        let page = page_of(vec![history("latest", 200), history("prior", 100)]);
        let items = |turn, count, at| (0..count).map(|n| item(turn, &n.to_string(), at)).collect();
        let listed = HashMap::from([
            ("latest".into(), items("latest", 99, 200)),
            ("prior".into(), items("prior", 202, 100)),
        ]);
        cache.accept_page("thread", &page, listed, 1, None);
        cache.record_local(approval("latest", "question", 200));

        let current = cache
            .cached_page("thread", &TaskHistoryCursor::default())
            .unwrap();
        assert_eq!(current.events.len(), 301);
        assert_eq!(current.supplemental.len(), 1);
        assert!(current.next.is_none());
    }

    #[test]
    fn the_300_item_budget_uses_whole_turn_lru_and_updates_do_not_add_items() {
        let cache = TurnEventCache::default();
        for (id, count, at, latest) in [
            ("old", 100, 100, false),
            ("warm", 100, 200, false),
            ("latest", 100, 300, true),
        ] {
            let records = (0..count).map(|i| item(id, &i.to_string(), at)).collect();
            cache.accept_history("thread", &history(id, at), records, 1, latest);
        }
        cache.trim("thread");
        assert_eq!(cache.state.lock().unwrap()["thread"].turns.len(), 3);

        for _ in 0..5 {
            cache.record_provider_lifecycle(item("warm", "0", 200));
        }
        assert_eq!(
            cache.state.lock().unwrap()["thread"].turns["warm"].item_count(),
            100
        );

        cache.record_provider_lifecycle(item("latest", "100", 300));
        let state = cache.state.lock().unwrap();
        assert!(!state["thread"].turns.contains_key("old"));
        assert_eq!(state["thread"].turns["warm"].item_count(), 100);
        assert_eq!(state["thread"].turns["latest"].item_count(), 101);
    }

    #[test]
    fn a_late_history_success_does_not_repin_after_a_newer_request_failed() {
        let cache = TurnEventCache::default();
        for id in ["previous", "late", "latest"] {
            cache.accept_history(
                "thread",
                &history(id, 100),
                vec![item(id, "a", 100)],
                1,
                id == "latest",
            );
        }

        let first = cache.begin_history_request("thread");
        cache.finish_history_request("thread", first, Some("previous"));
        let late = cache.begin_history_request("thread");
        let _failed = cache.begin_history_request("thread");
        cache.finish_history_request("thread", late, Some("late"));
        assert_eq!(
            cache.state.lock().unwrap()["thread"].historical.as_deref(),
            Some("previous")
        );
    }

    #[test]
    fn empty_unprotected_turns_leave_no_repeated_missing_page() {
        let cache = TurnEventCache::default();
        let page = TurnPage {
            turns: vec![history("latest", 300), history("empty", 100)],
            ..TurnPage::default()
        };
        let response = cache.accept_page("thread", &page, HashMap::new(), 1, None);
        assert!(response.next.is_none());
        cache.trim("thread");
        let state = cache.state.lock().unwrap();
        assert_eq!(state["thread"].turns.len(), 1);
        assert_eq!(state["thread"].pages[&None].ids, ["latest"]);
    }

    #[test]
    #[ignore = "allocates large synthetic payloads for the retention audit"]
    fn large_payload_retention_reports_items_bytes_and_process_memory_separately() {
        fn rss_kib() -> String {
            String::from_utf8(
                std::process::Command::new("ps")
                    .args(["-o", "rss=", "-p", &std::process::id().to_string()])
                    .output()
                    .unwrap()
                    .stdout,
            )
            .unwrap()
            .trim()
            .to_string()
        }

        let before = rss_kib();
        let started = std::time::Instant::now();
        let cache = TurnEventCache::default();
        for (id, count, latest) in [("latest", 800, true), ("past", 700, false)] {
            let records = (0..count)
                .map(|i| {
                    let mut event = item(id, &i.to_string(), 100);
                    event.payload.as_mut().unwrap()["text"] = json!("x".repeat(64 * 1024));
                    event
                })
                .collect();
            cache.accept_history("thread", &history(id, 100), records, 1, latest);
        }
        let request = cache.begin_history_request("thread");
        cache.finish_history_request("thread", request, Some("past"));

        let state = cache.state.lock().unwrap();
        let turns = &state["thread"].turns;
        let items = turns.values().map(CachedTurn::item_count).sum::<usize>();
        let payload_bytes = turns
            .values()
            .flat_map(|turn| &turn.events)
            .map(|entry| {
                entry.event.payload.as_ref().unwrap()["text"]
                    .as_str()
                    .unwrap()
                    .len()
            })
            .sum::<usize>();
        assert_eq!(
            (turns.len(), items, payload_bytes),
            (2, 1500, 1500 * 64 * 1024)
        );
        eprintln!(
            "retention audit: turns={}, items={items}, payload_bytes={payload_bytes}, rss_before_kib={before}, rss_after_kib={}, elapsed_ms={}",
            turns.len(),
            rss_kib(),
            started.elapsed().as_millis()
        );
    }

    fn page_of(turns: Vec<Turn>) -> TurnPage {
        TurnPage {
            turns,
            next_cursor: None,
            backwards_cursor: None,
        }
    }

    fn approval(turn_id: &str, id: &str, at: u64) -> TaskEventRecord {
        task_event_record(
            "thread",
            &format!("{turn_id}:{id}"),
            "approval_requested",
            id,
            Some(json!({"turnId": turn_id, "approvalId": id})),
            at,
        )
    }

    #[test]
    fn a_full_read_after_a_gap_owns_the_extent_again() {
        let cache = TurnEventCache::default();
        let page = page_of(vec![history("old", 100)]);
        let listed = HashMap::from([("old".to_string(), vec![item("old", "a", 100)])]);
        assert!(
            cache
                .accept_page("thread", &page, listed.clone(), 1, None)
                .owns_extent
        );

        cache.invalidate_continuity("thread");
        assert!(
            !cache
                .cached_page("thread", &TaskHistoryCursor::default())
                .unwrap()
                .owns_extent
        );

        assert!(
            cache
                .accept_page("thread", &page, listed, 2, None)
                .owns_extent
        );
        let read = cache
            .cached_page("thread", &TaskHistoryCursor::default())
            .unwrap();
        assert!(read.owns_extent);
        assert_eq!(read.events.len(), 1);
    }

    #[test]
    fn live_reports_joining_a_turn_read_from_history_keep_its_membership_until_a_read_leaves_one_unlisted()
     {
        let cache = TurnEventCache::default();
        let running = || Turn {
            status: TurnStatus::InProgress,
            completed_at_ms: None,
            ..history("attached", 100)
        };
        let listed = HashMap::from([("attached".to_string(), vec![item("attached", "a", 100)])]);
        assert!(
            cache
                .accept_page("thread", &page_of(vec![running()]), listed.clone(), 1, None)
                .owns_extent
        );

        cache.record_observation(
            item("attached", "live", 101),
            TaskEventObservationSource::ProviderLifecycle,
            Some(2),
        );
        let inside = TaskHistoryCursor {
            turn_id: Some("attached".into()),
            ..TaskHistoryCursor::default()
        };
        assert!(
            cache
                .cached_page("thread", &TaskHistoryCursor::default())
                .unwrap()
                .owns_extent
        );
        let read = cache.cached_page("thread", &inside).unwrap();
        assert!(read.owns_extent);
        assert_eq!(read.events.len(), 2);

        assert!(
            !cache
                .accept_page("thread", &page_of(vec![running()]), listed, 3, None)
                .owns_extent,
            "a read that does not list the live report leaves membership unresolved"
        );
        assert!(!cache.cached_page("thread", &inside).unwrap().owns_extent);

        let completed = HashMap::from([(
            "attached".to_string(),
            vec![item("attached", "a", 100), item("attached", "live", 101)],
        )]);
        assert!(
            cache
                .accept_page(
                    "thread",
                    &page_of(vec![history("attached", 100)]),
                    completed,
                    4,
                    None
                )
                .owns_extent
        );
        let read = cache.cached_page("thread", &inside).unwrap();
        assert!(read.owns_extent);
        assert_eq!(read.events.len(), 2);
    }

    #[test]
    fn a_caffold_owned_approval_record_does_not_leave_a_re_read_turn_unresolved() {
        let cache = TurnEventCache::default();
        let page = page_of(vec![history("asked", 100)]);
        let listed = HashMap::from([("asked".to_string(), vec![item("asked", "a", 100)])]);
        cache.accept_page("thread", &page, listed.clone(), 1, None);
        cache.record_observation(
            approval("asked", "approval-1", 101),
            TaskEventObservationSource::LocalProjection,
            None,
        );
        cache.invalidate_continuity("thread");

        assert!(
            cache
                .accept_page("thread", &page, listed, 2, None)
                .owns_extent
        );
        let read = cache
            .cached_page("thread", &TaskHistoryCursor::default())
            .unwrap();
        assert!(read.owns_extent);
        assert!(
            read.supplemental
                .iter()
                .any(|event| event.event_type == "approval_requested"),
            "the approval record stays readable"
        );
    }

    #[test]
    fn an_ended_read_replaces_unlisted_live_evidence_reported_before_it_began() {
        let cache = TurnEventCache::default();
        let running = Turn {
            status: TurnStatus::InProgress,
            completed_at_ms: None,
            ..history("partial", 100)
        };
        cache.accept_page(
            "thread",
            &page_of(vec![running]),
            HashMap::from([("partial".to_string(), vec![item("partial", "item-1", 100)])]),
            1,
            None,
        );
        cache.record_observation(
            item("partial", "msg_live", 101),
            TaskEventObservationSource::ProviderLifecycle,
            Some(2),
        );
        let ended = HashMap::from([(
            "partial".to_string(),
            vec![
                item("partial", "item-1", 100),
                item("partial", "item-2", 101),
            ],
        )]);

        let read = cache.accept_page(
            "thread",
            &page_of(vec![history("partial", 100)]),
            ended,
            3,
            None,
        );
        assert!(read.owns_extent);
        let mut ids = read
            .events
            .iter()
            .map(|event| event.id.as_str())
            .collect::<Vec<_>>();
        ids.sort_unstable();
        assert_eq!(ids, ["thread:partial:item-1", "thread:partial:item-2"]);
    }

    #[test]
    fn a_turn_released_from_live_observation_is_decided_by_the_next_ended_read() {
        let cache = TurnEventCache::default();
        cache.record_observation(
            start("story", 100),
            TaskEventObservationSource::ProviderLifecycle,
            Some(1),
        );
        cache.record_observation(
            item("story", "prompt", 100),
            TaskEventObservationSource::ProviderLifecycle,
            Some(2),
        );
        cache.record_observation(
            item("story", "late", 101),
            TaskEventObservationSource::AcceptedSubmission,
            Some(3),
        );
        let listed = || HashMap::from([("story".to_string(), vec![item("story", "prompt", 100)])]);
        let items = |read: &TaskHistoryPage| {
            read.events
                .iter()
                .filter(|event| event.event_type == "agent_message")
                .map(|event| event.id.clone())
                .collect::<Vec<_>>()
        };

        let watched = cache.accept_page(
            "thread",
            &page_of(vec![history("story", 100)]),
            listed(),
            4,
            None,
        );
        assert_eq!(
            items(&watched),
            ["thread:story:prompt", "thread:story:late"],
            "a turn watched live keeps what it showed"
        );

        cache.release_live_turn("thread", "story");
        let read = cache.accept_page(
            "thread",
            &page_of(vec![history("story", 100)]),
            listed(),
            5,
            None,
        );
        assert!(read.owns_extent);
        assert_eq!(items(&read), ["thread:story:prompt"]);
    }

    fn running(id: &str, at: u64) -> Turn {
        Turn {
            status: TurnStatus::InProgress,
            completed_at_ms: None,
            ..history(id, at)
        }
    }

    /// What a read lists for a turn, numbered the way a history read numbers it.
    fn listed(turn: &Turn, items: &[&str]) -> HashMap<String, Vec<TaskEventRecord>> {
        let at = turn.started_at_ms.unwrap();
        let mut records = vec![start(&turn.id, at)];
        records.extend(items.iter().map(|id| item(&turn.id, id, at)));
        for (index, record) in records.iter_mut().enumerate() {
            record.position.index = index as u32;
        }
        HashMap::from([(turn.id.clone(), records)])
    }

    fn order(cache: &TurnEventCache) -> Vec<(String, u64)> {
        cache
            .for_thread("thread")
            .into_iter()
            .map(|event| (event.id, event.position.anchor_ms))
            .collect()
    }

    fn tool_approval() -> ApprovalRequest {
        ApprovalRequest {
            requires_human: false,
            id: "approval-1".into(),
            turn_id: Some("restarted".into()),
            item_id: Some("tool".into()),
            title: "Run a command".into(),
            reason: None,
            detail: ApprovalDetail::default(),
            decisions: vec![ApprovalDecision::Allow],
        }
    }

    #[test]
    fn an_approval_seen_before_a_turns_first_read_stays_with_its_tool_call_and_before_its_answer() {
        let cache = TurnEventCache::default();
        let request = tool_approval();

        // A turn that outlived a backend restart is seen live before any read.
        cache.record_provider_lifecycle(item("restarted", "tool", 500));
        cache.record_local(approval_requested_event("thread", &request, 501, None));
        let turn = running("restarted", 100);
        cache.accept_page(
            "thread",
            &page_of(vec![turn.clone()]),
            listed(&turn, &["prompt", "tool"]),
            2,
            None,
        );
        cache.record_local(approval_resolved_event(
            "thread",
            &request,
            ApprovalOutcome::Decided(ApprovalDecision::Allow),
            None,
        ));

        assert_eq!(
            order(&cache),
            [
                "thread:restarted:started",
                "thread:restarted:prompt",
                "thread:restarted:tool",
                "thread:approval_requested:approval-1",
                "thread:approval_resolved:approval-1",
            ]
            .map(|id| (id.to_string(), 100))
        );
    }

    #[test]
    fn a_first_read_keeps_an_approval_answer_after_intervening_work() {
        let cache = TurnEventCache::default();
        let request = tool_approval();
        cache.record_provider_lifecycle(item("restarted", "tool", 500));
        cache.record_local(approval_requested_event("thread", &request, 501, None));
        cache.record_provider_lifecycle(item("restarted", "other", 502));
        cache.record_local(approval_resolved_event(
            "thread",
            &request,
            ApprovalOutcome::Decided(ApprovalDecision::Allow),
            None,
        ));

        let turn = running("restarted", 100);
        cache.accept_page(
            "thread",
            &page_of(vec![turn.clone()]),
            listed(&turn, &["tool", "other"]),
            2,
            None,
        );

        assert_eq!(
            order(&cache),
            [
                "thread:restarted:started",
                "thread:restarted:tool",
                "thread:approval_requested:approval-1",
                "thread:restarted:other",
                "thread:approval_resolved:approval-1",
            ]
            .map(|id| (id.to_string(), 100))
        );
    }

    #[test]
    fn records_seen_before_a_turns_first_read_keep_the_order_they_were_seen_in() {
        let cache = TurnEventCache::default();
        let answer = |id: &str, at| {
            task_event_record(
                "thread",
                id,
                "approval_resolved",
                id,
                Some(json!({"turnId": "restarted", "approvalId": id})),
                at,
            )
        };
        cache.record_local(answer("before", 500));
        cache.record_provider_lifecycle(item("restarted", "first", 501));
        cache.record_local(answer("between", 502));
        cache.record_provider_lifecycle(item("restarted", "second", 503));
        cache.record_provider_lifecycle(item("restarted", "unlisted", 504));
        let turn = running("restarted", 100);
        cache.accept_page(
            "thread",
            &page_of(vec![turn.clone()]),
            listed(&turn, &["prompt", "first", "second"]),
            2,
            None,
        );

        assert_eq!(
            order(&cache),
            [
                "thread:restarted:started",
                "thread:restarted:prompt",
                "thread:before",
                "thread:restarted:first",
                "thread:between",
                "thread:restarted:second",
                "thread:restarted:unlisted",
            ]
            .map(|id| (id.to_string(), 100))
        );
    }

    #[test]
    fn a_record_that_followed_nothing_the_first_read_lists_goes_after_everything_listed() {
        let cache = TurnEventCache::default();
        cache.record_local(task_event_record(
            "thread",
            "alone",
            "approval_resolved",
            "alone",
            Some(json!({"turnId": "restarted", "approvalId": "alone"})),
            500,
        ));
        let turn = running("restarted", 100);
        cache.accept_page(
            "thread",
            &page_of(vec![turn.clone()]),
            listed(&turn, &["prompt", "tool"]),
            2,
            None,
        );

        assert_eq!(
            order(&cache),
            [
                "thread:restarted:started",
                "thread:restarted:prompt",
                "thread:restarted:tool",
                "thread:alone",
            ]
            .map(|id| (id.to_string(), 100))
        );
    }

    #[test]
    fn an_item_a_later_read_no_longer_lists_leaves_the_turn() {
        let cache = TurnEventCache::default();
        let turn = history("read", 100);
        let page = page_of(vec![turn.clone()]);
        cache.accept_page(
            "thread",
            &page,
            listed(&turn, &["kept", "dropped"]),
            1,
            None,
        );
        cache.accept_page("thread", &page, listed(&turn, &["kept"]), 2, None);

        assert_eq!(
            order(&cache),
            ["thread:read:started", "thread:read:kept"].map(|id| (id.to_string(), 100))
        );
    }

    #[test]
    fn a_turns_reported_end_keeps_its_own_place_through_a_first_read_that_lists_it_running() {
        let cache = TurnEventCache::default();
        cache.record_provider_lifecycle(item("restarted", "tool", 500));
        cache.record_provider_lifecycle(turn_completed_event(
            "thread",
            &TurnState {
                id: "restarted".into(),
                origin: TurnOrigin::Unknown,
                status: TurnStatus::Completed,
                started_at_ms: Some(100),
                completed_at_ms: Some(600),
            },
            600,
        ));
        let turn = running("restarted", 100);
        cache.accept_page(
            "thread",
            &page_of(vec![turn.clone()]),
            listed(&turn, &["prompt", "tool"]),
            2,
            None,
        );

        assert_eq!(
            order(&cache).last(),
            Some(&("thread:restarted:completed".to_string(), 600))
        );
    }

    #[test]
    fn live_evidence_reported_after_an_ended_read_began_keeps_the_turn_unresolved() {
        let cache = TurnEventCache::default();
        cache.record_observation(
            item("partial", "native", 101),
            TaskEventObservationSource::ProviderLifecycle,
            Some(3),
        );
        cache.invalidate_continuity("thread");
        let listed = HashMap::from([(
            "partial".to_string(),
            vec![item("partial", "history-only", 100)],
        )]);
        assert!(
            !cache
                .accept_page(
                    "thread",
                    &page_of(vec![history("partial", 100)]),
                    listed,
                    2,
                    None
                )
                .owns_extent
        );
        assert!(
            !cache
                .cached_page("thread", &TaskHistoryCursor::default())
                .unwrap()
                .owns_extent
        );
    }
}
